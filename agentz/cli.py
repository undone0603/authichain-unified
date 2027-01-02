"""
AgentZ CLI

Usage:
    python -m agentz.cli list [--revenue-only]
    python -m agentz.cli creds [--missing-only] [--critical]
    python -m agentz.cli run <workflow_id> [--mode dry-run|confirm|auto]
    python -m agentz.cli run --all [--revenue-only] --mode dry-run
    python -m agentz.cli health
    python -m agentz.cli list-agents
    python -m agentz.cli openclaw status
    python -m agentz.cli openclaw notify "message" [--dry-run|--send]
    python -m agentz.cli openclaw command agents
    python -m agentz.cli remote discover <a2a|mcp> <descriptor_url>
    python -m agentz.cli remote invoke <a2a|mcp> <descriptor_url> <operation> --payload '<json>'
    python -m agentz.cli remote post <https_url> --body-file request.bin --evidence-dir evidence/run-001 --send --confirmation POST_ONE_HTTPS_REQUEST

`run` dispatches through the registry runner (credential preflight,
risk firewall, audit log). Default mode is confirm — never auto.
`--mode auto` is refused for one workflow and for `--all`.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path
from typing import Any

from agentz.core.modes import Mode, parse_mode
from agentz.core.runner import (
    PRIORITY_RANK,
    DEFAULT_AUDIT_LOG,
    Workflow,
    execute,
    load_registry,
    resolve_order,
    write_audit_log,
)


def cmd_health(args: argparse.Namespace) -> int:
    from agentz.lm_studio import LMStudioClient

    client = LMStudioClient(base_url=args.lm_url)
    alive = client.health_check()
    if alive:
        models = client.list_models()
        print(f"LM Studio is UP at {args.lm_url}")
        print(f"Loaded models: {', '.join(models) if models else 'none'}")
        return 0
    print(f"LM Studio is NOT reachable at {args.lm_url}", file=sys.stderr)
    return 1


def cmd_list_agents(_args: argparse.Namespace) -> int:
    from agentz.agents.pipeline import ALL_AGENTS

    print(f"Registered agents ({len(ALL_AGENTS)}):")
    for cls in ALL_AGENTS:
        print(f"  • {cls.name:40s}  {cls.system_prompt[:60]}")
    return 0


def _selected_workflows(args: argparse.Namespace) -> list[Workflow]:
    registry = load_registry()
    if getattr(args, "all", False):
        ids = [
            wf.id
            for wf in registry.values()
            if not getattr(args, "revenue_only", False) or wf.blocks_revenue
        ]
        if not ids:
            raise KeyError("no workflows match --all/--revenue-only")
        return resolve_order(registry, ids)
    name = getattr(args, "workflow_id", None)
    if not name:
        raise KeyError("pass a workflow id or --all")
    if name in registry:
        return resolve_order(registry, [name])
    # Back-compat: old CLI used handler module paths (e.g. launch.governor)
    for wf in registry.values():
        handler = wf.handler
        aliases = {
            handler,
            handler.removeprefix("handlers."),
            handler.replace("handlers.", "").replace("/", "."),
        }
        if name in aliases:
            return resolve_order(registry, [wf.id])
    known = ", ".join(sorted(registry)[:12])
    raise KeyError(
        f"Unknown workflow {name!r}. Try `python -m agentz.cli list`. "
        f"Examples: {known}, …"
    )


def cmd_list(args: argparse.Namespace) -> int:
    registry = load_registry()
    wfs = list(registry.values())
    if args.revenue_only:
        wfs = [w for w in wfs if w.blocks_revenue]
    wfs.sort(key=lambda w: (PRIORITY_RANK.get(w.priority, 99), w.id))
    if args.json:
        payload = [
            {
                "id": w.id,
                "title": w.title,
                "priority": w.priority,
                "blocks_revenue": w.blocks_revenue,
                "handler": w.handler,
                "requires": w.requires,
                "confirm_before_run": w.confirm_before_run,
            }
            for w in wfs
        ]
        print(json.dumps(payload, indent=2))
        return 0
    print(f"{len(wfs)} workflows (default run mode: confirm)")
    for w in wfs:
        flag = "revenue" if w.blocks_revenue else "       "
        print(f"  {w.id:42s} {w.priority:8s} {flag}  {w.title}")
    return 0


def cmd_creds(args: argparse.Namespace) -> int:
    from agentz.core.credentials import DPP_LOOP_CREDS, inventory

    keys = list(DPP_LOOP_CREDS) if args.critical else None
    data = inventory(missing_only=args.missing_only, keys=keys)
    print(json.dumps(data, indent=2))
    if args.critical and data["missing_count"]:
        return 1
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    mode = parse_mode(args.mode)
    if mode == Mode.AUTO:
        print(
            "Refusing `--mode auto`. AgentZ auto stays frozen. "
            "Re-run with --mode confirm or --mode dry-run.",
            file=sys.stderr,
        )
        return 2
    try:
        workflows = _selected_workflows(args)
    except KeyError as e:
        print(str(e), file=sys.stderr)
        return 2

    verbose = not args.quiet
    results = []
    for wf in workflows:
        res = execute(wf, mode, verbose=verbose)
        results.append(res)
        if verbose or res.status in {"failed", "blocked"}:
            extra = res.notes or res.error or ""
            print(f"   → {res.status}{': ' + extra if extra else ''}")

    write_audit_log(results, DEFAULT_AUDIT_LOG)

    if args.json_out:
        payload: list[dict[str, Any]] = [
            asdict(r) if hasattr(r, "__dataclass_fields__") else r.__dict__ for r in results
        ]
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)

    # A blocked launch attempt must never look successful to the daemon,
    # a scheduler, or an external orchestrator just because nothing ran.
    if any(r.status in {"failed", "blocked"} for r in results):
        return 1
    return 0


def cmd_openclaw(args: argparse.Namespace) -> int:
    """AgentZ → OpenClaw bridge (claw.authichain.com)."""
    action = args.openclaw_action
    if action == "notify" and getattr(args, "send", False) and not getattr(args, "dry_run", False):
        print("[firewall] BLOCKED: live OpenClaw delivery requires the isolated capability broker.", file=sys.stderr)
        return 2
    if action == "command" and not getattr(args, "dry_run", False):
        print("[firewall] BLOCKED: live OpenClaw commands require the isolated capability broker.", file=sys.stderr)
        return 2

    from agentz.integrations.openclaw import OpenClawClient, status_summary

    client = OpenClawClient()

    if action == "status":
        summary = status_summary(client)
        print(json.dumps(summary, indent=2))
        if not summary.get("health_ok"):
            return 1
        if summary.get("openclaw_gateway") == "not_set" or summary.get("agentz_api") == "not_set":
            print(
                "Note: Worker reports gateway/AgentZ URL secrets as not_set. "
                "Owner must wrangler secret put OPENCLAW_GATEWAY_URL and "
                "AGENTZ_API_URL=https://agentz.authichain.com "
                "(publicly reachable — not localhost).",
                file=sys.stderr,
            )
        return 0

    if action == "notify":
        text = args.message
        if not text:
            print("openclaw notify requires a message", file=sys.stderr)
            return 2
        dry_run = not getattr(args, "send", False)
        if getattr(args, "dry_run", False):
            dry_run = True
        result = client.notify(
            text,
            channel=getattr(args, "channel", None),
            to=getattr(args, "to", None),
            dry_run=dry_run,
        )
        print(
            json.dumps(
                {
                    "ok": result.ok,
                    "dry_run": result.dry_run,
                    "status_code": result.status_code,
                    "data": result.data,
                    "error": result.error,
                },
                indent=2,
            )
        )
        return 0 if result.ok else 1

    if action == "command":
        cmd = args.bridge_command
        if not cmd:
            print("openclaw command requires a bridge command (e.g. agents)", file=sys.stderr)
            return 2
        result = client.command(
            cmd,
            args=getattr(args, "bridge_args", "") or "",
            dry_run=getattr(args, "dry_run", False),
        )
        print(
            json.dumps(
                {
                    "ok": result.ok,
                    "dry_run": result.dry_run,
                    "status_code": result.status_code,
                    "data": result.data,
                    "error": result.error,
                },
                indent=2,
            )
        )
        return 0 if result.ok else 1

    print(f"unknown openclaw action: {action}", file=sys.stderr)
    return 2


def cmd_remote(args: argparse.Namespace) -> int:
    """Use the guarded protocol façade or one-shot external HTTPS POST."""
    if args.remote_action == "post":
        from agentz.integrations.external_https_post import (
            ExternalHTTPSPostError,
            post_https,
        )

        try:
            body = Path(args.body_file).read_bytes()
            headers = (
                json.loads(Path(args.headers_file).read_text(encoding="utf-8"))
                if args.headers_file else None
            )
        except (OSError, json.JSONDecodeError) as exc:
            print(json.dumps({
                "ok": False,
                "error": "input_file_error",
                "message": str(exc),
            }, indent=2))
            return 2
        try:
            result = post_https(
                args.url,
                body,
                headers=headers,
                confirm_external_post=args.send,
                confirmation=args.confirmation or "",
                evidence_dir=Path(args.evidence_dir),
            )
        except ExternalHTTPSPostError as exc:
            print(json.dumps({"ok": False, "error": exc.code, "message": str(exc)}, indent=2))
            return 1
        print(json.dumps(result, indent=2))
        return 0 if result.get("ok") else 1

    from agentz.integrations.remote_protocol_client import (
        RemoteProtocolClient,
        RemoteProtocolClientError,
    )

    client = RemoteProtocolClient()
    try:
        if args.remote_action == "discover":
            result = client.discover(args.protocol, args.descriptor_url)
        elif args.remote_action == "invoke":
            try:
                payload = json.loads(args.payload)
            except json.JSONDecodeError as exc:
                print(json.dumps({
                    "ok": False,
                    "error": "invalid_payload_json",
                    "message": str(exc),
                }, indent=2))
                return 2
            if not isinstance(payload, dict):
                print(json.dumps({
                    "ok": False,
                    "error": "invalid_payload_json",
                    "message": "payload must be a JSON object",
                }, indent=2))
                return 2
            result = client.invoke(
                args.protocol,
                args.descriptor_url,
                args.operation,
                payload,
                confirm=args.invoke,
                confirmation=args.confirmation or "",
            )
        else:
            return 2
    except RemoteProtocolClientError as exc:
        print(json.dumps({"ok": False, "error": exc.code, "message": str(exc)}, indent=2))
        return 1

    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1

def cmd_mcp(args: argparse.Namespace) -> int:
    """Discover an external MCP server or call one exact allowlisted tool."""
    from agentz.integrations.mcp_client import (
        MCPClientError,
        call_mcp_tool,
        discover_mcp_server,
    )

    try:
        if args.mcp_action == "discover":
            result = discover_mcp_server(args.server_card_url)
        elif args.mcp_action == "call":
            try:
                arguments = json.loads(args.arguments)
            except json.JSONDecodeError as exc:
                print(json.dumps({"ok": False, "error": "invalid_arguments_json", "message": str(exc)}, indent=2))
                return 2
            if not isinstance(arguments, dict):
                print(json.dumps({"ok": False, "error": "invalid_arguments_json", "message": "arguments must be a JSON object"}, indent=2))
                return 2
            result = call_mcp_tool(
                args.server_card_url,
                args.tool,
                arguments,
                confirm_external_tool_call=args.call,
                confirmation=args.confirmation or "",
            )
        else:
            return 2
    except MCPClientError as exc:
        print(json.dumps({"ok": False, "error": exc.code, "message": str(exc)}, indent=2))
        return 1
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1


def cmd_a2a(args: argparse.Namespace) -> int:
    """Guarded A2A Agent Card discovery or one explicitly confirmed message."""
    from agentz.integrations.a2a_client import cli_probe, cli_send

    if args.a2a_action == "probe":
        return cli_probe(args)
    if args.a2a_action == "send":
        return cli_send(args)
    return 2


def cmd_ard_search(args: argparse.Namespace) -> int:
    """Search preconfigured public ARD finders; never invoke returned agents/tools."""
    from agentz.integrations.ard_discovery import cli_search

    return cli_search(args)


def cmd_tinyfish(args: argparse.Namespace) -> int:
    """Run one read-only TinyFish MCP operation through AgentZ."""
    from agentz.integrations.tinyfish_mcp import cli_action

    return cli_action(args.tinyfish_action, args.values, dry_run=args.dry_run)


def cmd_capabilities(args: argparse.Namespace) -> int:
    """List, discover or invoke an approved hosted/local capability without bypassing its gates."""
    from agentz.integrations.authichain_mcp import cli_capabilities

    if args.capabilities_action == "prove-settlement":
        from agentz.integrations.settlement_proof import cli_prove

        return cli_prove(args.tx_hash)
    if args.capabilities_action == "assess-action":
        from agentz.core.agent_evidence import cli_assess

        return cli_assess(args.action_file)
    if args.capabilities_action == "revenue":
        from agentz.integrations.x402_revenue import cli_revenue

        return cli_revenue(args.days)
    if args.capabilities_action == "buyer-response":
        from agentz.integrations.buyer_response import cli_prepare

        return cli_prepare(args.input_file, args.as_of)
    return cli_capabilities(
        args.capabilities_action,
        capability_id=getattr(args, "capability_id", None),
        args_json=getattr(args, "args", None),
        status=getattr(args, "status", None),
    )


def build_parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(
        prog="agentz",
        description="AuthiChain AgentZ — autonomous execution for a human-owned, independently verifiable software economy",
    )
    root.add_argument(
        "--lm-url",
        default="http://localhost:1234/v1",
        metavar="URL",
        help="LM Studio OpenAI-compatible base URL",
    )

    sub = root.add_subparsers(dest="command", required=True)

    sub.add_parser("health", help="Check LM Studio connectivity")
    sub.add_parser("list-agents", help="List all registered LM Studio agents")

    list_p = sub.add_parser("list", help="List registry workflows")
    list_p.add_argument(
        "--revenue-only",
        action="store_true",
        help="Only workflows with blocks_revenue: true",
    )
    list_p.add_argument(
        "--json",
        action="store_true",
        help="Machine-readable list",
    )

    creds_p = sub.add_parser(
        "creds",
        help="Credential inventory (names, status, length — never values)",
    )
    creds_p.add_argument(
        "--missing-only",
        action="store_true",
        help="Only keys that are unset or placeholders",
    )
    creds_p.add_argument(
        "--critical",
        action="store_true",
        help="Only the DPP revenue-loop keys (exit 1 if any missing)",
    )

    run_p = sub.add_parser("run", help="Run a registry workflow by id")
    run_p.add_argument(
        "workflow_id",
        nargs="?",
        default=None,
        help="Registry workflow id (see `agentz list`)",
    )
    run_p.add_argument(
        "--all",
        action="store_true",
        help="Run every matching workflow (--mode auto stays refused)",
    )
    run_p.add_argument(
        "--revenue-only",
        action="store_true",
        help="With --all, only blocks_revenue workflows",
    )
    run_p.add_argument(
        "--mode",
        choices=["auto", "confirm", "dry-run"],
        default="confirm",
        help="Execution mode (default: confirm)",
    )
    run_p.add_argument(
        "--serial",
        action="store_true",
        help="Kept for compatibility; execution is already serial",
    )
    run_p.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress per-step progress output",
    )
    run_p.add_argument(
        "--json-out",
        metavar="FILE",
        default=None,
        help="Write run results to a JSON file",
    )

    remote = sub.add_parser(
        "remote",
        help="Unified guarded client for A2A SendMessage and MCP Streamable HTTP tools/call",
    )
    remote_sub = remote.add_subparsers(dest="remote_action", required=True)
    remote_discover = remote_sub.add_parser(
        "discover",
        help="Discover an A2A Agent Card or MCP Server Card without invoking a remote operation",
    )
    remote_discover.add_argument("protocol", choices=["a2a", "mcp"])
    remote_discover.add_argument(
        "descriptor_url",
        help="A2A: HTTPS origin. MCP: canonical HTTPS Server Card resource URL.",
    )
    remote_post = remote_sub.add_parser(
        "post",
        help="Send one exact byte body to a caller-selected HTTPS URL on an explicitly allowlisted host",
    )
    remote_post.add_argument("url", help="Full HTTPS URL, including the remote path/query")
    remote_post.add_argument("--body-file", required=True, help="File containing exact outbound body bytes")
    remote_post.add_argument("--headers-file", help="Optional JSON file containing application headers")
    remote_post.add_argument("--evidence-dir", required=True, help="New evidence directory; existing paths are refused")
    remote_post.add_argument("--send", action="store_true", help="Authorize exactly one external POST")
    remote_post.add_argument(
        "--confirmation",
        default=None,
        help="Must equal POST_ONE_HTTPS_REQUEST",
    )
    remote_invoke = remote_sub.add_parser(
        "invoke",
        help="Invoke one allowlisted A2A skill message or MCP tool call",
    )
    remote_invoke.add_argument("protocol", choices=["a2a", "mcp"])
    remote_invoke.add_argument(
        "descriptor_url",
        help="A2A: HTTPS origin. MCP: canonical HTTPS Server Card resource URL.",
    )
    remote_invoke.add_argument("operation", help="A2A skill ID or exact MCP tool name")
    remote_invoke.add_argument(
        "--payload",
        required=True,
        help='A2A JSON object {"message":"..."} or MCP tool argument JSON object',
    )
    remote_invoke.add_argument(
        "--invoke",
        action="store_true",
        help="Confirm this one outbound invocation where the protocol requires confirmation",
    )
    remote_invoke.add_argument(
        "--confirmation",
        default=None,
        help="A2A: SEND_ONE_A2A_MESSAGE; MCP non-read-only tool: CALL_ONE_MCP_TOOL",
    )

    mcp = sub.add_parser(
        "mcp",
        help="Discover external MCP servers and invoke exact allowlisted tools",
    )
    mcp_sub = mcp.add_subparsers(dest="mcp_action", required=True)
    mcp_discover = mcp_sub.add_parser(
        "discover", help="Fetch an MCP Server Card, initialize, and list tools (no tools/call)",
    )
    mcp_discover.add_argument("server_card_url", help="Canonical HTTPS URL from a verified catalog entry")
    mcp_call = mcp_sub.add_parser(
        "call", help="Call one currently advertised and exact allowlisted MCP tool",
    )
    mcp_call.add_argument("server_card_url", help="Canonical HTTPS URL from a verified catalog entry")
    mcp_call.add_argument("--tool", required=True, help="Exact tool name from the fresh tools/list response")
    mcp_call.add_argument("--arguments", required=True, help="JSON object conforming to the live inputSchema")
    mcp_call.add_argument(
        "--call", action="store_true",
        help="Confirm this one call when the live tool is not demonstrably read-only",
    )
    mcp_call.add_argument(
        "--confirmation", default=None,
        help="Must equal CALL_ONE_MCP_TOOL for a non-read-only call",
    )

    a2a = sub.add_parser(
        "a2a",
        help="Discover and communicate with a verified A2A agent (send requires one-message confirmation)",
    )
    a2a_sub = a2a.add_subparsers(dest="a2a_action", required=True)
    a2a_probe = a2a_sub.add_parser(
        "probe", help="Fetch and validate a public Agent Card; does not execute a skill",
    )
    a2a_probe.add_argument("agent_base_url", help="Canonical HTTPS origin only")
    a2a_send = a2a_sub.add_parser(
        "send", help="Send exactly one message to an advertised and allowlisted A2A skill",
    )
    a2a_send.add_argument("agent_base_url", help="Canonical HTTPS origin only")
    a2a_send.add_argument("--skill-id", required=True, help="Exact skill ID advertised by the current Agent Card")
    a2a_send.add_argument("--message", required=True, help="Exact message text (max 4000 characters)")
    a2a_send.add_argument(
        "--send", action="store_true",
        help="Confirm this one external message; host and host:skill allowlists are also required",
    )
    a2a_send.add_argument(
        "--confirmation", default=None,
        help="Must equal SEND_ONE_A2A_MESSAGE for this one send",
    )

    ard = sub.add_parser(
        "ard",
        help="Search public ARD finders (read-only discovery; no endpoint invocation)",
    )
    ard_sub = ard.add_subparsers(dest="ard_action", required=True)
    ard_search = ard_sub.add_parser("search", help="Search allowlisted external ARD finders")
    ard_search.add_argument("query", help="Natural-language capability query")
    ard_search.add_argument(
        "--providers", nargs="+", choices=["huggingface"],
        default=None, help="Finder set (default: all configured public finders)",
    )
    ard_search.add_argument(
        "--page-size", type=int, default=5, help="Results requested per finder (1–10)",
    )
    ard_search.add_argument(
        "--json-out", default=None, metavar="FILE", help="Write the complete evidence report to a JSON file",
    )

    tf = sub.add_parser(
        "tinyfish",
        help="Read-only TinyFish MCP research (search/fetch only; no browser actions)",
    )
    tf_sub = tf.add_subparsers(dest="tinyfish_action", required=True)
    tf_search = tf_sub.add_parser("search", help="Search the public web via MCP")
    tf_search.add_argument("values", nargs=1, metavar="QUERY")
    tf_fetch = tf_sub.add_parser("fetch_content", help="Fetch 1-10 public HTTP(S) URLs")
    tf_fetch.add_argument("values", nargs="+", metavar="URL")
    for tf_action in (tf_search, tf_fetch):
        tf_action.add_argument(
            "--dry-run", action="store_true",
            help="Validate and print the request; do not connect to TinyFish",
        )

    cap = sub.add_parser(
        "capabilities",
        help="AgentZ capability registry and read-only hosted AuthiChain MCP calls",
    )
    cap_sub = cap.add_subparsers(dest="capabilities_action", required=True)
    cap_list = cap_sub.add_parser("list", help="List registry entries (no network)")
    cap_list.add_argument(
        "--status",
        choices=["AVAILABLE", "INTEGRATION_READY", "PARTIAL", "BLOCKED", "PROPOSED"],
    )
    cap_sub.add_parser("discover", help="List live hosted MCP tools and registry drift")
    cap_sub.add_parser("agent-card", help="Fetch and check the public A2A agent card (read-only)")
    cap_rev = cap_sub.add_parser(
        "revenue", help="Count settled x402 USDC payments to payTo on Base (read-only)")
    cap_rev.add_argument("--days", type=float, default=7.0)
    cap_prove = cap_sub.add_parser(
        "prove-settlement",
        help="On-chain proof (receipt, keccak-checked logs) that an x402 payment settled")
    cap_prove.add_argument("tx_hash")
    cap_assess = cap_sub.add_parser(
        "assess-action",
        help="Agent Execution Evidence Gap Assessment for one redacted agent action (read-only)")
    cap_assess.add_argument("action_file", help="JSON file: action_id, claimed{}, evidence{}")
    cap_buyer = cap_sub.add_parser(
        "buyer-response",
        help="Classify supplied buyer evidence and draft a response (offline; never sends)",
    )
    cap_buyer.add_argument("input_file", help="JSON file with prospect, contact_route, evidence and delivery_readiness")
    cap_buyer.add_argument("--as-of", default=None, help="UTC date YYYY-MM-DD for deterministic freshness assessment")
    cap_call = cap_sub.add_parser("call", help="Call one AVAILABLE read-only capability")
    cap_call.add_argument("capability_id")
    cap_call.add_argument("--args", default=None, help="JSON object of tool arguments")

    oc = sub.add_parser(
        "openclaw",
        help="Talk to the OpenClaw bridge (claw.authichain.com)",
    )
    oc_sub = oc.add_subparsers(dest="openclaw_action", required=True)
    oc_sub.add_parser("status", help="GET bridge /health (+ gateway status if available)")

    oc_notify = oc_sub.add_parser(
        "notify",
        help="POST /notify via bridge (dry-run by default; pass --send to deliver)",
    )
    oc_notify.add_argument("message", help="Notification text")
    oc_notify.add_argument("--channel", default=None, help="Optional channel (telegram, slack, …)")
    oc_notify.add_argument("--to", default=None, help="Optional recipient id")
    oc_notify.add_argument(
        "--dry-run",
        action="store_true",
        help="Force dry-run (default unless --send)",
    )
    oc_notify.add_argument(
        "--send",
        action="store_true",
        help="Actually deliver via Worker → OpenClaw gateway (not dry-run)",
    )

    oc_cmd = oc_sub.add_parser(
        "command",
        help="POST /command on the bridge (agents, workflows, architect, …)",
    )
    oc_cmd.add_argument("bridge_command", help="Command verb (agents, workflows, architect, run …)")
    oc_cmd.add_argument("bridge_args", nargs="?", default="", help="Optional args string")
    oc_cmd.add_argument(
        "--dry-run",
        action="store_true",
        help="Print the request without sending",
    )

    return root


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "health":
        return cmd_health(args)
    if args.command == "list-agents":
        return cmd_list_agents(args)
    if args.command == "list":
        return cmd_list(args)
    if args.command == "creds":
        return cmd_creds(args)
    if args.command == "run":
        if not args.all and not args.workflow_id:
            parser.error("run requires a workflow id or --all")
        return cmd_run(args)
    if args.command == "remote":
        return cmd_remote(args)
    if args.command == "mcp":
        return cmd_mcp(args)
    if args.command == "a2a":
        return cmd_a2a(args)
    if args.command == "ard":
        if args.ard_action == "search":
            return cmd_ard_search(args)
    if args.command == "tinyfish":
        return cmd_tinyfish(args)
    if args.command == "openclaw":
        return cmd_openclaw(args)
    if args.command == "capabilities":
        return cmd_capabilities(args)

    parser.print_help()
    return 1


if __name__ == "__main__":
    sys.exit(main())
