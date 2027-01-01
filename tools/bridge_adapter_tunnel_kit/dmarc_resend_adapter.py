"""Resend + Cloudflare Email Routing Deliverability Adapter (Dry-Run Only).

Features:
- Pre-send DNS/MX/DMARC/DKIM hygiene gate via public Cloudflare DoH
- Blocks 550-prone missing-MX / null-MX targets
- Flags strict gateways and recommends free no-CAPTCHA web-form fallback
  after 4.4.1 delays or 550 bounces
- Formats outbound 5-line "Urgent Yes" payloads aligned with
  `workflows/deal_making_outreach` and verified Resend DKIM identity
  (`resend._domainkey.authichain.com`) under strict `_dmarc.authichain.com`
  (`p=reject; sp=reject; adkim=s; aspf=s;`)

Guardrails:
- Strictly dry-run only (zero live email sends)
- Zero hardcoded API keys or private secrets
- Zero trigger words allowed in formatted outbound copy
"""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional

DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query"
DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (compatible; Google-Agent; "
    "+https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
)

RESEND_DKIM_SELECTOR = "resend._domainkey.authichain.com"
DMARC_RECORD_HOST = "_dmarc.authichain.com"
SENDER_IDENTITY = "Zachary Kietzman <zach@authichain.com>"
FOUNDER_SIGNOFF = "Zachary Kietzman\nFounder, AuthiChain"

STRICT_GATEWAY_MARKERS = (
    "pphosted.com",
    "mimecast.com",
    "barracudanetworks.com",
    "mail.protection.outlook.com",
    "iphmx.com",
    "ess.barracuda",
)

FORBIDDEN_WORDS = ("probe", "recon", "audit", "scan", "exploit", "attack")

DnsLookupFn = Callable[[str, str], List[str]]


def cloudflare_doh_lookup(name: str, record_type: str = "MX", timeout: int = 10) -> List[str]:
    """Query public Cloudflare DNS-over-HTTPS for MX or TXT records."""
    qs = urllib.parse.urlencode({"name": name, "type": record_type})
    url = f"{DOH_ENDPOINT}?{qs}"
    req = urllib.request.Request(
        url,
        headers={"User-Agent": DEFAULT_USER_AGENT, "Accept": "application/dns-json"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    answers = data.get("Answer") or []
    return [str(ans.get("data", "")).strip() for ans in answers if ans.get("data")]


def _extract_domain(address_or_domain: str) -> str:
    value = address_or_domain.strip().lower()
    if "@" in value:
        return value.split("@", 1)[1].strip()
    return value


def evaluate_recipient_hygiene(
    recipient: str,
    last_smtp_code: Optional[str] = None,
    web_form_url: Optional[str] = None,
    dns_lookup: DnsLookupFn = cloudflare_doh_lookup,
) -> Dict[str, Any]:
    """Pre-send DNS/MX hygiene gate using Cloudflare DoH."""
    domain = _extract_domain(recipient)
    if not domain or "." not in domain:
        return {
            "recipient": recipient,
            "domain": domain,
            "allowed": False,
            "action": "block_invalid_domain",
            "reason": "Invalid recipient domain",
            "mx_records": [],
            "strict_gateway": False,
        }

    if last_smtp_code and str(last_smtp_code).startswith("4.4.1"):
        return {
            "recipient": recipient,
            "domain": domain,
            "allowed": False,
            "action": "fallback_web_form",
            "reason": "Prior 4.4.1 transient delay; pivot to free no-CAPTCHA web form",
            "recommended_form_url": web_form_url,
            "mx_records": [],
            "strict_gateway": True,
        }
    if last_smtp_code and str(last_smtp_code).startswith("550"):
        return {
            "recipient": recipient,
            "domain": domain,
            "allowed": False,
            "action": "block_hard_bounce",
            "reason": "Prior 550 bounce; do not retry email",
            "recommended_form_url": web_form_url,
            "mx_records": [],
            "strict_gateway": False,
        }

    mx_records = dns_lookup(domain, "MX")
    usable_mx = [r for r in mx_records if r and not r.endswith(" .") and r != "0 ."]
    if not usable_mx:
        return {
            "recipient": recipient,
            "domain": domain,
            "allowed": False,
            "action": "block_missing_mx",
            "reason": "550-prone missing or null MX record",
            "recommended_form_url": web_form_url,
            "mx_records": mx_records,
            "strict_gateway": False,
        }

    mx_joined = " ".join(usable_mx).lower()
    strict_gateway = any(marker in mx_joined for marker in STRICT_GATEWAY_MARKERS)

    return {
        "recipient": recipient,
        "domain": domain,
        "allowed": True,
        "action": "allow_published_only_caution" if strict_gateway else "allow_dry_run",
        "reason": (
            "Strict gateway detected; use only explicitly published addresses and avoid guessing"
            if strict_gateway
            else "Valid MX records present"
        ),
        "recommended_form_url": web_form_url if strict_gateway else None,
        "mx_records": usable_mx,
        "strict_gateway": strict_gateway,
    }


def check_sender_alignment(dns_lookup: DnsLookupFn = cloudflare_doh_lookup) -> Dict[str, Any]:
    """Verify Resend DKIM identity and strict DMARC policy for authichain.com."""
    dmarc_txt = dns_lookup(DMARC_RECORD_HOST, "TXT")
    dkim_txt = dns_lookup(RESEND_DKIM_SELECTOR, "TXT")

    dmarc_joined = " ".join(dmarc_txt).lower()
    dkim_joined = " ".join(dkim_txt)

    p_reject = "p=reject" in dmarc_joined
    adkim_strict = "adkim=s" in dmarc_joined
    aspf_strict = "aspf=s" in dmarc_joined
    resend_dkim_verified = "p=" in dkim_joined and len(dkim_joined) > 40

    return {
        "dmarc_host": DMARC_RECORD_HOST,
        "dkim_selector": RESEND_DKIM_SELECTOR,
        "dmarc_p_reject": p_reject,
        "adkim_strict": adkim_strict,
        "aspf_strict": aspf_strict,
        "resend_dkim_verified": resend_dkim_verified,
        "inbound_routing": "Cloudflare Email Routing MX",
        "gmail_smtp_allowed_for_authichain_from": False,
        "ready_for_resend_aligned_dry_run": bool(resend_dkim_verified and p_reject),
    }


def _assert_no_trigger_words(text: str) -> None:
    lowered = text.lower()
    found = [w for w in FORBIDDEN_WORDS if re.search(rf"\b{re.escape(w)}\b", lowered)]
    if found:
        raise ValueError(f"Forbidden trigger words found in draft: {', '.join(found)}")


def format_urgent_yes_payload(
    to_email: str,
    company: str,
    subject_gap: str,
    public_gap_line: str,
    synthetic_example_line: str,
    dry_run: bool = True,
    sender: str = SENDER_IDENTITY,
) -> Dict[str, Any]:
    """Format a 5-line 'Urgent Yes' Resend payload (strictly dry-run only)."""
    if not dry_run:
        raise PermissionError("Live email sending is disabled in this adapter; dry_run must be True")

    subject = f"{subject_gap} — built a working signed receipt for {company}'s format"
    lines = [
        public_gap_line.strip(),
        (
            f"{synthetic_example_line.strip()} Live endpoints: "
            "https://authichain.com/.well-known/agent-card.json, "
            "https://authichain.com/.well-known/agent-hello, "
            "https://authichain.com/api/x402?dry_run=true"
        ),
        (
            "$250 fixed-scope check, credited in full toward a $1,500 pilot — "
            "zero lock-in, zero engineering lift."
        ),
        "Reply 'yes' and I'll send the 1-page spec to your engineering lead, no call required.",
        FOUNDER_SIGNOFF,
    ]
    body_text = "\n\n".join(lines)
    _assert_no_trigger_words(f"{subject}\n{body_text}")

    return {
        "mode": "dry_run_only",
        "sent": False,
        "provider": "resend",
        "dkim_selector": RESEND_DKIM_SELECTOR,
        "api_key_env": "RESEND_API_KEY",
        "from": sender,
        "to": [to_email],
        "subject": subject,
        "text": body_text,
        "line_count": len(lines),
        "spend_usd": 0,
    }


if __name__ == "__main__":
    print(
        json.dumps(
            {
                "sender_alignment": check_sender_alignment(),
                "sample_hygiene": evaluate_recipient_hygiene("contact@authichain.com"),
            },
            indent=2,
        )
    )
