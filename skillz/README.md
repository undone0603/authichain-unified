# skillz

One place to find the agent skills and knowledge in this repository. Existing
skills are linked, not copied, so there is one version of each.

Nothing here is loaded automatically. Point an agent at the file, or copy a
skill folder into the directory your tool reads (for example `.claude/skills/`).

This repository is public. Keep contact details, pipeline notes, private
account reviews and personal agent memory out of this folder.

## Start here

- [authichain-context](authichain-context/SKILL.md): sources of truth, catalogue, switches, known drift

## Existing skills

| Skill | When to use (first sentence of its description) |
| --- | --- |
| [babysit](../.claude/skills/babysit/SKILL.md) | Operational check-in loop for watching a PR in authichain-unified to merge -- what to check on each wake, how to pace check-ins, and when to stop. |
| [manual-outreach-playbook](../.claude/skills/manual-outreach-playbook/SKILL.md) | Run a single, hand-crafted outreach cycle for one qualified prospect -- reconcile their real data (emails, lab reports, CoAs, whatever they've sent), build them something concrete and free from it (a Digital Product Passport, a pitch, a proposal), then send one personalized email referencing specifics only they would recognize. |
| [steward](../.claude/skills/steward/SKILL.md) | Repo-specific PR stewardship policy for authichain-unified -- known pre-existing/flaky CI checks, the real Cloudflare deploy paths and their access constraints, PR conventions, and open cross-cutting issues to never silently resolve. |
| [agentz-x-posting](../.grok/skills/agentz-x-posting/SKILL.md) | Autonomous X content pipeline. |
| [crm-named-humans](../.grok/skills/crm-named-humans/SKILL.md) | Use when reading AuthiChain HubSpot, Airtable, or Apollo contacts, proposing a CRM send list, or treating a HubSpot deal as revenue. |
| [repo-integrator](../.grok/skills/repo-integrator/SKILL.md) | Use when auditing or integrating undone0603/authichain-unified: estate drift, the network map, deploy workflows, or the phrase "audit the repo". |
| [revenue-operator](../.grok/skills/revenue-operator/SKILL.md) | Use for AuthiChain / Signal first real buyer, revenue-cycle, subscriber checks, outside-income reporting and autonomous profitable growth goals. |
| [verified-inbox](../.grok/skills/verified-inbox/SKILL.md) | Use when sending AuthiChain outreach, naming a recipient inbox, guessing info@ or press@ aliases, or unfreezing outreach-trigger or b2b-outreach. |
| [authichain](../apps/agent-browser/skills/authichain/SKILL.md) | Read-only evidence inventory for user-approved AuthiChain-related pages. |
| [strainchain](../apps/agent-browser/skills/strainchain/SKILL.md) | Read-only inventory of supplied cannabis COA and passport evidence, without legal or authenticity determinations. |
| [qron](../apps/agent-browser/skills/qron/SKILL.md) | Read-only inspection of user-approved QRON pages and supplied QR evidence. |

Also: [`/protocol`](../.claude/commands/protocol.md) runs the open verifier on the published record.

## Knowledge folders

- [docs/INDEX.md](../docs/INDEX.md)
- [docs/knowledge/](../docs/knowledge/) (check dates and prices against the sources above)
- [agentz/knowledge/](../agentz/knowledge/)
