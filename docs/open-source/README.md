# Open-source and install inventory

The machine-readable source of truth for package names, install commands,
license boundaries, publication state and verified consumer repositories is
docs/open-source/manifest.json.

The platform is proprietary under docs/project/LICENSE.md. The protocol
specification and reference implementations in protocol/ are Apache-2.0.
The root and MCP package manifests therefore declare UNLICENSED; do not infer a
repository-wide MIT license from historic package metadata.

The JavaScript verifier is published as authichain-verify on npm. The Python
port is source-only and is not on PyPI. Downstream consumer repositories are
left empty until an actual repository and its use can be verified.
