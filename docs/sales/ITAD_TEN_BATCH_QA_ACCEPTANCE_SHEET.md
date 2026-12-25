# ITAD ten-batch evidence QA — pilot acceptance sheet

**Status:** proposed scope for buyer review; nonbinding until both parties sign.  
**Pilot fee:** USD $1,500 one-time, payable in full before work begins.  
**Delivery mode:** remote; buyer supplies authorized source records.

## 1. Pilot objective

Provide an independent, human-reviewed evidence-quality check across up to ten ITAD / device-return batches. The review identifies whether the submitted records support the stated asset identity, custody, processing evidence, and disposition. It does not perform, certify, or replace the underlying ITAD, sanitization, destruction, recycling, or logistics operation.

## 2. Fixed input boundary

Included:
- Up to **10 batch IDs** or agreed closed return lots.
- Up to **30 source files total** and **500 pages total** across all batches.
- Up to **100 serialized asset rows total** across all batches. One row is one asset identity (serial, asset tag, or the buyer's equivalent identifier when no serial exists). File and page limits do not raise this row cap.
- Buyer-authorized CSV/XLSX/PDF and common document exports; file types and any password protection must be agreed before signature.
- Historical, closed, or redacted records only for the initial pilot unless the parties sign a separate live-operational scope.

Inputs may include, where they exist:
- Receiving / intake manifests and serialized asset lists.
- Asset tags, manufacturer/model, serial numbers, and quantity records.
- Condition, testing, or grading records.
- Custody handoff records and transport/transfer references.
- Data-sanitization or destruction certificate references and affected serial lists.
- Downstream resale, recycling, or disposition statements.
- Recovery / settlement / weight information where included in the buyer's source packet.

**Boundary rule:** records outside these limits require a new written change order and price. No silent expansion.

## 3. Work performed

For each in-scope batch, the reviewer will:
1. Inventory the provided source files and record identifiers.
2. Compare available asset IDs, asset tags, models, serials, quantities, and batch references across records.
3. Trace the documented handoff sequence across the supplied custody records.
4. Cross-reference certificate IDs and the serial / quantity coverage stated in supplied sanitization or destruction documents.
5. Compare recorded testing/grading and downstream disposition with supporting records supplied by the buyer.
6. Identify missing sources, duplicate identifiers, conflicting identifiers, unsupported transitions, and unexplained quantity differences.
7. Preserve uncertainty explicitly; a missing record is not automatically a physical discrepancy or proof that a process did not occur.

## 4. Deliverables

The buyer receives:
- **Batch summary:** a concise review of all ten-or-fewer batch IDs, including record coverage and material unresolved issues.
- **Exception register (CSV/XLSX):** one row per reviewed asset inside the 100-row cap, or one material batch-level exception, with status, exception type, supporting source reference (file/page/row), and requested evidence or correction.
- **Traceability crosswalk:** mapping of source asset/batch identifiers to the records that support or fail to support the linkage.
- **Review checklist:** reusable intake / closeout checks to reduce recurrence.
- **SHA-256 manifest:** digests of the delivered report artifacts; buyer source files are not made public.

Statuses used:
- **SUPPORTED:** the supplied records are internally consistent for the specific check performed.
- **EXCEPTION:** supplied records conflict or fail a defined cross-check.
- **UNKNOWN / MISSING EVIDENCE:** the supplied packet does not provide enough evidence to resolve the check.

A **SUPPORTED** label is limited to the documents reviewed. It does not establish physical truth, regulatory compliance, proper sanitization, or certification.

## 5. Acceptance criteria

The pilot is complete when:
- Every received batch ID and source file within the agreed boundary is accounted for in the report.
- Each reviewed record or batch-level check has a status and source reference.
- Every reported exception states the conflicting/missing evidence and the next evidence needed.
- Unknowns remain explicitly unknown rather than being inferred as failures or successes.
- The deliverable files open and the manifest digests match the delivered files.
- A named buyer reviewer confirms receipt and either accepts the deliverables or identifies a specific in-scope deliverable defect for correction.

Corrections are limited to demonstrable errors in the report against the source files supplied within scope. New records, new batches, changed source data, and new analyses are additional work.

## 6. Exclusions

Not included:
- Physical inspection, testing, grading, weighing, pickup, shipping, logistics, storage, wiping, degaussing, shredding, recycling, resale, or destruction.
- Issuing or validating a regulatory certificate or making a legal/compliance determination.
- Certification of NIST, R2, e-Stewards, NAID, SOC 2, or any other standard.
- Forensic recovery, malware analysis, penetration testing, or legal chain-of-custody attestation.
- Production integrations, custom software development, API deployment, or ongoing portal access.
- New data sources, additional batches, files, or pages above the fixed boundary.
- Serialized asset rows above 100, and per-asset review of identities outside that cap.

## 7. Data handling and start conditions

- Buyer confirms authority to share the records for this review.
- Buyer redacts personal data, credentials, access tokens, and data not required for the review.
- Parties agree the transfer method and retention/deletion handling in the signed order before any source files are received.
- No work starts until the scope is signed, the payment is settled, and the required source packet is available.
- No credentials or customer source files are committed to the public repository.

## 8. Commercial and schedule fields to complete

| Field | Buyer / parties to complete |
|---|---|
| Buyer legal entity | |
| Authorized buyer representative and title | |
| Acceptance reviewer and contact | |
| Invoice contact | |
| Ten batch IDs / lot boundary | |
| Files / pages and accepted file formats | |
| Secure transfer method | |
| Target delivery date (confirmed after source sample review) | |
| Retention / deletion agreement | |
| Payment reference / settled date | |

**Fee:** USD $1,500 one-time for the fixed scope above.  
**Payment:** full payment before work begins.  
**Effective date:** after both parties sign and payment settles.

### Authorization

Buyer: ____________________________________  
Name / title: ______________________________  
Date: _____________________________________

AuthiChain: ________________________________  
Name / title: ______________________________  
Date: _____________________________________

---

**Commercial proof rule:** signed scope alone is not a sale. A paid pilot is only counted after the external payment is matched to this scope, the listed deliverables are sent, and the named buyer reviewer accepts them.
