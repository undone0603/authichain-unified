import { NextResponse } from "next/server";
import { createClient } from "@/utils/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { deductCredit } from "@/lib/business-tier";
import { checkRateLimit } from "@/lib/rate-limit";
import { logAutomation } from "@/lib/automation";
import {
  readFacePreservationToken,
  sha256Text,
  validateFacePreservationReport,
} from "@/lib/face-preservation-token";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface CommitBody {
  pendingToken?: string;
  candidateImageUrl?: string;
  report?: unknown;
}

function parsePngDataUrl(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length > 20 * 1024 * 1024) {
    return null;
  }
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match) return null;
  try {
    const bytes = Buffer.from(match[1], "base64");
    if (
      bytes.length === 0 ||
      bytes.length > 12 * 1024 * 1024 ||
      bytes.toString("base64") !== match[1]
    ) {
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session) {
    return NextResponse.json(
      { message: "Authentication required." },
      { status: 401 },
    );
  }

  const rateLimit = await checkRateLimit(session.user.id, 5, 1);
  if (!rateLimit.ok) {
    return NextResponse.json(
      { message: "Too many delivery attempts. Please wait a minute." },
      { status: 429 },
    );
  }

  let body: CommitBody;
  try {
    body = (await request.json()) as CommitBody;
  } catch {
    return NextResponse.json({ message: "Invalid JSON." }, { status: 400 });
  }

  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!secret || !supabaseUrl) {
    return NextResponse.json(
      { message: "QRON delivery storage is not configured." },
      { status: 503 },
    );
  }

  const pending = readFacePreservationToken(String(body.pendingToken || ""), secret);
  if (!pending || pending.userId !== session.user.id) {
    return NextResponse.json(
      {
        message: "The staged QRON token is invalid, expired, or belongs to another user.",
        code: "FACE_PRESERVATION_TOKEN_INVALID",
      },
      { status: 409 },
    );
  }

  const report = validateFacePreservationReport(body.report, pending);
  if (!report) {
    return NextResponse.json(
      {
        message:
          "Face preservation did not produce an acceptable passing report. The image remains held; no credit was deducted.",
        code: "FACE_PRESERVATION_HELD",
      },
      { status: 409 },
    );
  }

  const imageBuffer = parsePngDataUrl(body.candidateImageUrl);
  if (!imageBuffer) {
    return NextResponse.json(
      { message: "The staged QRON image is missing or invalid.", code: "CANDIDATE_IMAGE_INVALID" },
      { status: 400 },
    );
  }
  if (sha256Text(String(body.candidateImageUrl)) !== pending.candidateDigest) {
    return NextResponse.json(
      { message: "The staged image differs from the analyzed candidate.", code: "CANDIDATE_DIGEST_MISMATCH" },
      { status: 409 },
    );
  }

  // Client-side local inference is a user quality gate, not trusted biometric
  // attestation. Metadata explicitly preserves that provenance limitation.
  const reportMetadata = {
    status: "client_reported_pass_unverified",
    schema: report.schema,
    detector: report.detector,
    detector_version: report.detectorVersion,
    analyzed_at: report.analyzedAt,
    reason: report.reason,
    artwork_decision: report.artworkDecision,
    candidate_decision: report.candidateDecision,
    reference_confidence: report.referenceConfidence,
    artwork_confidence: report.artworkConfidence,
    candidate_confidence: report.candidateConfidence,
    max_artwork_change_percent: report.maxArtworkChangePercent,
    max_candidate_change_percent: report.maxCandidateChangePercent,
    max_artwork_change_absolute: report.maxArtworkChangeAbsolute,
    max_candidate_change_absolute: report.maxCandidateChangeAbsolute,
    thresholds: report.thresholds,
    reference_digest: report.referenceDigest,
    artwork_digest: report.artworkDigest,
    candidate_digest: report.candidateDigest,
    raw_reference_stored: false,
    raw_landmarks_stored: false,
    independent_verification: false,
  };

  const admin = createAdminClient(supabaseUrl, secret);

  // If a successful commit response was lost in transit, return the already
  // committed object. Never charge again for a replay of the same token.
  const { data: existing } = await admin
    .from("qron_generations")
    .select("image_url, metadata")
    .eq("id", pending.qronId)
    .eq("user_id", session.user.id)
    .maybeSingle();
  const existingMetadata = existing?.metadata as
    | { face_preservation?: { candidate_digest?: string; status?: string } }
    | null;
  if (
    existing?.image_url &&
    existingMetadata?.face_preservation?.candidate_digest === pending.candidateDigest &&
    existingMetadata.face_preservation.status === "client_reported_pass_unverified"
  ) {
    return NextResponse.json({
      qron: {
        id: pending.qronId,
        imageUrl: existing.image_url,
        destinationUrl: pending.targetUrl,
        qrDataUrl: existing.image_url,
        prompt: pending.prompt,
        mode: pending.mode,
        registration_id: null,
        createdAt: new Date().toISOString(),
      },
      remaining_credits: null,
      face_preservation: {
        status: "client_reported_pass_unverified",
        independent_verification: false,
        replayed_commit: true,
      },
    });
  }

  const fileName = `generated/${pending.qronId}.png`;

  // The deterministic storage path is also the replay guard: a second
  // concurrent request cannot upload the same staged QRON twice.
  const { data: upload, error: uploadError } = await admin.storage
    .from("qrons")
    .upload(fileName, imageBuffer, {
      contentType: "image/png",
      upsert: false,
    });
  if (uploadError || !upload) {
    return NextResponse.json(
      {
        message: "The staged QRON could not be committed. No credit was deducted.",
        code: "FACE_PRESERVATION_STORAGE_FAILED",
      },
      { status: 409 },
    );
  }

  const {
    data: { publicUrl },
  } = admin.storage.from("qrons").getPublicUrl(upload.path);

  const { error: insertError } = await admin
    .from("qron_generations")
    .insert({
      id: pending.qronId,
      user_id: session.user.id,
      image_url: publicUrl,
      destination_url: pending.targetUrl,
      prompt: pending.prompt,
      preset_id: pending.presetId,
      mode: pending.mode,
      provider: "qron-image-gen",
      metadata: {
        scannable: true,
        face_preservation: reportMetadata,
      },
    });

  if (insertError) {
    await admin.storage.from("qrons").remove([fileName]).catch(() => undefined);
    return NextResponse.json(
      {
        message: "The QRON record could not be saved. No credit was deducted.",
        code: "FACE_PRESERVATION_RECORD_FAILED",
      },
      { status: 500 },
    );
  }

  // Charge only after the reviewed image and record have been durably stored.
  const credit = await deductCredit(session.user.id);
  if (!credit.ok) {
    await admin
      .from("qron_generations")
      .delete()
      .eq("id", pending.qronId)
      .eq("user_id", session.user.id);
    await admin.storage.from("qrons").remove([fileName]).catch(() => undefined);
    return NextResponse.json(
      {
        message: credit.error || "Generation credit could not be committed.",
        code: "LIMIT_REACHED",
      },
      { status: 403 },
    );
  }

  let registrationId: string | null = null;
  const authichainUrl = process.env.AUTHICHAIN_API_URL;
  if (authichainUrl) {
    try {
      const registration = await fetch(`${authichainUrl}/api/qron-register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": process.env.AUTHICHAIN_API_SECRET || "",
        },
        body: JSON.stringify({
          user_id: session.user.id,
          asset_url: publicUrl,
          destination_url: pending.targetUrl,
          prompt: pending.prompt,
          preset_id: pending.presetId,
          mode: pending.mode,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (registration.ok) {
        const data = (await registration.json()) as { id?: string };
        registrationId = data.id || null;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[generate/commit] Provenance registration failed:", error);
      await logAutomation(
        "generate.face-preservation.provenance",
        "event",
        "failure",
        { qronId: pending.qronId, userId: session.user.id },
        message,
      );
    }
  }

  return NextResponse.json({
    qron: {
      id: pending.qronId,
      imageUrl: publicUrl,
      destinationUrl: pending.targetUrl,
      qrDataUrl: publicUrl,
      prompt: pending.prompt,
      mode: pending.mode,
      registration_id: registrationId,
      createdAt: new Date().toISOString(),
    },
    remaining_credits: credit.remaining,
    face_preservation: {
      status: reportMetadata.status,
      detector: report.detector,
      detector_version: report.detectorVersion,
      analyzed_at: report.analyzedAt,
      independent_verification: false,
    },
  });
}
