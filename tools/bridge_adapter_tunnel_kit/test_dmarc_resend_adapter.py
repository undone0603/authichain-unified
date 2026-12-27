"""Unit tests for dmarc_resend_adapter.py (100% offline deterministic tests)."""

import unittest

import dmarc_resend_adapter as adapter


class TestDmarcResendAdapter(unittest.TestCase):
    def test_missing_mx_blocks_550_prone_target(self):
        result = adapter.evaluate_recipient_hygiene(
            "info@missing-mx.example",
            dns_lookup=lambda name, rtype: [],
        )
        self.assertFalse(result["allowed"])
        self.assertEqual(result["action"], "block_missing_mx")

    def test_null_mx_blocks_target(self):
        result = adapter.evaluate_recipient_hygiene(
            "info@null-mx.example",
            dns_lookup=lambda name, rtype: ["0 ."],
        )
        self.assertFalse(result["allowed"])
        self.assertEqual(result["action"], "block_missing_mx")

    def test_strict_gateway_flagged(self):
        result = adapter.evaluate_recipient_hygiene(
            "hello@enterprise.example",
            web_form_url="https://enterprise.example/contact",
            dns_lookup=lambda name, rtype: ["10 mx0a-001.pphosted.com."],
        )
        self.assertTrue(result["allowed"])
        self.assertTrue(result["strict_gateway"])
        self.assertEqual(result["action"], "allow_published_only_caution")
        self.assertEqual(result["recommended_form_url"], "https://enterprise.example/contact")

    def test_441_delay_recommends_web_form_fallback(self):
        result = adapter.evaluate_recipient_hygiene(
            "hello@delayed.example",
            last_smtp_code="4.4.1",
            web_form_url="https://delayed.example/form",
            dns_lookup=lambda name, rtype: ["10 mail.delayed.example."],
        )
        self.assertFalse(result["allowed"])
        self.assertEqual(result["action"], "fallback_web_form")
        self.assertEqual(result["recommended_form_url"], "https://delayed.example/form")

    def test_sender_alignment_verification(self):
        def fake_dns(name: str, rtype: str):
            if name == "_dmarc.authichain.com":
                return ['"v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s;"']
            if name == "resend._domainkey.authichain.com":
                return ['"p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC+75W8rwnhfXtYtkySAnFHF6XhkAJTFXge"']
            return []

        alignment = adapter.check_sender_alignment(dns_lookup=fake_dns)
        self.assertTrue(alignment["dmarc_p_reject"])
        self.assertTrue(alignment["adkim_strict"])
        self.assertTrue(alignment["aspf_strict"])
        self.assertTrue(alignment["resend_dkim_verified"])
        self.assertFalse(alignment["gmail_smtp_allowed_for_authichain_from"])
        self.assertTrue(alignment["ready_for_resend_aligned_dry_run"])

    def test_urgent_yes_payload_dry_run_only(self):
        payload = adapter.format_urgent_yes_payload(
            to_email="hello@acme.example",
            company="Acme Corp",
            subject_gap="Signed receipt format",
            public_gap_line="Noticed your public llms.txt references JSON receipts without an Ed25519 signature field.",
            synthetic_example_line="No data needed — here is a synthetic signed sample matching your schema.",
            dry_run=True,
        )
        self.assertEqual(payload["mode"], "dry_run_only")
        self.assertFalse(payload["sent"])
        self.assertEqual(payload["line_count"], 5)
        self.assertEqual(payload["spend_usd"], 0)
        self.assertIn("resend._domainkey.authichain.com", payload["dkim_selector"])
        self.assertIn("Zachary Kietzman", payload["text"])

        with self.assertRaises(PermissionError):
            adapter.format_urgent_yes_payload(
                to_email="hello@acme.example",
                company="Acme Corp",
                subject_gap="Gap",
                public_gap_line="Gap line",
                synthetic_example_line="Synthetic line",
                dry_run=False,
            )

    def test_trigger_words_blocked(self):
        with self.assertRaises(ValueError):
            adapter.format_urgent_yes_payload(
                to_email="hello@acme.example",
                company="Acme Corp",
                subject_gap="Quick audit",
                public_gap_line="We ran a quick check.",
                synthetic_example_line="Synthetic example.",
                dry_run=True,
            )


if __name__ == "__main__":
    unittest.main()
