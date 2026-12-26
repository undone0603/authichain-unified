"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  LoaderCircle,
  RotateCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from "lucide-react";
import {
  digitalLenticularStatusMessage,
  resolveDigitalLenticularQr,
  validateDigitalLenticularInput,
  type DigitalLenticularResolution,
} from "@/lib/digital-lenticular";

export type DigitalLenticularQrProps = {
  objectId: string;
  resolveUrl: string;
  title: string;
  frontImageUrl?: string;
  issuerLabel?: string;
};

export function DigitalLenticularQr({
  objectId,
  resolveUrl,
  title,
  frontImageUrl,
  issuerLabel,
}: DigitalLenticularQrProps) {
  const inputCheck = useMemo(
    () => validateDigitalLenticularInput(objectId, resolveUrl),
    [objectId, resolveUrl]
  );
  const [qrRun, setQrRun] = useState<{
    resolveUrl: string;
    dataUrl: string | null;
    error: string | null;
  } | null>(null);
  const qrDataUrl = qrRun?.resolveUrl === resolveUrl ? qrRun.dataUrl : null;
  const qrError = qrRun?.resolveUrl === resolveUrl ? qrRun.error : null;
  const [revealed, setRevealed] = useState(false);
  const [tiltEnabled, setTiltEnabled] = useState(false);
  const [tiltMessage, setTiltMessage] = useState(
    "Tilt is optional. The reveal button always works."
  );
  const [verificationRun, setVerificationRun] = useState<{
    requestKey: string;
    checking: boolean;
    result: DigitalLenticularResolution | null;
  } | null>(null);
  const requestKey = objectId + "\u0000" + resolveUrl;
  const checking = inputCheck.ok
    ? !verificationRun ||
      verificationRun.requestKey !== requestKey ||
      verificationRun.checking
    : false;
  const resolution = !inputCheck.ok
    ? ({
        state: "contract_mismatch",
        httpStatus: null,
        error: inputCheck.error,
      } satisfies DigitalLenticularResolution)
    : verificationRun?.requestKey === requestKey
      ? verificationRun.result
      : null;
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle"
  );
  const cardRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useRef(false);
  const baselineGamma = useRef<number | null>(null);
  const revealTimer = useRef<number | null>(null);
  const verificationSequence = useRef(0);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      prefersReducedMotion.current = media.matches;
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!inputCheck.ok) return;
    let active = true;
    const sequence = ++verificationSequence.current;
    resolveDigitalLenticularQr(objectId, resolveUrl).then(result => {
      if (active && sequence === verificationSequence.current) {
        setVerificationRun({
          requestKey,
          checking: false,
          result,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [inputCheck.ok, objectId, resolveUrl, requestKey]);

  useEffect(() => {
    if (!inputCheck.ok) return;
    let active = true;
    import("qrcode")
      .then(QRCode =>
        QRCode.toDataURL(resolveUrl, {
          errorCorrectionLevel: "H",
          margin: 4,
          width: 400,
          color: { dark: "#101114", light: "#ffffff" },
        })
      )
      .then(dataUrl => {
        if (active) {
          setQrRun({ resolveUrl, dataUrl, error: null });
        }
      })
      .catch(() => {
        if (active) {
          setQrRun({
            resolveUrl,
            dataUrl: null,
            error:
              "The QR image could not be prepared. Copy the scan link instead.",
          });
        }
      });
    return () => {
      active = false;
    };
  }, [inputCheck.ok, resolveUrl]);

  const verifyNow = useCallback(async () => {
    if (!inputCheck.ok) return;
    const sequence = ++verificationSequence.current;
    setVerificationRun({ requestKey, checking: true, result: null });
    const result = await resolveDigitalLenticularQr(objectId, resolveUrl);
    if (sequence === verificationSequence.current) {
      setVerificationRun({ requestKey, checking: false, result });
    }
  }, [inputCheck.ok, objectId, resolveUrl, requestKey]);

  useEffect(() => {
    if (!tiltEnabled) return;
    baselineGamma.current = null;
    const handleOrientation = (event: DeviceOrientationEvent) => {
      if (typeof event.gamma !== "number") return;
      if (baselineGamma.current === null) {
        baselineGamma.current = event.gamma;
        setTiltMessage("Tilt gently left or right to reveal the QR.");
        return;
      }
      const distance = Math.abs(event.gamma - baselineGamma.current);
      if (distance >= 10 && revealTimer.current === null) {
        revealTimer.current = window.setTimeout(() => {
          setRevealed(true);
          revealTimer.current = null;
        }, 120);
      } else if (distance <= 6) {
        if (revealTimer.current !== null)
          window.clearTimeout(revealTimer.current);
        revealTimer.current = null;
        setRevealed(false);
      }
    };
    window.addEventListener("deviceorientation", handleOrientation, true);
    return () => {
      window.removeEventListener("deviceorientation", handleOrientation, true);
      if (revealTimer.current !== null)
        window.clearTimeout(revealTimer.current);
      revealTimer.current = null;
      baselineGamma.current = null;
    };
  }, [tiltEnabled]);

  const enableTilt = async () => {
    if (!("DeviceOrientationEvent" in window)) {
      setTiltMessage(
        "Motion sensing is unavailable here. Use Reveal QR instead."
      );
      return;
    }
    const orientation = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<string>;
    };
    try {
      if (typeof orientation.requestPermission === "function") {
        const permission = await orientation.requestPermission();
        if (permission !== "granted") {
          setTiltMessage(
            "Tilt permission was not granted. Use Reveal QR instead."
          );
          return;
        }
      }
      setTiltEnabled(true);
      setTiltMessage("Move your phone gently left or right.");
    } catch {
      setTiltMessage("Tilt permission is unavailable. Use Reveal QR instead.");
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    if (!prefersReducedMotion.current) {
      cardRef.current.style.setProperty(
        "--lenticular-x",
        String(x * 14) + "px"
      );
      cardRef.current.style.setProperty(
        "--lenticular-y",
        String(y * 10) + "px"
      );
    }
    if (Math.abs(x) >= 0.18) setRevealed(true);
    else if (Math.abs(x) <= 0.12) setRevealed(false);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(resolveUrl);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  const state = resolution?.state;
  const statusText = resolution
    ? digitalLenticularStatusMessage(resolution)
    : "Checking the stored signed presentation.";
  const decisionName =
    typeof resolution?.decision?.decision === "string"
      ? resolution.decision.decision
      : null;
  const reasons = Array.isArray(resolution?.decision?.reasons)
    ? resolution.decision.reasons
        .filter((reason): reason is string => typeof reason === "string")
        .slice(0, 5)
    : [];

  return (
    <main className="min-h-screen bg-[#090a0d] px-4 py-10 text-white sm:px-6">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        <header className="space-y-3 text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-cyan-300/20 bg-cyan-300/5 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.22em] text-cyan-100">
            <Sparkles className="h-3.5 w-3.5" /> Digital lenticular reveal
          </div>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-5xl">
            {title}
          </h1>
          <p className="mx-auto max-w-2xl text-sm leading-6 text-slate-400 sm:text-base">
            Tilt, move, or press reveal to show the Living QR. This is a digital
            simulation, not a physical lenticular lens.
          </p>
        </header>

        <section className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.72fr)]">
          <div className="space-y-4">
            <div
              ref={cardRef}
              onPointerMove={handlePointerMove}
              className="relative mx-auto aspect-[4/5] w-full max-w-[560px] overflow-hidden rounded-[2rem] border border-white/10 bg-[#131720] shadow-[0_30px_100px_rgba(0,0,0,0.55)]"
              aria-label="Interactive digital lenticular QR card"
            >
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_22%_20%,rgba(34,211,238,0.25),transparent_32%),radial-gradient(circle_at_82%_78%,rgba(168,85,247,0.27),transparent_35%),linear-gradient(145deg,#17212c,#090b11_65%)]" />
              <div
                className="absolute inset-0 transition-opacity duration-500 motion-reduce:transition-none"
                style={{
                  opacity: revealed ? 0 : 1,
                  pointerEvents: revealed ? "none" : "auto",
                }}
                aria-hidden={revealed}
              >
                {frontImageUrl ? (
                  <Image
                    src={frontImageUrl}
                    alt=""
                    fill
                    unoptimized
                    sizes="(max-width: 768px) 100vw, 560px"
                    className="object-cover opacity-75"
                  />
                ) : (
                  <>
                    <div className="absolute -left-16 top-12 h-64 w-64 rounded-full border border-cyan-100/20" />
                    <div className="absolute -right-20 bottom-10 h-80 w-80 rounded-full border border-fuchsia-100/20" />
                    <div className="absolute inset-0 bg-[linear-gradient(115deg,transparent_20%,rgba(255,255,255,0.10)_48%,transparent_54%)]" />
                  </>
                )}
                <div
                  className="absolute inset-0 flex flex-col justify-between bg-gradient-to-b from-black/25 via-transparent to-black/80 p-6 sm:p-9"
                  style={{
                    transform:
                      "translate3d(var(--lenticular-x, 0px), var(--lenticular-y, 0px), 0)",
                  }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/30 px-3 py-1.5 text-xs text-white/80 backdrop-blur">
                      <ShieldCheck className="h-4 w-4" /> AuthiChain Living QR
                    </span>
                    <Sparkles className="h-5 w-5 text-cyan-100/80" />
                  </div>
                  <div className="space-y-3">
                    <p className="text-xs font-semibold uppercase tracking-[0.25em] text-cyan-100/80">
                      Tilt to reveal
                    </p>
                    <h2 className="max-w-sm text-3xl font-semibold leading-tight sm:text-4xl">
                      A signed record, one scan away.
                    </h2>
                    <p className="max-w-sm text-sm leading-6 text-white/70">
                      Reveal the QR to open the existing presentation on another
                      device.
                    </p>
                  </div>
                </div>
              </div>

              <div
                className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-white p-5 text-center transition-opacity duration-300 motion-reduce:transition-none"
                style={{
                  opacity: revealed ? 1 : 0,
                  pointerEvents: revealed ? "auto" : "none",
                }}
                aria-hidden={!revealed}
              >
                {qrDataUrl ? (
                  <Image
                    src={qrDataUrl}
                    alt="QR code linking to the AuthiChain Living QR resolver"
                    width={360}
                    height={360}
                    unoptimized
                    className="h-auto w-full max-w-[360px] select-none"
                  />
                ) : (
                  <div className="flex aspect-square w-full max-w-[300px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 text-slate-600">
                    {qrError ? (
                      <AlertCircle className="h-8 w-8" />
                    ) : (
                      <LoaderCircle className="h-8 w-8 animate-spin" />
                    )}
                    <p className="max-w-[220px] text-sm">
                      {qrError ?? "Preparing the scan-safe QR&"}
                    </p>
                  </div>
                )}
                <div className="space-y-1 text-slate-900">
                  <p className="text-sm font-semibold">
                    Scan with another device
                  </p>
                  <p className="break-all text-[10px] leading-4 text-slate-500">
                    {resolveUrl}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setRevealed(current => !current)}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-cyan-300 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-200"
                aria-pressed={revealed}
              >
                {revealed ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
                {revealed ? "Hide QR" : "Reveal QR"}
              </button>
              <button
                type="button"
                onClick={enableTilt}
                disabled={tiltEnabled}
                className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/15 px-4 py-2.5 text-sm text-white/85 transition hover:border-cyan-200/50 hover:bg-white/5 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-200"
              >
                <Smartphone className="h-4 w-4" />{" "}
                {tiltEnabled ? "Tilt enabled" : "Enable tilt"}
              </button>
              <button
                type="button"
                onClick={copyLink}
                className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/15 px-4 py-2.5 text-sm text-white/85 transition hover:border-white/30 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-200"
              >
                <Copy className="h-4 w-4" />{" "}
                {copyState === "copied" ? "Link copied" : "Copy link"}
              </button>
            </div>
            <p
              className="text-center text-xs text-slate-500"
              aria-live="polite"
            >
              {tiltMessage}
            </p>
            {copyState === "failed" && (
              <p className="text-center text-xs text-amber-200" role="status">
                Clipboard access is unavailable. Select the resolver URL in the
                QR panel to copy it.
              </p>
            )}
          </div>

          <aside className="space-y-4">
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 sm:p-6">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                {checking ? (
                  <LoaderCircle className="h-5 w-5 animate-spin text-cyan-200" />
                ) : state === "verified" ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-300" />
                ) : (
                  <AlertCircle className="h-5 w-5 text-amber-200" />
                )}
                Live verification
              </div>
              <p
                className="mt-3 text-sm leading-6 text-slate-300"
                role="status"
                aria-live="polite"
              >
                {checking
                  ? "Checking the stored signed presentation&"
                  : statusText}
              </p>
              {!checking && decisionName && (
                <p className="mt-3 inline-flex rounded-full border border-white/10 bg-black/20 px-3 py-1 font-mono text-xs text-slate-200">
                  Decision: {decisionName}
                </p>
              )}
              {issuerLabel && (
                <p className="mt-3 text-xs text-slate-500">
                  Display label (not independently checked): {issuerLabel}
                </p>
              )}
              {reasons.length > 0 && (
                <ul className="mt-3 list-inside list-disc space-y-1 text-xs text-slate-400">
                  {reasons.map(reason => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                onClick={verifyNow}
                disabled={checking || !inputCheck.ok}
                className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-cyan-200/30 bg-cyan-200/10 px-4 py-2.5 text-sm font-semibold text-cyan-100 transition hover:bg-cyan-200/15 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-200"
              >
                {checking ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <RotateCw className="h-4 w-4" />
                )}{" "}
                Verify now
              </button>
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <h2 className="text-sm font-semibold text-white">
                What this result means
              </h2>
              <p className="mt-2 text-sm leading-6 text-slate-400">
                A positive result verifies the stored signed presentation and
                its current verifier checks. It does not prove that the physical
                item in front of you is genuine or that this screen has not been
                copied.
              </p>
              <a
                href={resolveUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-4 inline-flex items-center gap-2 break-all text-xs font-medium text-cyan-200 underline underline-offset-4 hover:text-cyan-100"
              >
                Open canonical scan endpoint{" "}
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                Presentation identifier
              </p>
              <p className="mt-2 break-all font-mono text-xs text-slate-300">
                {objectId}
              </p>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                This identifier and QR URL are public lookup data, not a secret
                or anti-copy credential.
              </p>
            </div>
          </aside>
        </section>

        <footer className="flex flex-wrap items-center justify-center gap-2 text-center text-xs text-slate-600">
          <ShieldCheck className="h-4 w-4" />{" "}
          <span>
            Digital reveal only � no wallet � no payment � no physical
            inspection
          </span>
        </footer>
        {!inputCheck.ok && (
          <div
            className="rounded-xl border border-red-300/20 bg-red-300/5 p-4 text-sm text-red-100"
            role="alert"
          >
            This is not a valid canonical AuthiChain Living QR identifier or
            resolver URL.
          </div>
        )}
      </div>
    </main>
  );
}

export default DigitalLenticularQr;
