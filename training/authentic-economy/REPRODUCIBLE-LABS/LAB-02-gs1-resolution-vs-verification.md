# LAB-02 — Identifier Resolution vs. Verification (Scenario #3)

- **Objective:** Resolve GS1 Digital Link URIs without confusing lookup/registration with cryptographic verification or physical authenticity.
- **Prerequisites:** Node.js 22+ (`--experimental-strip-types`).
- **Sources:** `workers/gs1-resolver/src/{index,gs1,dl,clone}.ts`, `src/{gs1,clone}.test.ts`.
- **Setup & Run:**
  `node --experimental-strip-types workers/gs1-resolver/src/gs1.test.ts`
  `node --experimental-strip-types workers/gs1-resolver/src/clone.test.ts`
- **Expected Output:** `gs1.test.ts` **`8/8 PASS`**, `clone.test.ts` **`9/9 PASS`**.
- **Negative Cases:** Unknown identifier stays `not_found` (never `authentic`, never `counterfeit`); ≥3 regions inside 6h triggers `clone_suspected`.
- **Validation:** Confirm every status carries both `proves` and `doesNot` (`STATUS_COPY`).
- **Troubleshooting:** Do not invoke `vitest` inside `workers/gs1-resolver/`.
- **Cleanup:** None.
- **Instructor & Answer Key:** Resolution maps URI → record; verification checks signatures/policy.
