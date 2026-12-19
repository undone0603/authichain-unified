# SYNTHETIC DEMONSTRATION — Digital Product Passport Evidence Map
**Record ID:** SYN-DPP-MAP-001  
**Product:** Fictional rechargeable battery pack, model `BAT-SYN-100`  
**Status:** Entirely synthetic example. No real manufacturer, product, serial, supplier, battery, or compliance record is represented.

> This is an information-organization example only. It is not an EU filing, Digital Product Passport issuance, legal opinion, conformity assessment, notified-body certification, regulator review, or determination that a real product is in scope.

## 1. Illustrative question

A fictional product team wants to understand which evidence sources have been collected for a product record and which data fields remain unresolved before it commissions a formal regulatory review.

## 2. Fictional product profile

| Field | Synthetic value | Limitation |
|---|---|---|
| Product family | Rechargeable battery pack | Fictional |
| Model | `BAT-SYN-100` | Fictional SKU |
| Product identifier | `SYN-PRODUCT-0001` | Not a GS1 identifier |
| Responsible entity | `Example Manufacturer Ltd.` | Fictional |
| Chemistry | Lithium-ion (illustrative) | Not lab-verified |
| Capacity | 100 Wh (illustrative) | No test report supplied |
| Market | EU (intended in example only) | Not a legal scope determination |
| Record revision | `SYN-REV-01` | Fictional version |

## 3. Evidence-source map

| Evidence ID | Source type | Fields it may support | Synthetic packet position |
|---|---|---|---|
| SYN-D01 | Product master export | Model, product family, product identifier | Present |
| SYN-D02 | Supplier declaration | Supplier name and declared component origin | Present; no independent supplier validation |
| SYN-D03 | Battery test summary | Capacity and chemistry | Missing |
| SYN-D04 | Manufacturing batch record | Manufacturing site and batch linkage | Present; incomplete lot-to-unit linkage |
| SYN-D05 | Carbon-footprint source record | Carbon-footprint value and calculation boundary | Missing |
| SYN-D06 | End-of-life instructions | Disposal and collection information | Present; date/owner not supplied |
| SYN-D07 | Repair and replacement policy | Repairability and parts availability | Present; revision history missing |

The source names, field values and statuses above are fictional placeholders.

## 4. Data gap register

| Gap | Priority | Current state | Evidence needed | Why it matters |
|---|---|---|---|---|
| Capacity and chemistry | High | No underlying test report | Approved test or technical source from responsible party | Product attributes currently lack supporting source evidence |
| Lot-to-unit linkage | Medium | Batch record not linked to individual product identifier | Traceable manufacturing linkage | Prevents reliable association between product instance and source batch |
| Carbon footprint | High | No calculation or source record | Defined boundary, methodology and source data | Prevents assessment of whether the value is supported |
| End-of-life instructions | Medium | Content present, owner and revision absent | Responsible owner, version and applicable market scope | Cannot establish currency or approval |
| Repair policy revision | Low | Policy exists, change history missing | Current version and effective date | Limits traceability of the customer-facing statement |

## 5. Claim-to-source traceability

| Proposed claim | Source | Current evidence state | Safe reporting language |
|---|---|---|---|
| Product model is BAT-SYN-100 | SYN-D01 | Source present | “Listed in the synthetic product master export” |
| Capacity is 100 Wh | None | Missing | “Not supported by the supplied example packet” |
| Product has an assigned manufacturing batch | SYN-D04 | Partial | “Batch field exists; unit-level linkage is not supplied” |
| Carbon footprint is known | None | Missing | “No source record supplied” |
| End-of-life guidance is available | SYN-D06 | Partial | “Guidance text exists; owner/revision is missing” |

A source file being present does not automatically make the underlying claim true. The reviewer records source provenance, completeness, attribution, date, and any contradictions separately.

## 6. Bounded conclusion

The synthetic packet contains a product master, supplier declaration, partial batch record, end-of-life text, and repair policy. It lacks the example test report and carbon-footprint source data, and it has unresolved ownership/revision and unit-linkage gaps.

This map is an organization aid for the supplied documents only. It does not determine legal applicability, regulatory compliance, product safety, the responsible economic operator, or acceptance by an EU registry or authority.

## 7. Safe next steps

1. Identify the legal entity responsible for the product record and confirm its authority to provide each source.
2. Obtain the missing records from their actual owners and preserve the originals.
3. Record source dates, versions, identifiers, and chain-of-custody where available.
4. Separate a missing record from a contradictory record and from a claim that has been independently disproven.
5. Have qualified regulatory counsel or an appropriate assessment body review legal obligations where required.

**No actual product or regulatory review is represented. This sample must remain labelled SYNTHETIC DEMONSTRATION.**
