# QRON entry point hosted on AuthiChain

**Canonical QRON sales entry:** \`https://authichain.com/qron\`

The legacy \`qron.space\` zone is not present in the connected Cloudflare account and currently resolves to Namecheap parking. No new QRON Worker has been deployed and no DNS or registrar settings have been changed.

The AuthiChain landing Worker now treats the exact apex path \`/qron\` (and \`/qron/\`) as the brand entry point and issues a 302 redirect to:

\`https://authichain.com/book?utm_source=qron_space&utm_medium=redirect&utm_campaign=qron_restore\`

The booking page is served directly through AuthiChain's \`VERIFY_APP\` service binding to \`authichain-app\`. Its existing \`/api/book\` POST still uses the deployed worker-app lead handler. The booking page forwards the campaign value, and that handler persists \`utm_campaign=qron_restore\` in the lead metadata.

This is a **20-minute discovery-call request**, not an instant calendar reservation: the visitor supplies name, work email, and company; the team then confirms a time. It is the lowest-friction sales-call path currently implemented.

The redirect is deliberately exact-match. Signed QRON presentation lookups under \`/qron/r/*\` remain on their existing edge-router handler and are not redirected to sales.

## Deployment and verification

1. Release \`authichain-app\` so the Next booking page is present.
2. Release \`authichain-com\` so \`/qron\` and the direct \`/book\` service-binding route are active.
3. The protected \`deploy-authichain-com.yml\` post-deploy smoke checks require \`/qron\` to redirect to the exact attributed \`/book\` URL and require the destination page to contain the 20-minute call form.

This restores the QRON entry and outbound CTAs on \`authichain.com\`. It does **not** make the parked \`qron.space\` domain itself resolve or redirect; that would require registrar/DNS control over the absent zone. Existing active QRON CTAs in the AuthiChain site and acquisition assets are being pointed at the canonical AuthiChain route instead.
