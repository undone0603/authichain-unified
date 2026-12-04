/**
 * Accepts the `next` parameter of the Supabase auth callback only when it is a
 * same-origin relative path: exactly one leading "/", never "//" or "/\\"
 * (protocol-relative, which browsers treat as another origin), no backslashes,
 * no control characters (browsers strip tab/newline inside URLs), no scheme.
 * Anything else falls back to `fallback`.
 */
export function safeNextPath(raw: string | null | undefined, fallback = "/"): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return fallback;
  if (raw[0] !== "/") return fallback;
  if (raw[1] === "/" || raw[1] === "\\") return fallback;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f || raw[i] === "\\") return fallback;
  }
  return raw;
}
