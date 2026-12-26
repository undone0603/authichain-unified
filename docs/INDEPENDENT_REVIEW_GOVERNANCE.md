# Independent review governance

**Status: mandatory policy; implementation is fail-closed until the reviewer roster and repository controls are provisioned.**

## Scope

This requirement applies to every AuthiChain protected release and every pull request eligible to merge into a protected release branch. It is not specific to AgentZ or PR #2875.

## Separation of duties

1. A PR author cannot approve their own change, including through an alternate account they control.
2. The repository owner, PR author, automation identities, and bots cannot satisfy the independent-review requirement.
3. At least one eligible human reviewer must be named in `.github/autonomy.json` under `merge_autopilot.independent_reviewers`.
4. The roster is an allowlist, not proof of independence by itself. Each reviewer must be a distinct, identified person whose GitHub account and administrative control are established outside the PR workflow by an AuthiChain governance administrator.
5. The reviewer must have appropriate repository access, review the actual diff and relevant test evidence, and submit an approving review against the exact commit SHA proposed for release.
6. Any later push invalidates the approval for release purposes. New head SHA requires a new approval.
7. A change request, dismissed approval, missing or incomplete review history, unknown reviewer, or empty roster is a hard HOLD.

## Required repository controls

Before enabling protected releases, an authorized repository administrator must:

- Establish AuthiChain organization ownership with at least two separately controlled administrators.
- Establish a separately administered reviewer group (for example, `independent-reviewers`) and maintain an identity/authority record for each member.
- Configure GitHub rulesets for every protected release branch to require at least one approving review, require CODEOWNERS review, dismiss stale approvals, require approval of the most recent push where supported, require conversation resolution, and prohibit bypass actors.
- Assign protected code ownership to the independent reviewer group. The PR author must not be the sole code owner.
- Keep the merge autopilot fail-closed until the reviewer roster is populated and all controls are verified from GitHub's effective ruleset state.

## Automated enforcement

The merge autopilot must require a successful exact-head approval from a human collaborator/member whose login is explicitly present in `independent_reviewers`. A merely different login, collaborator status, CODEOWNERS assignment, or self-reported identity is insufficient. An empty or malformed roster blocks autopilot merges.

The roster itself and this policy are restricted governance surfaces; changes require owner-controlled review and must never be accepted by the merge autopilot.

## Release evidence record

For each protected release, retain: reviewer identity and governance attestation reference; PR number; exact reviewed commit SHA; GitHub review URL/state/time; CI evidence for that SHA; effective ruleset evidence; and separate owner/release authorization. Independent review does not grant deployment, signing, wallet, custody, or production activation authority.

## Current provisioning status

The repository's observed ruleset currently permits zero approving reviews, and its default CODEOWNERS entry points to the repository owner. Those controls do not yet meet this policy. The organization, independent reviewer group, ruleset changes, and reviewer identity attestations require separately authorized administrative setup. Until then, protected release remains HOLD.
