# Authentic Economy Academy

This directory contains the source-controlled curriculum that supports the public learning overview at [authichain.com/academy](https://authichain.com/academy).

## Learning tracks

1. [Foundations](foundations.md)
2. [AuthiChain developer](authichain-developer.md)
3. [AgentZ operator](agentz-operator.md)
4. [MCP and A2A interoperability](mcp-a2a.md)
5. [Labs](labs/README.md)
6. [Rights and provenance](rights-and-provenance.md)

## Architecture

AuthiChain provides shared identity, authorization, trust, verification, and evidence capabilities. AgentZ provides bounded execution and operations. They interoperate through explicit contracts and must remain independently useful.

AuthiChain must remain useful when payment integrations are removed. Payment adapters are optional and provider-owned; payment success alone does not prove fulfillment.

## Evidence labels

- **IMPLEMENTED** — current source implements the behavior.
- **TESTED** — a relevant test was actually executed.
- **CI-VERIFIED** — a current CI run passed the relevant check.
- **INDEPENDENTLY-VERIFIED** — an independent party reproduced the result with preserved evidence.
- **DOCUMENTED** — described in repository material; implementation or independent status is not implied.
- **PROPOSED** — planned, not implemented.
- **NOT-VERIFIED** — evidence is insufficient.

A course page is educational material, not a certification. A lab marked as a specification has not been executed.

## Source and licensing

The repository root uses PolyForm Small Business OR PolyForm Noncommercial terms. The `protocol/` directory has its own Apache-2.0 license. Third-party components retain their own terms. See [COMMERCIAL-LICENSE.md](../../COMMERCIAL-LICENSE.md), [LICENSE](../../LICENSE), [LICENSE-NONCOMMERCIAL](../../LICENSE-NONCOMMERCIAL), and [protocol/LICENSE](../../protocol/LICENSE).

This curriculum is original explanatory material and links to source rather than republishing substantial source files. Check the applicable license and notices before redistributing code, fixtures, or derivatives.

## Release status

Initial public overview and curriculum seed. No learner accounts, progress tracking, paid enrollment, certification, or interactive lab runner are included in this release.
