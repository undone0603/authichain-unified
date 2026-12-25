# Open-source and install inventory

The machine-readable inventory is docs/open-source/manifest.json.

The platform is source-available under your choice of the PolyForm Small
Business License 1.0.0 (root LICENSE) or the PolyForm Noncommercial License
1.0.0 (root LICENSE-NONCOMMERCIAL); attribution is in NOTICE and commercial
terms in COMMERCIAL-LICENSE.md. The protocol specification and reference
implementations in protocol/ are Apache-2.0. The root and MCP package
manifests declare PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0.

The JavaScript verifier is published on npm. The Python port is source-only
and is not on PyPI.

The manifest separates package consumers from remote API/MCP integrations
and related source repositories. The Grok plugin declares a remote MCP
integration, but actual traffic or production use is not verified. Related
verifier/spec repositories are not counted as downstream consumers.
