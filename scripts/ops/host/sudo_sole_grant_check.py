#!/usr/bin/python3
"""Fail closed unless the restricted AgentZ wrapper is the only passwordless sudo grant.

Reads `sudo -n -l [-U user]` output on stdin and checks each listed command
individually, with the tags in effect for it, instead of filtering whole lines.
A line such as `(root) NOPASSWD: <wrapper> --self-check, /bin/sh` therefore
reports `/bin/sh` rather than being discarded because it mentions the wrapper.

Usage: sudo -n -l | sudo_sole_grant_check.py /usr/local/sbin/agentz-host-probe
Exit 0 when the only passwordless commands are the wrapper's exact grants;
exit 1 (printing each offending grant) otherwise, including unparseable output.
"""

from __future__ import annotations

import re
import sys

ALLOWED_SUFFIXES = ("--self-check", "--baseline", "--compare *")
ALLOWED_RUNAS = {"(root)", "(root : root)"}
TAGS = {
    "NOPASSWD",
    "PASSWD",
    "NOEXEC",
    "EXEC",
    "SETENV",
    "NOSETENV",
    "LOG_INPUT",
    "NOLOG_INPUT",
    "LOG_OUTPUT",
    "NOLOG_OUTPUT",
    "MAIL",
    "NOMAIL",
    "FOLLOW",
    "NOFOLLOW",
    "INTERCEPT",
    "NOINTERCEPT",
}
OPTION = re.compile(
    r"(ROLE|TYPE|CWD|CHROOT|TIMEOUT|NOTBEFORE|NOTAFTER|APPARMOR_PROFILE|PRIVS|LIMITPRIVS)=\S+\s+"
)
TAG = re.compile(r"([A-Z_]+):\s*")
HEADER = re.compile(r"User \S+ may run the following commands on .*:\Z")
DEFAULTS_HEADER = re.compile(
    r"(Matching Defaults entries for|Runas and Command-specific defaults for) .*:\Z"
)
NO_PRIVS = re.compile(r"User \S+ is not allowed to run sudo on .*\.\Z")


def audit(listing: str, wrapper: str) -> list[str]:
    allowed = {f"{wrapper} {suffix}" for suffix in ALLOWED_SUFFIXES}
    problems: list[str] = []
    if "Sudoers entry" in listing or "LDAP Role" in listing:
        return ["unsupported long-format sudo listing"]
    section = None
    entries: list[str] = []
    for raw in listing.splitlines():
        if not raw.strip():
            continue
        if not raw.startswith(" "):
            line = raw.strip()
            if HEADER.fullmatch(line):
                section = "privs"
            elif DEFAULTS_HEADER.fullmatch(line):
                section = "defaults"
            elif NO_PRIVS.fullmatch(line):
                section = "none"
            else:
                section = "unknown"
                problems.append(f"unrecognised sudo output: {line}")
            continue
        if section == "defaults":
            # A Defaults !authenticate (global, per-user or per-command) makes grants
            # passwordless without a NOPASSWD tag; refuse rather than reason about scope.
            if re.search(r"(^|[\s,])!authenticate\b", raw):
                problems.append(f"Defaults disables authentication: {raw.strip()}")
            continue
        if section != "privs":
            if section != "unknown":
                problems.append(f"unrecognised sudo output: {raw.strip()}")
            continue
        if (
            raw.startswith(" " * 8) and entries
        ):  # sudo wraps long entries with a deeper indent
            entries[-1] += " " + raw.strip()
        else:
            entries.append(raw.strip())
    for entry in entries:
        runas = ""
        rest = entry
        if rest.startswith("("):
            close = rest.find(")")
            if close < 0:
                problems.append(f"unparseable entry: {entry}")
                continue
            runas, rest = rest[: close + 1], rest[close + 1 :].strip()
        nopasswd = False  # tags carry forward across the comma-separated list
        for item in re.split(r"(?<!\\),\s*", rest):
            item = item.strip()
            while True:
                option = OPTION.match(item)
                if option:
                    item = item[option.end() :]
                    continue
                tag = TAG.match(item)
                if tag and tag.group(1) in TAGS:
                    if tag.group(1) in {"NOPASSWD", "PASSWD"}:
                        nopasswd = tag.group(1) == "NOPASSWD"
                    item = item[tag.end() :]
                    continue
                break
            if not item:
                problems.append(f"unparseable entry: {entry}")
            elif nopasswd and not (runas in ALLOWED_RUNAS and item in allowed):
                problems.append(f"{runas} NOPASSWD: {item}".strip())
    return problems


def main(argv: list[str]) -> int:
    if len(argv) != 2 or not argv[1].startswith("/"):
        print(
            "usage: sudo -n -l | sudo_sole_grant_check.py /abs/wrapper", file=sys.stderr
        )
        return 2
    problems = audit(sys.stdin.read(), argv[1])
    for problem in problems:
        print(problem)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
