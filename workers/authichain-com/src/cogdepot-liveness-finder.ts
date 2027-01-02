/** ARD entry that points finders at the cogDepot liveness-v1 echo. */
export const COGDEPOT_LIVENESS_FINDER_PATH =
  "/.well-known/cogdepot-liveness.json";

export const COGDEPOT_LIVENESS_PROBE_PATH = "/api/a2a/_cogdepot/liveness";

const ORIGIN = "https://authichain.com";

export const COGDEPOT_LIVENESS_FINDER = {
  "@context": "https://agenticresourcediscovery.org/context/v1",
  identifier: "urn:air:authichain.com:liveness:cogdepot",
  displayName: "AuthiChain cogDepot liveness",
  type: "application/json",
  url: ORIGIN + COGDEPOT_LIVENESS_FINDER_PATH,
  version: "1",
  description:
    "Finder for the cogDepot liveness-v1 echo on the AuthiChain deal route. POST {\"nonce\":\"<32 hex>\"} to the probe URL and the same nonce is returned. A probe token authorizes nothing and is not read.",
  tags: ["liveness", "cogdepot", "a2a"],
  capabilities: ["cogdepot-liveness-v1"],
  representativeQueries: [
    "Find the AuthiChain cogDepot deal-route liveness check.",
    "Where does authichain.com echo a cogDepot liveness nonce?",
    "POST the liveness probe for the AuthiChain A2A deal route.",
  ],
  binding: "https://cogdepot.com/bindings/liveness-v1",
  probe: {
    method: "POST",
    url: ORIGIN + COGDEPOT_LIVENESS_PROBE_PATH,
    nonce: "^[0-9a-fA-F]{32}$",
  },
};
