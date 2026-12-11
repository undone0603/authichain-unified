# ITAD Batch-Closeout Evidence QA

**Commercial offer:** fixed-fee, documentation-only subcontract  
**Price:** $1,500  
**Included cohort:** up to 10 completed batches, 30 source files and 500 pages total  
**Start gate:** signed SOW / PO or equivalent written authorization, named records contact, agreed transfer method, and settled payment

## Buyer problem

ITAD operators and prime contractors may need to assemble buyer-ready batch closeout records from manifests, receiving logs, custody forms, sanitization certificates and downstream disposition records. The paid problem is not generic compliance advice. It is the time and rework required to reconcile these records, identify exceptions and produce a traceable closeout package.

## Positioning

> AuthiChain provides independent batch-closeout documentation QA for ITAD operators and prime contractors. We reconcile supplied batch records, identify missing or conflicting evidence, and deliver a source-referenced exception register and closeout summary.

“Independent” describes a separate documentary review provider. It does **not** mean third-party certification, physical observation, accredited audit, or a formal compliance opinion.

## Fixed scope

For each of up to 10 closed batches, review supplied records to:

1. Reconcile manifest quantities and asset identifiers against receiving records.
2. Compare serial numbers and asset tags across supplied custody handoffs.
3. Check presence and internal consistency of signed pickup, transfer and receipt records.
4. Map wipe / destruction certificates to the corresponding asset or lot.
5. Compare supplied disposition and downstream records to the batch register.
6. Record exceptions with batch ID, source filename, page / record reference, category and recommended follow-up.

### Included deliverables

| Artifact | Acceptance criteria |
|---|---|
| Batch intake register | All in-scope batches and received source files are indexed. |
| Reconciliation workpaper | Checks for the agreed identifiers, quantities and supplied record classes are recorded per batch. |
| Exception register | Each exception has a batch, source reference, status, explanation and requested follow-up. |
| Buyer-ready closeout summary | Per-batch status, outstanding exceptions, scope limits and unresolved questions are summarized. |

### Exception vocabulary

- **Matched:** supplied records agree on the checked field(s); this is internal consistency only.
- **Missing:** an expected record or field is absent from the received evidence set.
- **Mismatch:** supplied records conflict on an identifier, quantity, date, batch link or other checked field.
- **Unclear:** the source material is ambiguous or needs an authorized source owner to clarify it.

Do not silently resolve, suppress or rewrite customer exceptions.

## Exclusions

No physical handling, pickup, logistics, device access, data sanitization, data destruction, recycling, certification, legal opinion, attestation of compliance, onsite work, live-system integration, downstream-vendor performance audit or independent observation is included.

AuthiChain reports what the supplied records show. A document match is not proof a physical activity occurred. An absent record is not proof the underlying activity did not occur.

## Customer responsibilities

The customer must provide records it is authorized to share, a batch / asset identifier dictionary, an expected-record checklist, an acceptance contact, and a mutually agreed transfer method. Minimize and redact personal or customer-sensitive information before transfer where possible.

## Commercial terms to finalize in each SOW

- Customer legal name, contracting entity and authorized signatory.
- Named operations / records contact and named acceptance contact.
- The ten batch IDs and the 30-file / 500-page cap.
- Applicable expected-document checklist and authoritative system of record.
- Approved records transfer method and redaction rules.
- Delivery schedule, customer review window and correction period.
- $1,500 fee, invoice / payment details and change-order process.

**No work begins** until the written authorization is signed, the contact and transfer method are set, and the $1,500 payment has settled. Scope expansion requires a written change order and approved fee before added work starts.

## Synthetic demonstration case (not customer evidence)

All identifiers below are invented.

**Sample batch:** `ITAD-EX-2601`

| Source | Illustrative content |
|---|---|
| `MAN-01`, p. 2 | A-1001 / SN-7Q31; A-1002 / SN-8L42; A-1003 / SN-9M53 |
| `REC-01`, p. 1 | Quantity 3; A-1001 / SN-7Q31; A-1002 / SN-8L42; A-1003 / SN-9M35 |
| `CUS-01`, p. 1 | Transfer form references three assets; receiving signature field blank |
| `CERT-01`, p. 1 | Two serials match the manifest; A-1003 appears as SN-9M35 |
| `DISP-01`, p. 1 | A-1001 recovered; A-1002 resold; A-1003 “downstream transfer pending” |

| Exception | Classification | Finding | Follow-up |
|---|---|---|---|
| E-001 | Mismatch | A-1003 serial in manifest (SN-9M53) conflicts with receiving and certificate extracts (SN-9M35). | Customer identifies the authoritative source and supplies a corrected record or documented reconciliation. |
| E-002 | Missing | Receiving signature field is blank in the supplied custody form. | Customer supplies a completed authorized record or explains the alternate custody control. |
| E-003 | Missing | A-1003 is pending downstream transfer; no final transfer record is in the supplied sample. | Customer supplies the final record or keeps the item unresolved / pending. |

**Sample conclusion:** two of three asset identifiers are internally consistent in the supplied records. One serial mismatch, one incomplete custody field and one missing final downstream record require source-owner follow-up. This sample does not establish whether any physical handling, sanitization or disposition activity occurred.

> Demonstration data only. Not a customer engagement, certificate, audit result, independent acceptance or claim of completed work.
