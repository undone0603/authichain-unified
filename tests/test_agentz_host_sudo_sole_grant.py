"""The restricted AgentZ wrapper must be the runner's only passwordless sudo grant."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path

SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "scripts"
    / "ops"
    / "host"
    / "sudo_sole_grant_check.py"
)
_spec = importlib.util.spec_from_file_location("sudo_sole_grant_check", SCRIPT)
mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mod)

W = "/usr/local/sbin/agentz-host-probe"
HEAD = """Matching Defaults entries for zac on host:
    env_reset, mail_badpass, secure_path=/usr/local/sbin\\:/usr/local/bin\\:/usr/sbin\\:/usr/bin, use_pty

Runas and Command-specific defaults for zac:
    Defaults!/usr/local/sbin/agentz-host-probe env_reset, !requiretty

User zac may run the following commands on host:
"""
GRANT = f"    (root) NOPASSWD: {W} --self-check, {W} --baseline, {W} --compare *\n"


class SoleGrantTests(unittest.TestCase):
    def test_exact_wrapper_grant_passes(self):
        self.assertEqual(mod.audit(HEAD + GRANT, W), [])

    def test_password_required_grants_are_not_passwordless(self):
        self.assertEqual(mod.audit(HEAD + GRANT + "    (ALL : ALL) ALL\n", W), [])

    def test_extra_command_on_same_line_as_wrapper_is_reported(self):
        for extra in ("/bin/true", "/bin/bash", "ALL"):
            with self.subTest(extra=extra):
                listing = HEAD + f"    (root) NOPASSWD: {W} --self-check, {extra}\n"
                self.assertEqual(mod.audit(listing, W), [f"(root) NOPASSWD: {extra}"])

    def test_tag_switch_within_line_is_honoured(self):
        listing = (
            HEAD
            + f"    (root) NOPASSWD: {W} --self-check, PASSWD: /bin/bash, NOPASSWD: /bin/sh\n"
        )
        self.assertEqual(mod.audit(listing, W), ["(root) NOPASSWD: /bin/sh"])

    def test_separate_line_and_wrapper_lookalikes_are_reported(self):
        listing = (
            HEAD
            + GRANT
            + f"    (root) NOPASSWD: {W}\n    (root) NOPASSWD: {W} --compare /etc/shadow\n"
        )
        self.assertEqual(len(mod.audit(listing, W)), 2)

    def test_wrapper_as_other_runas_is_reported(self):
        listing = HEAD + f"    (ALL) NOPASSWD: {W} --self-check\n"
        self.assertEqual(len(mod.audit(listing, W)), 1)

    def test_wrapped_continuation_lines_are_joined(self):
        listing = HEAD + f"    (root) NOPASSWD: {W} --self-check,\n        /bin/bash\n"
        self.assertEqual(mod.audit(listing, W), ["(root) NOPASSWD: /bin/bash"])

    def test_defaults_disabling_authentication_is_reported(self):
        listing = HEAD.replace("use_pty", "use_pty, !authenticate") + GRANT
        self.assertEqual(len(mod.audit(listing, W)), 1)

    def test_long_format_or_unknown_output_fails_closed(self):
        self.assertTrue(
            mod.audit(
                "User zac may run the following commands on host:\n\nSudoers entry:\n",
                W,
            )
        )
        self.assertTrue(mod.audit("garbage\n", W))

    def test_cli_exit_status(self):
        ok = subprocess.run(
            [sys.executable, str(SCRIPT), W],
            input=HEAD + GRANT,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        bad = subprocess.run(
            [sys.executable, str(SCRIPT), W],
            input=HEAD + f"    (root) NOPASSWD: {W} --baseline, /bin/sh\n",
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(bad.returncode, 1)
        self.assertIn("/bin/sh", bad.stdout)


if __name__ == "__main__":
    unittest.main()
