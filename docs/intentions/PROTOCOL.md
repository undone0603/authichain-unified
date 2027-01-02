# The Intention Project
## A voluntary protocol for turning intentions into observable, evidenced action

**Status:** Proposal / first implementation draft  
**Version:** 0.1.0  
**Stewardship:** Open participation; no central authority over personal intentions  
**Cost principle:** Participation must remain possible at zero cost.

> An intention is not an action. An action is not evidence. Evidence is not independent verification.

## 1. Purpose

The Intention Project helps people freely choose an intention, define an observable action, carry it out, invite a witness where appropriate, and contribute an appropriately privacy-preserving signal to a shared picture of fulfilled commitments.

The project measures neither human worth nor moral purity. It does not rank people, communities, countries, or intentions. Small actions count. Private actions count. A person may participate without publishing their identity or intention.

The collective signal must represent supported activity, not promises, impressions, registrations, or promotional claims.

## 2. The five stages

### 1 — CHOOSE

A person freely chooses one intention.

- The person owns the intention and may keep it private.
- No organization, employer, government, school, platform, or project operator may assign an intention on the participant's behalf.
- Participation, publication, witnessing, and withdrawal are voluntary.
- Do not solicit sensitive personal information or pressure people to disclose private circumstances.

### 2 — DEFINE

The participant describes one observable action that would fulfill the intention.

A useful action statement answers:
- What action will be taken?
- What observable condition would count as completion?
- What time window, if any, applies?
- What evidence could demonstrate completion without exposing unnecessary personal information?

The definition should be proportionate. Do not require elaborate evidence for a small act.

### 3 — ACT

The participant carries out the action at a scale they freely choose.

- No minimum financial contribution, time commitment, travel, purchase, or public display.
- Never imply that an intention is fulfilled before the defined action occurs.
- Do not encourage trespass, unsafe activity, environmental damage, unlawful activity, or interference with others' rights.
- Participants may revise or withdraw an intention before completion; preserve the distinction between revised, withdrawn, and completed.

### 4 — WITNESS

The participant may invite a witness or independent source to corroborate the action, with informed consent.

Record the evidence class accurately:

| Class | Meaning |
|---|---|
| Self-reported | Participant says the action occurred; no corroboration supplied. |
| Witnessed | A named or pseudonymous witness confirms what they directly observed, with consent. |
| Independently evidenced | A source not controlled by the participant provides relevant corroboration. |
| Disputed | Material disagreement or inconsistency remains unresolved. |
| Withdrawn | Participant withdrew permission for public participation or display. |

A witness confirms only what they actually observed. A photograph, upload, signature, timestamp, location reading, or automated check is not automatically proof of the underlying action. Preserve provenance, limitations, and uncertainty. Do not let an agent or the participant self-certify independent acceptance.

### 5 — AMPLIFY

Multiple fulfilled actions may be aggregated into a community-level pattern.

- Publish only the minimum information needed for the chosen display.
- Aggregate by broad area or project when precise location could expose a person, home, vulnerable site, or private activity.
- Never publish a participant's identity, exact location, private intention, or evidence artifact without explicit, revocable permission.
- Mark self-reported and corroborated totals separately.
- Deduplicate records and disclose counting rules.
- A satellite-visible installation or pattern is a separate, optional art project. It requires landowner/operator permission, applicable permits, environmental review, and independent imagery before claiming satellite visibility.

## 3. Consent and privacy

Consent is specific to each use: private record, witness access, public text, public map, image publication, and aggregate display. Consent to one use does not imply consent to another.

Participants must be able to:
- participate anonymously or pseudonymously;
- keep their intention and evidence private;
- decline a witness;
- revoke public display permission;
- request removal of personal information from project-controlled public surfaces;
- participate without an account wherever feasible.

Do not collect government identifiers, home addresses, precise personal location, health details, political or religious beliefs, or other sensitive data. If evidence contains such information, redact it before sharing. Retain raw evidence only when necessary, with explicit consent and a defined retention period.

Revocation cannot erase copies already independently downloaded or published by third parties; explain this before publication.

## 4. Minimal record format

The public record should be privacy-minimizing. The following is a conceptual JSON shape, not a requirement to publish every field:

```json
{
  "protocol": "intention-project/0.1",
  "record_id": "random-non-identifying-id",
  "intention_visibility": "private",
  "intention_summary": null,
  "action_definition": "Observable action and completion condition",
  "status": "defined",
  "created_at": "ISO-8601 timestamp",
  "completed_at": null,
  "evidence_class": "self-reported",
  "evidence_reference": null,
  "witness_consent": false,
  "public_display_consent": false,
  "location_precision": "none",
  "withdrawn_at": null
}
```

Implementation requirements:
- Use random identifiers; do not encode names, email addresses, or coordinates in IDs.
- Keep private participant identity mappings separate from public records, if identity is collected at all.
- Treat timestamps, signatures, and hashes as integrity/provenance aids, not proof that an event happened.
- Never store evidence contents in a public ledger by default. A hash can still be identifying or linkable; publish it only after a privacy review and consent.
- Provide an export and deletion/withdrawal process for project-controlled personal data.

## 5. Counting and public claims

A record counts as a **completed action** only when its defined completion condition is marked complete. Its evidence class must remain visible in reporting.

Every public metric must disclose:
- reporting period and geographic scope;
- number of unique records and deduplication method;
- counts by evidence class;
- withdrawn and disputed treatment;
- missing-data limitations;
- whether figures are self-reported, witnessed, or independently evidenced.

Never describe registrations, intentions, pledges, impressions, or unverified submissions as completed actions. Never infer global reach from a website visit or a satellite image.

## 6. Collective visual language

A community may choose a shared symbol system to represent aggregate activity. Suggested starting grammar:

- **Dot:** an intention has been defined.
- **Line:** an action has been reported as performed.
- **Circle:** an action has been corroborated by a witness.
- **Connected pattern:** multiple records have met the disclosed aggregation rule.

The legend must always accompany the display. A symbol must not silently upgrade the evidence status. Do not map individual people or private intentions.

Physical installations are optional and must use lawful, reversible, low-impact methods on authorized sites. No excavation, vegetation destruction, habitat disturbance, unauthorized lighting, or trespass. Satellite capture is not guaranteed; report sensor, date, resolution, cloud conditions, and the actual imagery source before claiming visibility.

## 7. Governance and trust boundaries

- Participants control their intentions and consent.
- Local organizers coordinate only the activities they are authorized to coordinate.
- Witnesses attest only to their own observations.
- Independent reviewers evaluate evidence without being treated as its source.
- Project software records claims and evidence; it does not manufacture truth.
- Corrections and disputes remain visible in the audit history.
- No single operator may silently convert a self-report into independent verification.

If AuthiChain is used, its role is evidence provenance, consent-aware record handling, and explicit appraisal of evidence classes—not deciding which intentions are morally correct or compelling people to participate. AgentZ may collect and organize evidence; AuthiChain must appraise it independently. Neither system may invent participant consent, action completion, witness acceptance, or external verification.

## 8. First pilot: one community, one intention, one action

Run a small, no-cost pilot before attempting a global launch.

1. Publish this protocol and a plain-language privacy notice.
2. Invite a small, voluntary group through an existing community channel; do not scrape or mass-message people.
3. Let each participant choose their own intention.
4. Ask each participant to define one observable, safe, achievable action.
5. Allow private participation and self-reporting; make witnessing optional.
6. Record evidence class and consent separately.
7. Publish only aggregate totals, with the counting rules and limitations.
8. Ask participants what felt confusing, coercive, unsafe, or burdensome.
9. Correct the protocol before expanding.

Pilot success is not the number of sign-ups. It is whether participants can complete the five stages safely, voluntarily, privately, and with honest evidence labels.

## 9. Launch gates

Do not claim a public launch is operational until all of the following are true:

- [ ] A public protocol and privacy notice are available.
- [ ] A participant can take part without payment.
- [ ] Consent is granular and revocable for project-controlled displays.
- [ ] Private intentions and evidence are not exposed by default.
- [ ] The record distinguishes defined, completed, witnessed, independently evidenced, disputed, and withdrawn states.
- [ ] Counting and deduplication rules are published.
- [ ] A correction, withdrawal, and contact process exists.
- [ ] The first pilot has been completed and reviewed with participants.
- [ ] Any physical installation has landowner permission and required approvals.
- [ ] Any satellite-visibility claim is supported by actual, independently sourced imagery.

## 10. Invitation

Choose one intention freely. Define one action. Do it at a scale that is right for you. If you wish, invite someone to witness it. Share only what you choose.

**One intention. One action. One witness. One growing signal.**

The signal should show what people have actually done—not merely what they have promised.
