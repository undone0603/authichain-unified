import QRCode from 'qrcode';
import { validateQRScannability } from './vision';
import { createClient } from '@supabase/supabase-js';

// Artistic backgrounds come from the qron-image-gen worker (Cloudflare Workers AI).
// The previous implementation called HuggingFace's hf-inference ControlNet endpoint,
// which no longer hosts the model (410 deprecated).
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "placeholder-service-role-key";
const supabaseAdmin = createClient(supabaseUrl, serviceKey);

const QRON_WORKER_URL =
  process.env.QRON_WORKER_URL || 'https://qron-image-gen.undone-k.workers.dev';

const CANVAS_SIZE = 1024;
// QR share of the canvas per attempt; grows when the vision guardrail can't decode
const QR_SCALE_STEPS = [0.52, 0.64, 0.78];
// A portrait occupies the top panel; keep the QR in a separate lower band so
// its modules do not obscure the face being checked.
const FACE_QR_SCALE_STEPS = [0.3, 0.32, 0.34];
const PORTRAIT_PANEL_HEIGHT = 640;

type JimpImage = {
  bitmap: { width: number; height: number };
  cover(opts: { w: number; h: number }): JimpImage;
  contain(opts: { w: number; h: number }): JimpImage;
  resize(opts: { w: number; h: number }): JimpImage;
  composite(src: JimpImage, x: number, y: number): JimpImage;
  getBuffer(mime: 'image/png'): Promise<Buffer>;
};

async function loadJimp() {
  // Dynamic import for jimp to handle ESM issues in Next.js/Turbopack (same as vision.ts)
  const mod = (await import('jimp')) as unknown as {
    Jimp: {
      read(buffer: Buffer): Promise<JimpImage>;
      new (opts: { width: number; height: number; color: number }): JimpImage;
    };
  };
  if (!mod.Jimp) throw new Error('Jimp failed to load properly');
  return mod.Jimp;
}

/** Fetches an AI art background from the qron-image-gen worker; null on any failure. */
async function fetchArtBackground(prompt: string): Promise<Buffer | null> {
  try {
    const res = await fetch(`${QRON_WORKER_URL}/v1/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // style 'raw' matches no worker preset, so the prompt is used verbatim
      body: JSON.stringify({ prompt: prompt.slice(0, 1800), style: 'raw' }),
      signal: AbortSignal.timeout(75_000),
    });
    if (!res.ok) {
      console.warn(`[HF-Gen] Art worker returned ${res.status}; using fallback background`);
      return null;
    }
    const data = (await res.json()) as { downloadUrl?: string };
    const base64 = data.downloadUrl?.split(';base64,')[1];
    if (!base64) return null;
    return Buffer.from(base64, 'base64');
  } catch (err) {
    console.warn('[HF-Gen] Art worker unreachable; using fallback background', err);
    return null;
  }
}

/**
 * Generates a "Living QR": an AI art background with a genuine, scannable QR
 * composited on top. Includes the "Vision Guardrail" — the result is decoded
 * with jsQR before delivery, and the QR is enlarged on retry if it fails.
 *
 * qr_weight/start_step are legacy ControlNet parameters kept for call-site
 * compatibility; they no longer influence generation.
 */
export async function generateLivingQR({
  url,
  prompt,
  negative_prompt: _negative_prompt,
  qr_weight: _qr_weight,
  start_step: _start_step,
  max_retries = 2,
  stageOnly = false,
  referenceImageDataUrl,
}: {
  url: string;
  prompt: string;
  negative_prompt?: string;
  qr_weight?: number;
  start_step?: number;
  max_retries?: number;
  /** Return in-memory candidates without uploading them; used by the face gate. */
  stageOnly?: boolean;
  /** Explicitly consented portrait, used as artwork instead of sending it to an image model. */
  referenceImageDataUrl?: string;
}) {
  const Jimp = await loadJimp();

  // A consented portrait is used as the artwork source directly. It is not
  // forwarded to the image-generation model and is not written to storage.
  let referenceBuffer: Buffer | null = null;
  if (referenceImageDataUrl) {
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(
      referenceImageDataUrl,
    );
    if (!match || referenceImageDataUrl.length > 18 * 1024 * 1024) {
      throw new Error("FACE_REFERENCE_INVALID");
    }
    referenceBuffer = Buffer.from(match[2], "base64");
    if (referenceBuffer.length === 0 || referenceBuffer.length > 12 * 1024 * 1024) {
      throw new Error("FACE_REFERENCE_TOO_LARGE");
    }
  }

  // 1. Use the reference portrait as a contained (uniformly scaled) image,
  // or generate the usual decorative background when no portrait is supplied.
  const artBuffer = referenceBuffer || await fetchArtBackground(prompt);
  const background = referenceBuffer
    ? new Jimp({ width: CANVAS_SIZE, height: CANVAS_SIZE, color: 0x0b0b12ff }).composite(
        (await Jimp.read(referenceBuffer)).contain({
          w: CANVAS_SIZE,
          h: PORTRAIT_PANEL_HEIGHT,
        }),
        0,
        0,
      )
    : artBuffer
      ? (await Jimp.read(artBuffer)).cover({ w: CANVAS_SIZE, h: CANVAS_SIZE })
      : new Jimp({ width: CANVAS_SIZE, height: CANVAS_SIZE, color: 0x0b0b12ff });

  let attempt = 0;
  let finalBuffer: Buffer | null = null;
  let isVerified = false;

  while (attempt <= max_retries && !isVerified) {
    const scaleSteps = referenceBuffer ? FACE_QR_SCALE_STEPS : QR_SCALE_STEPS;
    const scale = scaleSteps[Math.min(attempt, scaleSteps.length - 1)];
    const qrSize = Math.round(CANVAS_SIZE * scale);
    console.log(`[HF-Gen] Attempt ${attempt + 1}: QR size ${qrSize}px`);

    // 2. Render the QR at target size; margin 4 modules gives it its own quiet zone
    const qrBuffer = await QRCode.toBuffer(url, {
      errorCorrectionLevel: 'H',
      margin: 4,
      width: qrSize,
      color: { dark: '#000000', light: '#ffffff' },
    });

    // 3. Composite the QR centered on the background
    const qrImage = (await Jimp.read(qrBuffer)).resize({ w: qrSize, h: qrSize });
    const qrX = Math.round((CANVAS_SIZE - qrSize) / 2);
    const qrY = referenceBuffer
      ? CANVAS_SIZE - qrSize - 16
      : Math.round((CANVAS_SIZE - qrSize) / 2);
    const canvas = (await Jimp.read(await background.getBuffer('image/png')))
      .composite(qrImage, qrX, qrY);
    finalBuffer = await canvas.getBuffer('image/png');

    // 4. Vision Check (Guardrail)
    const validation = await validateQRScannability(finalBuffer);
    if (validation.isScannable) {
      isVerified = true;
      console.log(`[HF-Gen] Validation Passed on attempt ${attempt + 1}`);
    } else {
      console.warn('[HF-Gen] Scannability Check Failed. Enlarging QR...');
      attempt++;
    }
  }

  if (!finalBuffer) throw new Error('Failed to generate image buffer');

  if (stageOnly) {
    if (!isVerified) throw new Error("QR_SCANNABILITY_UNVERIFIED");
    if (!referenceBuffer) throw new Error("FACE_REFERENCE_REQUIRED");
    const [artworkBuffer, imageBuffer] = await Promise.all([
      background.getBuffer("image/png"),
      Promise.resolve(finalBuffer),
    ]);
    return {
      imageDataUrl: `data:image/png;base64,${imageBuffer.toString("base64")}`,
      artworkDataUrl: `data:image/png;base64,${artworkBuffer.toString("base64")}`,
      scannable: isVerified,
      attempts: attempt + 1,
      stagedOnly: true as const,
    };
  }

  // 5. Upload to Supabase Storage (Permanent Hosting)
  const fileName = `generated/${crypto.randomUUID()}.png`;
  const { data: uploadData, error: uploadError } = await supabaseAdmin.storage
    .from('qrons')
    .upload(fileName, finalBuffer, {
      contentType: 'image/png',
      upsert: true,
    });

  if (uploadError) {
    throw new Error(`Failed to upload to Supabase: ${uploadError.message}`);
  }

  const {
    data: { publicUrl },
  } = supabaseAdmin.storage.from('qrons').getPublicUrl(fileName);

  return {
    imageUrl: publicUrl,
    fileName,
    storagePath: uploadData.path,
    scannable: isVerified,
    attempts: attempt + 1,
  };
}
