#!/usr/bin/env python3
"""
agentz-shadow-listener.py
$0-spend, shadow/read-only real-time audio listener & coaching cue detector
for AgentZ local bridge workflows.

Guardrails:
- Shadow / read-only mode ONLY: zero auto-posting to Twitch/chat, zero emails,
  zero secrets or paid API keys.
- Defaults to --dry-run (writes local JSONL only; does not POST unless
  --post-bridge is explicitly passed).
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.error
import urllib.request

DEFAULT_BRIDGE_URL = "http://127.0.0.1:4099/shadow-event"
DEFAULT_OUTPUT_JSONL = "shadow-transcript.jsonl"
DEFAULT_MODEL = "base"
DEFAULT_CHUNK_SECONDS = 8
SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2  # 16-bit signed little-endian mono PCM

DEMO_CHUNKS: List[Tuple[str, float, str]] = [
    (
        "demo",
        0.96,
        "Welcome back everyone to MasterAI Labs, we are testing a local agent workflow tonight.",
    ),
    (
        "demo",
        0.94,
        "Wait, how do you actually handle pricing when an agent calls another tool or API?",
    ),
    (
        "demo",
        0.93,
        "Honestly my pet raccoon could ship a cleaner JSON schema than half these enterprise demos.",
    ),
    (
        "demo",
        0.95,
        "If anyone in chat is building B2B SaaS or automation pipelines, what stack are you running?",
    ),
]

QUESTION_RE = re.compile(
    r"(\?|\b(how|what|why|when|where|who|can we|should we|do you|have you|is there|anyone)\b)",
    re.IGNORECASE,
)
PRICING_RE = re.compile(
    r"\b(price|pricing|cost|budget|spend|revenue|roi|enterprise|b2b|contract|saas|business|margin|deal|invoice|x402)\b",
    re.IGNORECASE,
)
HUMOR_RACCOON_RE = re.compile(
    r"\b(raccoon|trash panda|funny|joke|lol|lmao|hilarious|chaos|cursed|meme|ship it|spaghetti)\b",
    re.IGNORECASE,
)


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class CueDetector:
    """Tiny rule-based cue/icebreaker detector with cooldown to avoid spam."""

    def __init__(self, cooldown_seconds: float = 20.0) -> None:
        self.cooldown_seconds = cooldown_seconds
        self._last_fired: Dict[str, float] = {}

    def _can_fire(self, category: str, now_mono: float) -> bool:
        prev = self._last_fired.get(category)
        if prev is not None and (now_mono - prev) < self.cooldown_seconds:
            return False
        self._last_fired[category] = now_mono
        return True

    def detect(self, text: str) -> Optional[str]:
        cleaned = text.strip()
        if not cleaned:
            return None
        now_mono = time.monotonic()

        if HUMOR_RACCOON_RE.search(cleaned) and self._can_fire("humor", now_mono):
            return (
                "[cue:humor] Light riff opening — match the energy with one crisp, "
                "self-aware quip and keep it warm (no pitch)."
            )
        if PRICING_RE.search(cleaned) and self._can_fire("pricing", now_mono):
            return (
                "[cue:pricing] Commercial/pricing mention — stay curious first; "
                "ask how they measure value or overhead before mentioning $0-spend pilots."
            )
        if QUESTION_RE.search(cleaned) and self._can_fire("question", now_mono):
            return (
                "[cue:question] Direct question detected — jot a concise 1-line "
                "experience-based answer if you want to chime in manually."
            )
        return None


def append_jsonl(output_path: Path, event: Dict[str, Any]) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(event, ensure_ascii=False) + "\n")


def post_to_bridge(bridge_url: str, event: Dict[str, Any], timeout: float = 1.5) -> bool:
    """POST shadow event to local loopback bridge using stdlib urllib only."""
    payload = json.dumps(event, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        bridge_url,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "X-AgentZ-Shadow": "true",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return 200 <= resp.status < 300
    except urllib.error.URLError as exc:
        print(f"[bridge] offline or unreachable ({bridge_url}): {exc.reason}", file=sys.stderr)
    except Exception as exc:  # pragma: no cover - defensive fallback
        print(f"[bridge] warning ({bridge_url}): {exc}", file=sys.stderr)
    return False


def emit_event(
    *,
    source: str,
    text: str,
    confidence: float,
    detector: CueDetector,
    output_path: Path,
    bridge_url: str,
    post_bridge: bool,
    timeout: float,
) -> Dict[str, Any]:
    event: Dict[str, Any] = {
        "ts": utc_now_iso(),
        "source": source,
        "text": text.strip(),
        "confidence": round(float(confidence), 3),
        "suggested_hook": detector.detect(text),
    }
    append_jsonl(output_path, event)

    status = "dry-run"
    if post_bridge:
        ok = post_to_bridge(bridge_url, event, timeout=timeout)
        status = "bridge:ok" if ok else "bridge:offline"

    print(f"[{event['ts']}] ({source} | conf={event['confidence']:.2f} | {status}) {event['text']}")
    if event["suggested_hook"]:
        print(f"  -> {event['suggested_hook']}")
    return event


def load_whisper_model(model_size: str):
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError:
        print(
            "Missing optional dependency 'faster-whisper'.\n"
            "Install locally ($0, CPU int8): pip install faster-whisper\n"
            "Or run zero-dependency test now: python agentz-shadow-listener.py --mode demo",
            file=sys.stderr,
        )
        raise SystemExit(2)

    print(f"[whisper] Loading model '{model_size}' on CPU (int8)...")
    return WhisperModel(model_size, device="cpu", compute_type="int8")


def avg_segment_confidence(segment: Any) -> float:
    avg_logprob = getattr(segment, "avg_logprob", None)
    if avg_logprob is None:
        return 0.75
    # Map typical logprob range [-1.5, 0.0] smoothly into [0.0, 1.0]
    import math

    return max(0.0, min(1.0, math.exp(float(avg_logprob))))


def run_demo_mode(
    detector: CueDetector,
    output_path: Path,
    bridge_url: str,
    post_bridge: bool,
    timeout: float,
    delay_seconds: float,
) -> int:
    print(f"[demo] Running synthetic shadow session ({len(DEMO_CHUNKS)} chunks)...")
    for idx, (source, confidence, text) in enumerate(DEMO_CHUNKS):
        emit_event(
            source=source,
            text=text,
            confidence=confidence,
            detector=detector,
            output_path=output_path,
            bridge_url=bridge_url,
            post_bridge=post_bridge,
            timeout=timeout,
        )
        if delay_seconds > 0 and idx < len(DEMO_CHUNKS) - 1:
            time.sleep(delay_seconds)
    print(f"[demo] Done. Transcript saved to {output_path}")
    return 0


def run_file_mode(
    input_path: str,
    model_size: str,
    detector: CueDetector,
    output_path: Path,
    bridge_url: str,
    post_bridge: bool,
    timeout: float,
) -> int:
    audio_file = Path(input_path)
    if not audio_file.exists():
        print(f"Input audio file not found: {audio_file}", file=sys.stderr)
        return 2

    model = load_whisper_model(model_size)
    print(f"[file] Transcribing {audio_file} ...")
    segments, _info = model.transcribe(str(audio_file), beam_size=1, vad_filter=True)
    count = 0
    for seg in segments:
        text = (getattr(seg, "text", "") or "").strip()
        if not text:
            continue
        emit_event(
            source=f"file:{audio_file.name}",
            text=text,
            confidence=avg_segment_confidence(seg),
            detector=detector,
            output_path=output_path,
            bridge_url=bridge_url,
            post_bridge=post_bridge,
            timeout=timeout,
        )
        count += 1
    print(f"[file] Done. {count} segment(s) saved to {output_path}")
    return 0


def _check_stream_tools() -> bool:
    missing = [tool for tool in ("streamlink", "ffmpeg") if shutil.which(tool) is None]
    if missing:
        print(
            f"Missing required stream tool(s): {', '.join(missing)}\n"
            "Install on Windows (free): winget install Gyan.FFmpeg streamlink.streamlink\n"
            "Then open a new PowerShell window and retry.",
            file=sys.stderr,
        )
        return False
    return True


def _terminate_proc(proc: Optional[subprocess.Popen]) -> None:
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=3)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def run_stream_mode(
    stream_url: str,
    model_size: str,
    chunk_seconds: int,
    detector: CueDetector,
    output_path: Path,
    bridge_url: str,
    post_bridge: bool,
    timeout: float,
) -> int:
    if not _check_stream_tools():
        return 2

    model = load_whisper_model(model_size)
    bytes_per_chunk = SAMPLE_RATE * BYTES_PER_SAMPLE * max(2, chunk_seconds)
    stop_flag = {"stop": False}

    def _handle_stop(_signum: int, _frame: Any) -> None:
        stop_flag["stop"] = True

    signal.signal(signal.SIGINT, _handle_stop)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_stop)

    print(f"[stream] Shadowing audio from {stream_url} (chunk={chunk_seconds}s). Press Ctrl+C to stop.")
    streamlink_cmd = [
        "streamlink",
        "--stdout",
        "--loglevel",
        "warning",
        stream_url,
        "audio_only,best",
    ]
    ffmpeg_cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "-f",
        "s16le",
        "pipe:1",
    ]

    sl_proc: Optional[subprocess.Popen] = None
    ff_proc: Optional[subprocess.Popen] = None
    try:
        sl_proc = subprocess.Popen(streamlink_cmd, stdout=subprocess.PIPE, stderr=sys.stderr)
        assert sl_proc.stdout is not None
        ff_proc = subprocess.Popen(
            ffmpeg_cmd,
            stdin=sl_proc.stdout,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
        )
        # Allow ffmpeg to own the pipe read end cleanly
        sl_proc.stdout.close()
        assert ff_proc.stdout is not None

        import wave

        while not stop_flag["stop"]:
            raw_pcm = ff_proc.stdout.read(bytes_per_chunk)
            if not raw_pcm:
                break
            if len(raw_pcm) < SAMPLE_RATE * BYTES_PER_SAMPLE:
                continue

            tmp_path: Optional[str] = None
            try:
                with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
                    tmp_path = tf.name
                with wave.open(tmp_path, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(BYTES_PER_SAMPLE)
                    wf.setframerate(SAMPLE_RATE)
                    wf.writeframes(raw_pcm)

                segments, _info = model.transcribe(tmp_path, beam_size=1, vad_filter=True)
                for seg in segments:
                    text = (getattr(seg, "text", "") or "").strip()
                    if not text:
                        continue
                    emit_event(
                        source=f"stream:{stream_url}",
                        text=text,
                        confidence=avg_segment_confidence(seg),
                        detector=detector,
                        output_path=output_path,
                        bridge_url=bridge_url,
                        post_bridge=post_bridge,
                        timeout=timeout,
                    )
            finally:
                if tmp_path and os.path.exists(tmp_path):
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass
    except KeyboardInterrupt:
        print("\n[stream] Stopped by user (Ctrl+C).")
    finally:
        _terminate_proc(ff_proc)
        _terminate_proc(sl_proc)
        print(f"[stream] Clean exit. Transcript saved to {output_path}")
    return 0


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="AgentZ shadow-only real-time audio listener & coaching cue detector ($0 local)."
    )
    parser.add_argument(
        "--mode",
        choices=("demo", "file", "stream"),
        default="demo",
        help="Input mode: demo (zero-dependency synthetic), file (local audio), or stream (URL via streamlink+ffmpeg).",
    )
    parser.add_argument("--input", help="Local audio file path (required for --mode file).")
    parser.add_argument("--url", help="Twitch or public stream URL (required for --mode stream).")
    parser.add_argument(
        "--model",
        choices=("tiny", "base", "small"),
        default=DEFAULT_MODEL,
        help="faster-whisper model size on CPU int8 (default: base).",
    )
    parser.add_argument(
        "--chunk-seconds",
        type=int,
        default=DEFAULT_CHUNK_SECONDS,
        help="PCM chunk length in seconds for --mode stream (default: 8).",
    )
    parser.add_argument(
        "--output",
        default=DEFAULT_OUTPUT_JSONL,
        help=f"Output JSONL file path (default: {DEFAULT_OUTPUT_JSONL}).",
    )
    parser.add_argument(
        "--bridge-url",
        default=DEFAULT_BRIDGE_URL,
        help=f"Local bridge POST URL (default: {DEFAULT_BRIDGE_URL}).",
    )
    bridge_group = parser.add_mutually_exclusive_group()
    bridge_group.add_argument(
        "--dry-run",
        action="store_true",
        help="Write local JSONL only; do not POST to local bridge (default behavior).",
    )
    bridge_group.add_argument(
        "--post-bridge",
        action="store_true",
        help="POST each shadow event to --bridge-url (fails gracefully if offline).",
    )
    parser.add_argument(
        "--bridge-timeout",
        type=float,
        default=1.5,
        help="HTTP POST timeout in seconds for local bridge (default: 1.5).",
    )
    parser.add_argument(
        "--cooldown",
        type=float,
        default=0.0,
        help="Minimum seconds between coaching cues of the same category (default: 0 in demo, 20 in live modes).",
    )
    parser.add_argument(
        "--demo-delay",
        type=float,
        default=0.0,
        help="Optional pause between synthetic chunks in --mode demo (default: 0.0).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    output_path = Path(args.output)
    post_bridge = bool(args.post_bridge) and not bool(args.dry_run)
    cooldown = args.cooldown if args.cooldown > 0 else (0.0 if args.mode == "demo" else 20.0)
    detector = CueDetector(cooldown_seconds=cooldown)

    if args.mode == "demo":
        return run_demo_mode(
            detector=detector,
            output_path=output_path,
            bridge_url=args.bridge_url,
            post_bridge=post_bridge,
            timeout=args.bridge_timeout,
            delay_seconds=args.demo_delay,
        )
    if args.mode == "file":
        if not args.input:
            print("Error: --input <audio_path> is required for --mode file", file=sys.stderr)
            return 2
        return run_file_mode(
            input_path=args.input,
            model_size=args.model,
            detector=detector,
            output_path=output_path,
            bridge_url=args.bridge_url,
            post_bridge=post_bridge,
            timeout=args.bridge_timeout,
        )
    if args.mode == "stream":
        if not args.url:
            print("Error: --url <stream_url> is required for --mode stream", file=sys.stderr)
            return 2
        return run_stream_mode(
            stream_url=args.url,
            model_size=args.model,
            chunk_seconds=args.chunk_seconds,
            detector=detector,
            output_path=output_path,
            bridge_url=args.bridge_url,
            post_bridge=post_bridge,
            timeout=args.bridge_timeout,
        )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
