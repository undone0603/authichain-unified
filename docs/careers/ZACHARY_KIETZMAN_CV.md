# Zachary Kietzman
**Software Engineer | MCP & AI-Agent Tooling | TypeScript and Python**

Email: undone.k@gmail.com  
GitHub: https://github.com/undone0603  
Portfolio: https://authichain.com  
Location: United States | Remote

## Professional profile

Independent software builder and founder of AuthiChain, focused on MCP server/client integrations, agent-facing API tools, and reproducible verification. Builds TypeScript/JavaScript and Python components that connect AI agents to HTTP services, expose typed tools, and test protocol behavior. Emphasizes deterministic evidence, least-privilege tool boundaries, and clear documentation over unsupported production or customer claims.

## Core technical areas

- **Languages:** TypeScript, JavaScript, Python
- **Runtime and delivery:** Node.js, Cloudflare Workers, local stdio/HTTP servers
- **Protocols and interfaces:** Model Context Protocol (MCP), JSON-RPC, HTTP/REST APIs, webhooks; A2A task messaging
- **Data and testing:** PostgreSQL, automated tests, deterministic fixtures, integration and negative-path testing
- **Engineering practices:** tool authorization boundaries, input validation, safe URL handling, secret redaction, failure-state accuracy, technical documentation

## Selected engineering work

### ReqBin REST/MCP Probe — AuthiChain AgentZ
**Merged implementation:** https://github.com/undone0603/authichain-unified/pull/2725

Built a dependency-free MCP server designed to run as a Cloudflare Worker or locally through Node.js over stdio or HTTP. It exposes three tools: `http_request`, `mcp_probe`, and `batch_health_check`. The probe covers MCP discovery, initialization, tool listing, and optional tool invocation; the health checker runs bounded parallel URL checks. The implementation includes HTTPS/private-host controls, bearer-token protection when configured, and response-header redaction.

The PR records 2/2 focused automated tests, successful local `initialize` and `tools/list` responses, and live authorization checks showing refusal without a valid token and successful tool use with the configured token.

### AuthiChain MCP server/client interoperability
**Live evidence record (documentation PR; not merged):** https://github.com/undone0603/authichain-unified/pull/2843  
**Public MCP endpoint:** https://authichain.com/mcp  
**Client source:** https://github.com/undone0603/authichain-unified/tree/main/scripts/agent-adoption

Built and exercised a native Node.js ESM client against AuthiChain's public MCP endpoint. Recorded successful modern stateless discovery/tool-list calls and legacy `initialize`/`notifications/initialized` flow, followed by a free `verify_record` invocation. Both protocol paths returned successful HTTP responses. The example record is explicitly labeled demonstration-only; this work does not claim production-issuer attestation, customer acceptance, or physical-product authentication.

### AgentZ read-only research integration
**Merged implementation:** https://github.com/undone0603/authichain-unified/pull/2382

Integrated an opt-in, read-only MCP research path with search and content-fetch operations, plus an A2A scout workflow that remains disabled unless separately enabled with required free-tier and host-state controls. The work added offline regression tests and failure behavior intended to avoid treating blocked or failed execution as success.

## Role-relevant strengths

- Turning a protocol specification or external tool contract into a runnable integration.
- Building reproducible tests around discovery, tool schemas, tool calls, and failure cases.
- Creating bounded tools and explicit permission controls for agent workflows.
- Producing source-linked technical notes that distinguish observed results from assumptions.
- Working across TypeScript/JavaScript, Python, HTTP APIs, and serverless runtimes.

## Evidence and scope notes

The links above point to public source and recorded project evidence. The MCP interoperability record is a documentation PR describing live tests; it is not merged product documentation. No paid external customer, independently accepted MCP-to-A2A workflow, formal AI/ML research role, or production issuer certification is claimed here.
