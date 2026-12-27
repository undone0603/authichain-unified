"""Evidence-first investigation of ChatGPT MFA enrollment claims.

Read-only and zero-cost: fetches only fixed public OpenAI help documents and
AuthiChain's public A2A Agent Card, hashes the observed bytes, and records an
evidence report. It never authenticates to OpenAI, reads browser cookies,
submits a private account request, sends an A2A task, calls paid tools, or
infers the user's account state from a successful login.

The current enrollment state is deliberately UNKNOWN unless an authoritative
account-specific observation is supplied through a later, separately reviewed
adapter. Public documentation is policy evidence, not account-state evidence.
"""
from __future__ import annotations

from datetime import datetime, timezone
from html.parser import HTMLParser
import hashlib
import json
from pathlib import Path
import re
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlsplit

OPENAI_MFA_DOC = "https://help.openai.com/en/articles/7967234-managing-multi-factor-authentication-mfa"
OPENAI_SECURITY_HISTORY_DOC = "https://help.openai.com/en/articles/8304786-keeping-your-openai-account-secure"
AUTHICHAIN_AGENT_CARD = "https://authichain.com/.well-known/agent-card.json"
ALLOWED_DOCUMENTS = {
    OPENAI_MFA_DOC: "help.openai.com",
    OPENAI_SECURITY_HISTORY_DOC: "help.openai.com",
    AUTHICHAIN_AGENT_CARD: "authichain.com",
}
REPO_ROOT = Path(__file__).resolve().parents[3]
A2A_IMPLEMENTATION = REPO_ROOT / "src" / "lib" / "a2a-jsonrpc.ts"
EVIDENCE_DIR = REPO_ROOT / "agentz" / "logs" / "reports" / "openai-mfa-investigation"
MAX_BYTES = 1_000_000
TIMEOUT_SECONDS = 12


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        clean = " ".join(data.split())
        if clean:
            self.parts.append(clean)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sanitize_message(value: Any) -> str:
    """Bound and redact likely secrets before persisting the submitted message."""
    if not isinstance(value, str):
        raise ValueError("message must be a string")
    message = value.strip()
    if not message or len(message) > 4000:
        raise ValueError("message must contain 1-4000 characters")
    message = re.sub(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]+=*", "Bearer [REDACTED]", message)
    message = re.sub(r"\bsk-[A-Za-z0-9_-]{12,}\b", "[REDACTED_API_KEY]", message)
    message = re.sub(
        r"(?i)(password|passcode|recovery code|one[- ]time code|otp)\s*[:=]\s*\S+",
        r"\1=[REDACTED]",
        message,
    )
    message = re.sub(r"(?<!\d)\d{6}(?!\d)", "[REDACTED_6_DIGIT_CODE]", message)
    return message[:4000]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _validate_url(url: str) -> None:
    expected_host = ALLOWED_DOCUMENTS.get(url)
    parsed = urlsplit(url)
    if (
        expected_host is None
        or parsed.scheme != "https"
        or parsed.hostname != expected_host
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("URL is not on the fixed public evidence allowlist")


def fetch_public_document(url: str) -> dict[str, Any]:
    """Fetch a fixed unauthenticated public document; never follow redirects."""
    _validate_url(url)
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json, text/html;q=0.9",
            "User-Agent": "AuthiChain-AgentZ-MFA-Evidence/1.0",
        },
        method="GET",
    )
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=TIMEOUT_SECONDS) as response:
            status = int(response.status)
            final_url = response.geturl()
            content_type = response.headers.get("Content-Type", "")
            body = response.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as exc:
        # A redirect is deliberately not followed; no headers/cookies are sent on.
        return {
            "url": url,
            "status": int(exc.code),
            "ok": False,
            "reason": "redirect_or_http_error",
        }
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {
            "url": url,
            "status": None,
            "ok": False,
            "reason": type(exc).__name__,
        }
    if len(body) > MAX_BYTES:
        return {"url": url, "status": status, "ok": False, "reason": "body_too_large"}
    if final_url != url:
        return {"url": url, "status": status, "ok": False, "reason": "unexpected_redirect"}
    return {
        "url": url,
        "status": status,
        "ok": status == 200,
        "content_type": content_type.split(";", 1)[0],
        "byte_length": len(body),
        "sha256": sha256_bytes(body),
        "body": body,
    }


def _document_text(body: bytes, content_type: str) -> str:
    raw = body.decode("utf-8", errors="replace")
    if "json" in content_type.lower() or raw.lstrip().startswith("{"):
        return raw
    parser = _TextExtractor()
    parser.feed(raw)
    return " ".join(parser.parts)


def inspect_openai_docs(fetcher=fetch_public_document) -> dict[str, Any]:
    definitions = {
        "mfa_management": {
            "url": OPENAI_MFA_DOC,
            "required_markers": (
                "Multi-factor authentication",
                "Security and login",
                "After setup, MFA will be active",
            ),
        },
        "security_history": {
            "url": OPENAI_SECURITY_HISTORY_DOC,
            "required_markers": (
                "Security history",
                "changes to multi-factor authentication",
            ),
        },
    }
    results: dict[str, Any] = {}
    for name, definition in definitions.items():
        observation = fetcher(definition["url"])
        if not observation.get("ok") or not isinstance(observation.get("body"), bytes):
            results[name] = {
                "status": "UNAVAILABLE",
                "url": definition["url"],
                "http_status": observation.get("status"),
                "reason": observation.get("reason", "fetch_failed"),
            }
            continue
        text = _document_text(
            observation["body"], observation.get("content_type", "text/html")
        )
        markers = {
            marker: marker.casefold() in text.casefold()
            for marker in definition["required_markers"]
        }
        results[name] = {
            "status": "PUBLIC_DOCUMENT_MATCH" if all(markers.values()) else "CONTENT_CHANGED_REVIEW_REQUIRED",
            "url": definition["url"],
            "http_status": observation.get("status"),
            "content_type": observation.get("content_type"),
            "byte_length": observation.get("byte_length"),
            "sha256": observation.get("sha256"),
            "marker_checks": markers,
        }
    return results


def inspect_authichain_a2a(fetcher=fetch_public_document) -> dict[str, Any]:
    observation = fetcher(AUTHICHAIN_AGENT_CARD)
    if not observation.get("ok") or not isinstance(observation.get("body"), bytes):
        return {
            "status": "UNAVAILABLE",
            "url": AUTHICHAIN_AGENT_CARD,
            "http_status": observation.get("status"),
            "reason": observation.get("reason", "fetch_failed"),
            "task_sent": False,
        }
    try:
        card = json.loads(observation["body"].decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {
            "status": "INVALID_CARD",
            "url": AUTHICHAIN_AGENT_CARD,
            "sha256": observation.get("sha256"),
            "task_sent": False,
        }
    if not isinstance(card, dict):
        return {
            "status": "INVALID_CARD",
            "url": AUTHICHAIN_AGENT_CARD,
            "sha256": observation.get("sha256"),
            "task_sent": False,
        }
    interfaces = card.get("supportedInterfaces")
    skills = card.get("skills")
    skill_ids = [
        str(item.get("id"))
        for item in skills
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    ]
    supports_jsonrpc_1 = any(
        isinstance(item, dict)
        and item.get("protocolBinding") == "JSONRPC"
        and item.get("protocolVersion") == "1.0"
        and item.get("url") == "https://authichain.com/api/a2a"
        for item in (interfaces or [])
    )
    return {
        "status": "DESCRIPTOR_OBSERVED",
        "url": AUTHICHAIN_AGENT_CARD,
        "http_status": observation.get("status"),
        "byte_length": observation.get("byte_length"),
        "sha256": observation.get("sha256"),
        "agent_name": card.get("name"),
        "card_version": card.get("version"),
        "supports_jsonrpc_1_0": supports_jsonrpc_1,
        "advertised_skill_ids": skill_ids,
        "advertises_openai_account_security_skill": any(
            "openai" in skill.casefold() and ("mfa" in skill.casefold() or "account" in skill.casefold())
            for skill in skill_ids
        ),
        "task_sent": False,
        "task_not_sent_reason": (
            "No advertised skill authorizes OpenAI account-security inspection; "
            "the repository's current A2A SendMessage implementation returns a fixed "
            "evidence explanation rather than investigating the supplied message."
        ),
    }


def inspect_a2a_implementation() -> dict[str, Any]:
    if not A2A_IMPLEMENTATION.is_file():
        return {"status": "SOURCE_NOT_FOUND"}
    source = A2A_IMPLEMENTATION.read_bytes()
    text = source.decode("utf-8", errors="replace")
    fixed_response = (
        "const EVIDENCE_TEXT" in text
        and (
            "parts: [{ text: EVIDENCE_TEXT }]" in text
            or "parts: [{ text: responseText }]" in text
        )
        and "function sendMessage(" in text
    )
    return {
        "status": "FIXED_DEMONSTRATION_RESPONSE" if fixed_response else "REVIEW_REQUIRED",
        "source_path": "src/lib/a2a-jsonrpc.ts",
        "source_sha256": sha256_bytes(source),
        "custom_message_investigation": not fixed_response,
    }


def assess_evidence(
    message: str,
    openai_docs: dict[str, Any],
    authichain_a2a: dict[str, Any],
    a2a_source: dict[str, Any],
) -> dict[str, Any]:
    """Conservative result: public information never establishes account state."""
    topic = "openai_mfa_enrollment" if ("mfa" in message.casefold() or "multi-factor" in message.casefold()) else "message"
    mfa_doc_ok = openai_docs.get("mfa_management", {}).get("status") == "PUBLIC_DOCUMENT_MATCH"
    history_doc_ok = openai_docs.get("security_history", {}).get("status") == "PUBLIC_DOCUMENT_MATCH"
    card_observed = authichain_a2a.get("status") == "DESCRIPTOR_OBSERVED"
    source_canned = a2a_source.get("status") == "FIXED_DEMONSTRATION_RESPONSE"
    return {
        "topic": topic,
        "current_account_mfa_state": "UNKNOWN",
        "claim_mfa_disabled": "NOT_PROVEN",
        "confidence_in_account_state": "NONE",
        "public_policy_evidence": {
            "mfa_management_document_verified": mfa_doc_ok,
            "security_history_document_verified": history_doc_ok,
            "meaning": (
                "OpenAI documents where to manage MFA and that security history records MFA changes. "
                "These public documents do not disclose this account's current enrolled methods."
            ),
        },
        "authichain_agent_evidence": {
            "agent_card_observed": card_observed,
            "a2a_source_is_fixed_demo": source_canned,
            "custom_investigation_performed_by_a2a": False,
        },
        "successful_login_is_mfa_evidence": False,
        "absence_of_second_factor_prompt_is_mfa_evidence": False,
        "evidence_required_to_resolve": [
            "Current signed-in ChatGPT Security and login > Multi-factor authentication view for the correct account, showing enabled methods or none enabled.",
            "Security History events covering the most recent relevant MFA changes, with timestamps.",
            "If the account UI cannot be inspected, an account-verified OpenAI Support response confirming the current enrollment state.",
        ],
        "conclusion": (
            "The submitted claim that MFA is disabled is not proven. Current enrollment remains unknown. "
            "No account-specific OpenAI record was accessed."
        ),
    }


def collect_evidence(
    message: str,
    *,
    evidence_dir: Path = EVIDENCE_DIR,
    fetcher=fetch_public_document,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    submitted = sanitize_message(message)
    docs = inspect_openai_docs(fetcher)
    card = inspect_authichain_a2a(fetcher)
    implementation = inspect_a2a_implementation()
    assessment = assess_evidence(submitted, docs, card, implementation)
    report = {
        "schema": "org.authichain.agentz.message-investigation/v1",
        "workflow_id": "openai_mfa_message_investigation",
        "observed_at": now.astimezone(timezone.utc).isoformat(),
        "submitted_message": submitted,
        # Hash only the sanitized text; avoid a stable digest of likely secrets
        # from the original untrusted request.
        "submitted_message_sha256": sha256_bytes(submitted.encode("utf-8")),
        "execution": {
            "network_access": "unauthenticated GET only to fixed allowlisted public pages",
            "credentials_read": False,
            "browser_session_read": False,
            "account_login_attempted": False,
            "a2a_task_sent": False,
            "paid_calls": 0,
            "writes_to_openai": 0,
        },
        "openai_public_documents": docs,
        "authichain_a2a_descriptor": card,
        "authichain_a2a_implementation": implementation,
        "assessment": assessment,
    }
    canonical = json.dumps(report, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    report["report_sha256"] = sha256_bytes(canonical)
    evidence_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{now.strftime('%Y%m%dT%H%M%SZ')}-{report['submitted_message_sha256'][:12]}.json"
    output = evidence_dir / filename
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    report["evidence_path"] = str(output)
    return report


def run(ctx: Any) -> dict[str, str]:
    """AgentZ workflow handler. Takes parameters.message; never sends a task."""
    mode = getattr(getattr(ctx, "mode", None), "value", "")
    if mode == "dry-run":
        return {"status": "skipped", "notes": "No network requests or evidence writes in dry-run"}
    if mode not in {"auto", "confirm"}:
        return {"status": "blocked", "notes": "Only read-only auto or confirm mode is accepted"}
    message = (getattr(ctx, "parameters", {}) or {}).get("message")
    if not isinstance(message, str) or not message.strip():
        return {
            "status": "blocked",
            "notes": "Provide parameters.message with the exact submitted message to investigate",
        }
    result = ctx.step(
        "Fetch fixed public OpenAI security guidance and AuthiChain A2A descriptor; save an evidence report (no login, no task, no paid call)",
        action=lambda: collect_evidence(message),
    )
    if result is None:
        return {"status": "skipped", "notes": "Investigation was not executed"}
    state = {
        "observed_at": result["observed_at"],
        "submitted_message_sha256": result["submitted_message_sha256"],
        "report_sha256": result["report_sha256"],
        "evidence_path": result["evidence_path"],
        "current_account_mfa_state": result["assessment"]["current_account_mfa_state"],
        "claim_mfa_disabled": result["assessment"]["claim_mfa_disabled"],
    }
    if hasattr(ctx, "save_state"):
        ctx.save_state(state)
    status = "ok" if all(
        item.get("status") == "PUBLIC_DOCUMENT_MATCH"
        for item in result["openai_public_documents"].values()
    ) and result["authichain_a2a_descriptor"].get("status") == "DESCRIPTOR_OBSERVED" else "failed"
    return {
        "status": status,
        "notes": (
            f"Public evidence report saved: {result['evidence_path']}; "
            f"report SHA-256 {result['report_sha256']}; account MFA state remains UNKNOWN"
        ),
    }
