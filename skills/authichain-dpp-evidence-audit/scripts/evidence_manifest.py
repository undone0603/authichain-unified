#!/usr/bin/env python3
"""Create and verify SHA-256 manifests for an AuthiChain evidence directory.

The manifest proves byte-for-byte integrity of saved files after capture. It
does not prove that a source is true, authoritative, current, or about a
particular physical product.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

SCHEMA = "authichain.evidence-manifest.v1"
CHUNK_SIZE = 1024 * 1024


def sha256_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(CHUNK_SIZE)
            if not chunk:
                break
            size += len(chunk)
            digest.update(chunk)
    return digest.hexdigest(), size


def _safe_relative_path(raw: Any) -> PurePosixPath | None:
    if not isinstance(raw, str) or not raw or "\\" in raw:
        return None
    candidate = PurePosixPath(raw)
    if candidate.is_absolute() or any(part in ("", ".", "..") for part in candidate.parts):
        return None
    return candidate


def _walk_files(root: Path, excluded: Path | None = None):
    for path in sorted(root.rglob("*"), key=lambda item: item.as_posix()):
        if path.is_symlink():
            raise ValueError(f"symlinks are not permitted: {path.relative_to(root).as_posix()}")
        if path.is_dir():
            continue
        if not path.is_file():
            continue
        resolved = path.resolve(strict=True)
        if not resolved.is_relative_to(root):
            raise ValueError(f"path escapes evidence root: {path.relative_to(root).as_posix()}")
        if excluded is not None and resolved == excluded:
            continue
        yield path


def create_manifest(root: Path, output: Path) -> dict[str, Any]:
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise ValueError("evidence root must be a directory")
    output = output.resolve()
    entries = []
    for path in _walk_files(root, excluded=output):
        relative = path.relative_to(root).as_posix()
        if _safe_relative_path(relative) is None:
            raise ValueError(f"unsafe evidence path: {relative}")
        digest, size = sha256_file(path)
        entries.append({"path": relative, "bytes": size, "sha256": digest})

    manifest = {
        "schema": SCHEMA,
        "generated_at_utc": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "root_label": root.name,
        "files": entries,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(prefix=".evidence-manifest-", dir=str(output.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(manifest, handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_name, output)
    except Exception:
        try:
            os.unlink(temporary_name)
        except OSError:
            pass
        raise
    return manifest


def verify_manifest(root: Path, manifest_path: Path) -> dict[str, Any]:
    root = root.resolve(strict=True)
    manifest_path = manifest_path.resolve(strict=True)
    result: dict[str, Any] = {
        "status": "failed",
        "checked_files": 0,
        "missing": [],
        "unexpected": [],
        "mismatched": [],
        "unsafe_paths": [],
        "errors": [],
    }
    if not root.is_dir():
        result["errors"].append("evidence root must be a directory")
        return result
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        result["errors"].append(f"cannot read manifest: {type(exc).__name__}")
        return result
    if not isinstance(manifest, dict) or manifest.get("schema") != SCHEMA:
        result["errors"].append("unsupported or missing manifest schema")
        return result
    entries = manifest.get("files")
    if not isinstance(entries, list):
        result["errors"].append("manifest files must be an array")
        return result

    seen: set[str] = set()
    expected: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            result["unsafe_paths"].append(str(entry))
            continue
        relative = _safe_relative_path(entry.get("path"))
        if relative is None:
            result["unsafe_paths"].append(str(entry.get("path")))
            continue
        rel_text = relative.as_posix()
        if rel_text in seen:
            result["unsafe_paths"].append(rel_text + " (duplicate)")
            continue
        seen.add(rel_text)
        expected.add(rel_text)
        candidate = root.joinpath(*relative.parts)
        try:
            # Check each path component so a symlink cannot redirect the read.
            current = root
            for part in relative.parts:
                current = current / part
                if current.is_symlink():
                    raise ValueError("symlink")
            resolved = candidate.resolve(strict=True)
            if not resolved.is_relative_to(root) or not resolved.is_file():
                raise ValueError("outside root or not a regular file")
            digest, size = sha256_file(resolved)
        except FileNotFoundError:
            result["missing"].append(rel_text)
            continue
        except (OSError, ValueError):
            result["unsafe_paths"].append(rel_text)
            continue

        result["checked_files"] += 1
        if digest != entry.get("sha256") or size != entry.get("bytes"):
            result["mismatched"].append({
                "path": rel_text,
                "expected_sha256": entry.get("sha256"),
                "actual_sha256": digest,
                "expected_bytes": entry.get("bytes"),
                "actual_bytes": size,
            })

    try:
        actual = {
            path.relative_to(root).as_posix()
            for path in _walk_files(root, excluded=manifest_path)
        }
    except (OSError, ValueError) as exc:
        result["errors"].append(str(exc))
        actual = set()
    result["unexpected"] = sorted(actual - expected)
    result["status"] = "verified" if not any(
        result[key] for key in ("missing", "unexpected", "mismatched", "unsafe_paths", "errors")
    ) else "failed"
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    create = subparsers.add_parser("create", help="create a SHA-256 evidence manifest")
    create.add_argument("--root", required=True, type=Path, help="directory containing captured evidence")
    create.add_argument("--output", required=True, type=Path, help="manifest output path")

    verify = subparsers.add_parser("verify", help="verify a saved evidence manifest")
    verify.add_argument("--root", required=True, type=Path, help="directory containing captured evidence")
    verify.add_argument("--manifest", required=True, type=Path, help="manifest JSON path")

    args = parser.parse_args()
    try:
        if args.command == "create":
            manifest = create_manifest(args.root, args.output)
            digest, size = sha256_file(args.output)
            print(json.dumps({
                "status": "created",
                "file_count": len(manifest["files"]),
                "manifest_path": str(args.output),
                "manifest_bytes": size,
                "manifest_sha256": digest,
            }, indent=2))
            return 0
        result = verify_manifest(args.root, args.manifest)
        print(json.dumps(result, indent=2))
        return 0 if result["status"] == "verified" else 1
    except (OSError, ValueError) as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
