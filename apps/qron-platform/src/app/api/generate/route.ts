import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { checkCredit, deductCredit } from '@/lib/business-tier';
import {
  createFacePreservationToken,
  FACE_PRESERVATION_TOKEN_TTL_MS,
  sha256Text,
} from '@/lib/face-preservation-token';
import { checkRateLimit } from '@/lib/rate-limit';
import { generateLivingQR } from '@/lib/hf-generation';
import { logAutomation } from '@/lib/automation';

export const maxDuration = 120;
export const dynamic = 'force-dynamic';

const CF_WORKER_URL =
  process.env.QRON_WORKER_URL ||
  'https://qron-image-gen.undone-k.workers.dev';

/** Preset prompts keyed by preset ID */
const PRESET_PROMPTS: Record<string, string> = {
  'static-portal':
    'Clean black-and-gold geometry, AuthiChain Protocol seal at center, elegant minimal design',
  'chromatic-portal':
    'Full-spectrum AI art woven around QR matrix, maximum visual impact, vibrant colors',
  'cybernetic-bloom':
    'Circuit-board aesthetics, neon traces, organic glow, futuristic alive design',
  'dark-matter':
    'Void-black deep space with gravitational light distortion, cosmic energy',
  'neon-drift':
    'Synthwave neon gradients, retro-futurist night drive energy, glowing lines',
  'holographic-seal':
    'Rainbow prismatic shimmer, premium foil-effect authentication mark, holographic',
  'living-archive':
    'Biomorphic self-similar fractal forms, organic intelligence encoded',
  'dimensional-gate':
    'AR-depth layering with shadow and parallax, spatial anchor for physical media',
  'neon-matrix':
    'Glowing grid of pulsating neon lines with matrix-like streams of energy',
  'galactic':
    'Cosmic starfields and swirling galaxies, particles orbiting a living QRON',
  'liquid-metal':
    'Flowing metallic fluid forms and shimmering reflections that pulse with light',
  'nature-elements':
    'Organic elemental motifs of leaves vines water and fire swirling around',
};

interface GenerateBody {
  targetUrl?: string;
  prompt?: string;
  mode?: string;
  presetId?: string;
  facePreservation?: boolean;
  referenceConsent?: boolean;
  referenceImageDataUrl?: string;
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session)
      return NextResponse.json(
        { message: 'Authentication required.' },
        { status: 401 }
      );

    let body: GenerateBody;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ message: 'Invalid JSON.' }, { status: 400 });
    }

    const { targetUrl, prompt, presetId, mode = 'static' } = body;
    const facePreservation = body.facePreservation === true;

    if (
      facePreservation &&
      (body.referenceConsent !== true ||
        typeof body.referenceImageDataUrl !== 'string' ||
        !body.referenceImageDataUrl.startsWith('data:image/'))
    ) {
      return NextResponse.json(
        {
          message:
            'Face preservation requires an explicitly consented reference portrait.',
          code: 'FACE_REFERENCE_CONSENT_REQUIRED',
        },
        { status: 400 }
      );
    }
    if (!facePreservation && body.referenceImageDataUrl) {
      return NextResponse.json(
        { message: 'Reference portraits are accepted only in face-preservation mode.' },
        { status: 400 }
      );
    }

    // â”€â”€ Rate Limiting check â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const rateLimit = await checkRateLimit(session.user.id, 5, 1);
    if (!rateLimit.ok) {
      return NextResponse.json(
        { message: 'Too many requests. Please wait a minute.' },
        { status: 429 }
      );
    }

    if (!targetUrl)
      return NextResponse.json(
        { message: 'Destination URL is required.' },
        { status: 400 }
      );
    if (!prompt && !presetId)
      return NextResponse.json(
        { message: 'A prompt or preset is required.' },
        { status: 400 }
      );

    // â”€â”€ Credit check / deduction â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Face-gated jobs are staged first; they consume a credit only in
    // /api/generate/commit after the browser returns a passing local report.
    const creditResult = facePreservation
      ? await checkCredit(session.user.id)
      : await deductCredit(session.user.id);
    if (!creditResult.ok) {
      return NextResponse.json(
        { message: creditResult.error, code: 'LIMIT_REACHED' },
        { status: 403 }
      );
    }

    // â”€â”€ Resolve prompt from preset or custom â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    let finalPrompt = prompt || '';
    const presetPrompt = presetId ? PRESET_PROMPTS[presetId] : null;

    // Try DB-backed preset if not in static map
    if (presetId && !presetPrompt) {
      try {
        const admin = createAdminClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.SUPABASE_SERVICE_ROLE_KEY!
        );
        const { data: dbPreset } = await admin
          .from('qron_presets')
          .select('prompt')
          .eq('id', presetId)
          .single();
        if (dbPreset?.prompt)
          finalPrompt = prompt
            ? `${prompt}, ${dbPreset.prompt}`
            : dbPreset.prompt;
      } catch {
        /* ignore */
      }
    } else if (presetPrompt) {
      finalPrompt = prompt ? `${prompt}, ${presetPrompt}` : presetPrompt;
    }

    if (!finalPrompt)
      return NextResponse.json(
        { message: 'Could not resolve prompt.' },
        { status: 400 }
      );

    // â”€â”€ Generate via Hugging Face Inference API (Phase 3) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    let imageUrl = '';
    let hfResult: Awaited<ReturnType<typeof generateLivingQR>> | null = null;
    try {
      hfResult = await generateLivingQR({
        url: targetUrl,
        prompt: finalPrompt,
        ...(facePreservation
          ? {
              stageOnly: true,
              referenceImageDataUrl: body.referenceImageDataUrl,
            }
          : {}),
      });

      if (facePreservation) {
        const staged = hfResult as {
          imageDataUrl?: string;
          artworkDataUrl?: string;
          scannable?: boolean;
          attempts?: number;
        };
        if (!staged.imageDataUrl || !staged.artworkDataUrl || !staged.scannable) {
          return NextResponse.json(
            {
              message: 'The portrait could not be prepared as a scannable candidate. Nothing was stored or charged.',
              code: 'FACE_PRESERVATION_STAGE_FAILED',
            },
            { status: 502 }
          );
        }

        const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!secret) {
          return NextResponse.json(
            { message: 'Face-preservation delivery signing is not configured.' },
            { status: 503 }
          );
        }

        const qronId = crypto.randomUUID();
        const expiresAt = Date.now() + FACE_PRESERVATION_TOKEN_TTL_MS;
        const pendingToken = createFacePreservationToken(
          {
            version: 1,
            userId: session.user.id,
            qronId,
            targetUrl,
            prompt: finalPrompt,
            presetId: presetId || null,
            mode,
            referenceDigest: sha256Text(body.referenceImageDataUrl!),
            artworkDigest: sha256Text(staged.artworkDataUrl),
            candidateDigest: sha256Text(staged.imageDataUrl),
            expiresAt,
          },
          secret
        );

        return NextResponse.json(
          {
            face_preservation_pending: true,
            pendingToken,
            expiresAt: new Date(expiresAt).toISOString(),
            artworkImageUrl: staged.artworkDataUrl,
            candidateImageUrl: staged.imageDataUrl,
            message:
              'Portrait QRON staged. The browser must compare the reference, artwork, and final QRON before delivery.',
          },
          { status: 202 }
        );
      }

      imageUrl = (hfResult as { imageUrl?: string }).imageUrl || '';
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[generate] HF Generation failed:', err);
      await logAutomation('generate.hf', 'event', 'failure', { userId: session.user.id, presetId, mode }, msg);
      return NextResponse.json(
        { message: 'AI generation engine is temporarily unavailable. Try again in 60s.' },
        { status: 502 }
      );
    }

    if (!imageUrl)
      return NextResponse.json({ message: 'No image returned' }, { status: 502 });

    // â”€â”€ Store generation in Supabase â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const admin = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    const qronId = crypto.randomUUID();
    const storableImageUrl = imageUrl.startsWith('data:')
      ? `generated:${qronId}`
      : imageUrl;
    await admin
      .from('qron_generations')
      .insert({
        id: qronId,
        user_id: session.user.id,
        image_url: storableImageUrl,
        destination_url: targetUrl,
        prompt: finalPrompt,
        preset_id: presetId || null,
        mode,
        provider: 'huggingface',
        // Log scannability data in a flexible field (mode or metadata)
        metadata: {
          scannable: hfResult?.scannable,
          attempts: hfResult?.attempts,
          hf_model: 'controlnet-v1p-sd15'
        }
      })
      .then(
        ({ error }) => {
          if (error) {
            console.warn('[generate] Supabase insert warning:', error.message);
            void logAutomation('generate.persist', 'event', 'failure', { qronId, userId: session.user.id }, error.message);
          }
        },
        (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.error('[generate] Supabase insert failed (non-fatal):', err);
          void logAutomation('generate.persist', 'event', 'failure', { qronId, userId: session.user.id }, msg);
        }
      );

    // â”€â”€ Register provenance with AuthiChain â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    let registrationId: string | null = null;
    const authichainUrl = process.env.AUTHICHAIN_API_URL;
    if (authichainUrl) {
      try {
        const regRes = await fetch(`${authichainUrl}/api/qron-register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': process.env.AUTHICHAIN_API_SECRET || '',
          },
          body: JSON.stringify({
            user_id: session.user.id,
            asset_url: imageUrl,
            destination_url: targetUrl,
            prompt: finalPrompt,
            preset_id: presetId,
            mode,
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (regRes.ok) {
          const regData = (await regRes.json()) as { id?: string };
          registrationId = regData.id || null;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          '[generate] Provenance registration failed (non-fatal):',
          err
        );
        await logAutomation('generate.provenance_register', 'event', 'failure', { qronId, userId: session.user.id }, msg);
      }
    }

    return NextResponse.json({
      qron: {
        id: qronId,
        imageUrl,
        destinationUrl: targetUrl,
        qrDataUrl: imageUrl,
        prompt: finalPrompt,
        mode,
        registration_id: registrationId,
        createdAt: new Date().toISOString(),
      },
      remaining_credits: creditResult.remaining,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[generate] Error:', err);
    await logAutomation('generate', 'event', 'failure', null, msg);
    return NextResponse.json(
      { message: err instanceof Error ? err.message : 'Unexpected error.' },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: 'ok',
    backend: 'huggingface',
    model: 'DionTimmer/controlnet_qrcode-control_v1p_sd15',
    worker: CF_WORKER_URL,
  });
}
