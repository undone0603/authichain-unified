export const DIGITAL_LENTICULAR_DECISION_CONTRACT =
  "AuthiChain Verification Decision v1";
export const DIGITAL_LENTICULAR_ORIGIN = "https://authichain.com";
export const DIGITAL_LENTICULAR_ID = /^qron:url:[0-9a-f]{8}$/;
export type DigitalLenticularState =
  | "verified"
  | "not_verified"
  | "not_found"
  | "unavailable"
  | "invalid_or_indeterminate"
  | "contract_mismatch";
export type DigitalLenticularResolution = {
  state: DigitalLenticularState;
  httpStatus: number | null;
  decision?: Record<string, unknown>;
  error?: string;
};
export type DigitalLenticularInputCheck =
  | { ok: true; resolveUrl: string }
  | { ok: false; error: "object_id_invalid" | "resolve_url_invalid" };

export function isDigitalLenticularObjectId(value: string): boolean {
  return DIGITAL_LENTICULAR_ID.test(value);
}
export function canonicalDigitalLenticularResolveUrl(objectId: string): string {
  if (!isDigitalLenticularObjectId(objectId))
    throw new Error("object_id_invalid");
  return DIGITAL_LENTICULAR_ORIGIN + "/qron/r/" + encodeURIComponent(objectId);
}
export function validateDigitalLenticularInput(
  objectId: string,
  resolveUrl: string
): DigitalLenticularInputCheck {
  if (!isDigitalLenticularObjectId(objectId))
    return { ok: false, error: "object_id_invalid" };
  try {
    const url = new URL(resolveUrl);
    const prefix = "/qron/r/";
    const encodedId = url.pathname.startsWith(prefix)
      ? url.pathname.slice(prefix.length)
      : "";
    const decodedId = decodeURIComponent(encodedId);
    if (
      url.origin !== DIGITAL_LENTICULAR_ORIGIN ||
      decodedId !== objectId ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      url.pathname !== prefix + encodeURIComponent(objectId)
    ) {
      return { ok: false, error: "resolve_url_invalid" };
    }
    return { ok: true, resolveUrl: url.toString() };
  } catch {
    return { ok: false, error: "resolve_url_invalid" };
  }
}
export function classifyDigitalLenticularResponse(
  httpStatus: number,
  body: unknown
): DigitalLenticularResolution {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return {
      state: "unavailable",
      httpStatus,
      error: "response_not_json_object",
    };
  const decision = body as Record<string, unknown>;
  if (httpStatus === 404) return { state: "not_found", httpStatus, decision };
  if (httpStatus === 400)
    return { state: "invalid_or_indeterminate", httpStatus, decision };
  if (httpStatus === 409)
    return { state: "not_verified", httpStatus, decision };
  if ([422, 502, 503].includes(httpStatus) || httpStatus >= 500)
    return { state: "unavailable", httpStatus, decision };
  if (httpStatus !== 200)
    return {
      state: "unavailable",
      httpStatus,
      decision,
      error: "unexpected_http_status",
    };
  if (decision.decision_contract !== DIGITAL_LENTICULAR_DECISION_CONTRACT)
    return { state: "contract_mismatch", httpStatus, decision };
  if (decision.valid === true && decision.decision === "verified")
    return { state: "verified", httpStatus, decision };
  return { state: "not_verified", httpStatus, decision };
}
export async function resolveDigitalLenticularQr(
  objectId: string,
  resolveUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 12000
): Promise<DigitalLenticularResolution> {
  const checked = validateDigitalLenticularInput(objectId, resolveUrl);
  if (!checked.ok)
    return {
      state: "contract_mismatch",
      httpStatus: null,
      error: checked.error,
    };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(checked.resolveUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
    });
    const body = await response.json().catch(() => null);
    return classifyDigitalLenticularResponse(response.status, body);
  } catch (error) {
    return {
      state: "unavailable",
      httpStatus: null,
      error: controller.signal.aborted
        ? "verification_timeout"
        : error instanceof Error
          ? error.message
          : "verification_unavailable",
    };
  } finally {
    clearTimeout(timeout);
  }
}
export function digitalLenticularStatusMessage(
  result: DigitalLenticularResolution
): string {
  switch (result.state) {
    case "verified":
      return "Signed presentation verified. This does not physically inspect the item.";
    case "not_found":
      return "No stored signed presentation was found. This is not evidence that an item is counterfeit.";
    case "not_verified":
      return "The signed presentation did not receive a positive verification decision.";
    case "invalid_or_indeterminate":
      return "The identifier or signed presentation could not be verified.";
    case "contract_mismatch":
      return "The response did not match the expected AuthiChain verification contract.";
    default:
      return "Verification could not be completed. Try again.";
  }
}
