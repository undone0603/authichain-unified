"""Protocol-neutral entry point for guarded remote agent interactions.

This façade deliberately reuses the existing protocol-specific clients:
- A2A 1.0: Agent Card discovery and one confirmed SendMessage to an advertised skill.
- MCP Streamable HTTP: Server Card discovery, initialize/tools/list, and one allowlisted tools/call.

It is not an arbitrary HTTP or JSON-RPC client. New protocols must be added as explicit
adapters with their own discovery, authorization, and evidence rules.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping, Protocol

from agentz.integrations import a2a_client, mcp_client

DEFAULT_TIMEOUT_SECONDS = 10.0
DEFAULT_AUDIT_PATH = a2a_client.DEFAULT_AUDIT_PATH
SUPPORTED_PROTOCOLS = ("a2a", "mcp")


class RemoteProtocolClientError(Exception):
    """Stable error surface for the protocol-neutral client."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class RemoteProtocolAdapter(Protocol):
    """Adapter contract used by RemoteProtocolClient."""

    def discover(
        self,
        descriptor_url: str,
        *,
        env: dict[str, str] | None,
        timeout_seconds: float,
        audit_path: Path,
    ) -> dict[str, Any]:
        ...

    def invoke(
        self,
        descriptor_url: str,
        operation: str,
        payload: dict[str, Any],
        *,
        confirm: bool,
        confirmation: str,
        env: dict[str, str] | None,
        timeout_seconds: float,
        audit_path: Path,
    ) -> dict[str, Any]:
        ...


class _A2AAdapter:
    """A2A adapter: descriptor_url is an HTTPS Agent base origin."""

    def discover(self, descriptor_url: str, *, env: dict[str, str] | None,
                 timeout_seconds: float, audit_path: Path) -> dict[str, Any]:
        return a2a_client.discover_agent(
            descriptor_url,
            env=env,
            timeout_seconds=timeout_seconds,
            audit_path=audit_path,
        )

    def invoke(self, descriptor_url: str, operation: str, payload: dict[str, Any], *,
               confirm: bool, confirmation: str, env: dict[str, str] | None,
               timeout_seconds: float, audit_path: Path) -> dict[str, Any]:
        # Keep the generic surface narrow: A2A invocation is one text message
        # to one exact skill. Richer Message parts/metadata require a future,
        # separately reviewed adapter contract.
        if set(payload) != {"message"} or not isinstance(payload.get("message"), str):
            raise RemoteProtocolClientError(
                "invalid_payload",
                'A2A SendMessage payload must be exactly {"message": "<text>"}',
            )
        return a2a_client.send_message(
            descriptor_url,
            operation,
            payload["message"],
            confirm_external_send=confirm,
            confirmation=confirmation,
            env=env,
            timeout_seconds=timeout_seconds,
            audit_path=audit_path,
        )


class _MCPAdapter:
    """MCP adapter: descriptor_url is a canonical MCP Server Card URL."""

    def discover(self, descriptor_url: str, *, env: dict[str, str] | None,
                 timeout_seconds: float, audit_path: Path) -> dict[str, Any]:
        return mcp_client.discover_mcp_server(
            descriptor_url,
            env=env,
            timeout_seconds=timeout_seconds,
            audit_path=audit_path,
        )

    def invoke(self, descriptor_url: str, operation: str, payload: dict[str, Any], *,
               confirm: bool, confirmation: str, env: dict[str, str] | None,
               timeout_seconds: float, audit_path: Path) -> dict[str, Any]:
        return mcp_client.call_mcp_tool(
            descriptor_url,
            operation,
            payload,
            confirm_external_tool_call=confirm,
            confirmation=confirmation,
            env=env,
            timeout_seconds=timeout_seconds,
            audit_path=audit_path,
        )


class RemoteProtocolClient:
    """Unified guarded client for the explicitly supported A2A and MCP profiles.

    A2A descriptor URLs are HTTPS origins (for example https://agents.example).
    MCP descriptor URLs are canonical HTTPS Server Card resource URLs, not the
    Streamable HTTP endpoint itself or a registry's server.json metadata URL.

    Discovery never invokes a remote skill/tool. Invocation still requires the
    protocol's exact host + operation allowlist; A2A additionally requires a
    fresh one-message confirmation. MCP permits an unconfirmed call only when
    the live tool declares readOnlyHint=true and destructiveHint=false.
    """

    def __init__(
        self,
        *,
        env: dict[str, str] | None = None,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        audit_path: Path = DEFAULT_AUDIT_PATH,
        adapters: Mapping[str, RemoteProtocolAdapter] | None = None,
    ) -> None:
        self.env = env
        self.timeout_seconds = min(max(float(timeout_seconds), 1.0), 20.0)
        self.audit_path = Path(audit_path)
        self._adapters: Mapping[str, RemoteProtocolAdapter] = adapters or {
            "a2a": _A2AAdapter(),
            "mcp": _MCPAdapter(),
        }

    def _adapter(self, protocol: str) -> tuple[str, RemoteProtocolAdapter]:
        normalized = protocol.strip().lower() if isinstance(protocol, str) else ""
        adapter = self._adapters.get(normalized)
        if adapter is None:
            raise RemoteProtocolClientError(
                "protocol_unsupported",
                f"Unsupported protocol {protocol!r}; supported protocols: {', '.join(self._adapters)}",
            )
        return normalized, adapter

    @staticmethod
    def _wrap_error(exc: Exception) -> RemoteProtocolClientError:
        return RemoteProtocolClientError(
            getattr(exc, "code", "protocol_error"),
            str(exc),
        )

    def discover(self, protocol: str, descriptor_url: str) -> dict[str, Any]:
        """Discover and validate one remote protocol endpoint without invoking it."""
        normalized, adapter = self._adapter(protocol)
        if not isinstance(descriptor_url, str) or not descriptor_url.strip():
            raise RemoteProtocolClientError("invalid_descriptor_url", "descriptor_url is required")
        try:
            native = adapter.discover(
                descriptor_url,
                env=self.env,
                timeout_seconds=self.timeout_seconds,
                audit_path=self.audit_path,
            )
        except (a2a_client.A2AClientError, mcp_client.MCPClientError) as exc:
            raise self._wrap_error(exc) from None
        return {
            "protocol": normalized,
            "descriptor_url": descriptor_url,
            "ok": bool(native.get("ok")),
            "result": native,
            "stages": native.get("stages"),
            "commercial_acceptance": native.get("stages", {}).get(
                "commercial_acceptance", "NOT_ASSERTED"
            ),
        }

    def invoke(
        self,
        protocol: str,
        descriptor_url: str,
        operation: str,
        payload: dict[str, Any],
        *,
        confirm: bool = False,
        confirmation: str = "",
    ) -> dict[str, Any]:
        """Invoke one explicitly allowlisted operation through its protocol adapter.

        For A2A, operation is the advertised skill ID and payload is
        {"message": "..."}; confirmation must be SEND_ONE_A2A_MESSAGE.
        For MCP, operation is the live tool name and payload is the tool's
        argument object; non-read-only tools require CALL_ONE_MCP_TOOL.
        """
        normalized, adapter = self._adapter(protocol)
        if not isinstance(descriptor_url, str) or not descriptor_url.strip():
            raise RemoteProtocolClientError("invalid_descriptor_url", "descriptor_url is required")
        if not isinstance(operation, str) or not operation.strip():
            raise RemoteProtocolClientError("invalid_operation", "operation is required")
        if not isinstance(payload, dict):
            raise RemoteProtocolClientError("invalid_payload", "payload must be a JSON object")
        try:
            native = adapter.invoke(
                descriptor_url,
                operation,
                payload,
                confirm=confirm is True,
                confirmation=confirmation if isinstance(confirmation, str) else "",
                env=self.env,
                timeout_seconds=self.timeout_seconds,
                audit_path=self.audit_path,
            )
        except RemoteProtocolClientError:
            raise
        except (a2a_client.A2AClientError, mcp_client.MCPClientError) as exc:
            raise self._wrap_error(exc) from None

        operation_kind = "SendMessage" if normalized == "a2a" else "tools/call"
        return {
            "protocol": normalized,
            "descriptor_url": descriptor_url,
            "operation": operation_kind,
            "operation_name": operation,
            "ok": bool(native.get("ok")),
            "result": native,
            "commercial_acceptance": native.get("commercial_acceptance", "NOT_ASSERTED"),
            "audit_path": native.get("audit_path", str(self.audit_path)),
        }
