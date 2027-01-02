export const CORRELATION_HEADER = "x-authichain-correlation-id";

export function createCorrelationId(): string {
  return globalThis.crypto.randomUUID();
}

export function readCorrelationId(headers: Headers): string | null {
  const value = headers.get(CORRELATION_HEADER)?.trim();
  return value || null;
}

export function withCorrelationId(
  headers: HeadersInit | undefined,
  correlationId: string,
): Headers {
  const result = new Headers(headers);
  result.set(CORRELATION_HEADER, correlationId);
  return result;
}
