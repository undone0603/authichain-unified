/**
 * Pointer from authichain.com to the AgentZ paper signal, which is a separate
 * x402 origin with its own catalog and its own HTTP 402 quotes. No price is
 * stated here: that origin's live 402 is the only price source. The signal
 * URLs are not added to this host's x402scan `resources` (those must be this
 * host's own paid endpoints); the link rides in the optional `instructions`
 * field of the fan-out document and in /llms.txt.
 */
export const SIGNAL_ORIGIN = "https://signal.authichain.com";
export const SIGNAL_CATALOG_URL = `${SIGNAL_ORIGIN}/.well-known/x402`;
export const SIGNAL_LLMS_URL = `${SIGNAL_ORIGIN}/llms.txt`;
export const SIGNAL_DISCLAIMER =
  "Paper signal, not financial advice; no order is placed.";

export function signalLinkLines(): string[] {
  return [
    "## Related x402 origin",
    `- AgentZ paper signal (Base launchpad tape), a separate x402 origin: ${SIGNAL_ORIGIN}`,
    `- Its catalog: ${SIGNAL_CATALOG_URL} . Its agent guide: ${SIGNAL_LLMS_URL} . That origin's own HTTP 402 states its price.`,
    `- ${SIGNAL_DISCLAIMER}`,
  ];
}

export function signalFanoutInstructions(): string {
  return [
    "Note: https://authichain.com/ is the marketing and docs landing page, not an HTTP 402 paywall.",
    "Real HTTP 402 endpoints on authichain.com: https://authichain.com/api/x402/receipt (POST).",
    "Related x402 origin (not a resource of this host):",
    `AgentZ paper signal at ${SIGNAL_ORIGIN} . Catalog ${SIGNAL_CATALOG_URL} ; agent guide ${SIGNAL_LLMS_URL} .`,
    `Signal HTTP 402 endpoints: ${SIGNAL_ORIGIN}/api/x402/token-verdict (GET), ${SIGNAL_ORIGIN}/api/x402/signal (GET).`,
    "That origin's own HTTP 402 states its price.",
    SIGNAL_DISCLAIMER,
  ].join(" ");
}
