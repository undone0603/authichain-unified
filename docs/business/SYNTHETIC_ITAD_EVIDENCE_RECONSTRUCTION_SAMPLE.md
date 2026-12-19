# SYNTHETIC DEMONSTRATION — ITAD Evidence Reconstruction
**Record ID:** SYN-ITAD-CASE-001  
**Status:** Entirely fictional training example. No real asset, facility, customer, employee, wiping operation, or certificate is represented.

> This document illustrates the structure and limits of an AuthiChain one-case evidence reconstruction. It is not a sanitization certificate, physical inspection, NIST compliance opinion, audit opinion, or proof that any device was actually wiped.

## 1. Buyer question

A fictional buyer wants to know whether the records in one closed device-disposition case consistently support the statement: “Both listed devices were sanitized before disposition.”

The reviewer is authorized to examine only the synthetic records listed below. No equipment, production system, credentials, or personal information is accessed.

## 2. Scope and boundary

- One closed historical case.
- Two fictional asset records.
- Document-only review.
- No physical inspection, re-performance of sanitization, tool verification, or contact with a facility.
- No inference about the actual physical condition of any device.

## 3. Synthetic source inventory

| Evidence ID | Fictional source | Reported contents | Review limitation |
|---|---|---|---|
| SYN-E01 | Inventory export | Two asset rows: `SYN-DEV-0001` and `SYN-DEV-0002` | A spreadsheet row is not physical identification |
| SYN-E02 | Pickup receipt | Two assets received on 2026-10-02 | Receipt does not prove later processing |
| SYN-E03 | Sanitization job log | `SYN-DEV-0001`, job `SYN-JOB-17`, status “completed” | No operator signature or tool version supplied |
| SYN-E04 | Sanitization summary certificate | Summary statement: “2 devices completed” | Summary conflicts with the one-asset job log; no underlying second job attached |
| SYN-E05 | Disposition manifest | Two assets listed as transferred to downstream disposition | Manifest does not prove sanitization |

All identifiers, dates, and text above are synthetic placeholders.

## 4. Chronology

| Date | Event | Evidence | Status |
|---|---|---|---|
| 2026-10-02 | Two assets received | SYN-E01, SYN-E02 | Supported by the supplied synthetic records |
| 2026-10-03 | One sanitization job marked complete for asset SYN-DEV-0001 | SYN-E03 | Record-level evidence only |
| 2026-10-04 | Summary certificate claims two devices completed | SYN-E04 | Count mismatch with attached job log |
| 2026-10-05 | Two assets listed on disposition manifest | SYN-E05 | Disposition record only |

## 5. Findings

### F-01 — Summary count is not reconciled

The summary certificate states that two devices were completed, while the supplied job log names only one asset. No separate job record for `SYN-DEV-0002` is present in the evidence set.

**Classification:** Confirmed documentary discrepancy within the supplied synthetic packet.  
**Not established:** Whether the second device was or was not physically sanitized.

### F-02 — Processing metadata is incomplete

The supplied job log does not contain an operator identity, sanitization-tool name/version, or a verifiable underlying execution record.

**Classification:** Missing supporting evidence.  
**Not established:** Whether a tool was used or whether any specific method was performed.

### F-03 — Disposition count is not processing proof

The manifest lists two assets as disposed. The record does not connect each disposition row to a complete, asset-specific sanitization record.

**Classification:** Evidence-linkage gap.  
**Not established:** Whether either asset remained in an unsanitized state at disposition.

## 6. Source-to-claim map

| Claim | Supporting evidence | Contradictory / missing evidence | Reviewer conclusion |
|---|---|---|---|
| Two assets were received | SYN-E01, SYN-E02 | None in this packet | Supported as a document-level statement |
| Both assets have a sanitization job record | SYN-E04 summary | SYN-E03 names one asset; no second job attached | Not supported by the attached asset-level records |
| Two assets were dispositioned | SYN-E05 | No issue-specific signed receipt beyond manifest | Manifest states two assets; downstream completion is not independently proven |
| Physical media were actually sanitized | None sufficient | No physical test, raw execution logs, or complete tool/operator record | Unknown; no physical conclusion |

## 7. Exception register

| Exception | Severity | Evidence needed to resolve | Responsible source owner |
|---|---|---|---|
| Missing job record for SYN-DEV-0002 | High | Asset-specific job record or corrected certificate | Fictional processing provider |
| Missing tool and operator metadata for SYN-DEV-0001 | Medium | Original job record with tool version and attributable operator | Fictional processing provider |
| Summary certificate count not reconciled | High | Corrected summary or source-backed explanation | Fictional certificate issuer |

## 8. Bounded conclusion

Within this fictional packet, the statement that “both assets have attached asset-specific sanitization job evidence” is **not supported**. One synthetic job log identifies one asset; the summary certificate claims two. This establishes a documentary mismatch in the provided packet only.

The review does **not** determine whether either device was physically sanitized, whether a provider complied with a standard, or whether downstream handling was proper. New records could change the conclusion.

## 9. Delivery acceptance checklist

- [ ] Buyer-approved case and document list frozen in writing.
- [ ] Records received from an authorized source.
- [ ] Original files preserved; hashes recorded where appropriate.
- [ ] Each finding linked to the exact source artifact and relevant field/line/page.
- [ ] Missing evidence distinguished from confirmed discrepancy.
- [ ] Limitations and non-conclusions stated.
- [ ] Final report delivered to the named acceptance contact.
- [ ] Buyer acceptance captured separately from the reviewer’s own quality check.

**No actual customer engagement is represented. This sample must remain labelled SYNTHETIC DEMONSTRATION.**
