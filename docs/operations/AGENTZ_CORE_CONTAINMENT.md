# Core containment: first execution-boundary slice

This candidate adds a deny-only admission check to `agentz.core.runner.execute`
before credential preflight, before handler import, and before each handler attempt.
Missing, unreadable, mutable, malformed, expired, halted or unmatched policies
block live dispatch. Initial scope is parameterless, low-risk, low-reputation
workflows without context fetchers, notifications, explicit approval flags or a
nonzero declared financial limit. Zero declared limit is **not** evidence of
zero actual costs. Existing gates remain necessary.

Operator policy is read from the fixed path `/run/agentz/containment.json`, from
a root-owned regular file without write bits on a read-only mount; runner must
be nonroot. Example schema (illustrative, not a grant):
```json
{"version":1,"halt":true,"expires_at":0,"allowed":[]}
```
The policy is not supplied by task text, API parameters or a writable workspace.
The independent operator must control mount placement, permissions and policy
refresh, and verify actual source, workflow handlers and their dependencies.
Do not provision an allowing policy until signed owner delegation and protected
release requirements have been independently satisfied.

**Limits:** This is an additional application-level veto, not an OS sandbox or
signed delegation. It does not enforce provider spend, network egress, physical
access, in-flight cancellation, cryptographic revocation, or direct handler/API
paths outside the runner. Dry-run dispatch is unchanged and is not isolation.
A compromised process with arbitrary code execution may bypass a Python gate.
Independent process isolation, least-privilege credentials, external financial
limits, protected release controls and independent shutdown remain mandatory.
The default live denial intentionally changes behavior; inventory callers and
migrate existing test fixtures in isolated CI before considering release.
No production policy, mount, credentials or runtime changed by this draft.
#2537 HOLD remains. Related #2677 and #2320.
