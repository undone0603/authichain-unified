// Pure helpers for REFUSED_TRANSFER logging. No I/O, no HTTP.
import { BASE_USDC, TRANSFER_TOPIC } from './x402.mjs';

export const REFUSED_TX_CAP = 1024;

// Keep [0-9A-Za-z] as-is; hex-encode everything else (including control chars)
// so raw ?tx= values cannot reach log.txt or the receipt chain unencoded.
export function sanitizeLogToken(value, max = 80) {
  const text = String(value ?? '');
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const piece = /[0-9A-Za-z]/.test(ch)
      ? ch
      : `\\x${text.charCodeAt(i).toString(16).padStart(2, '0')}`;
    if (out.length + piece.length > max) break;
    out += piece;
  }
  return out;
}

// Encode C0/DEL control characters in free text (reasons, etc.) but leave
// printable characters, including spaces and punctuation, unchanged.
export function sanitizeLogText(value, max = 240) {
  const text = String(value ?? '');
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const piece = (code < 32 || code === 127)
      ? `\\x${code.toString(16).padStart(2, '0')}`
      : text[i];
    if (out.length + piece.length > max) break;
    out += piece;
  }
  return out;
}

export function topicAddress(topic) {
  if (!topic) return '';
  const hex = String(topic).toLowerCase().replace(/^0x/, '');
  if (hex.length < 40) return '';
  return `0x${hex.slice(-40)}`;
}

// Only a Base USDC Transfer whose recipient is payTo. No fallback to a
// transfer that went somewhere else.
export function claimedUsdcTransfer(receipt, payTo) {
  const want = String(payTo || '').toLowerCase();
  if (!want) return null;
  for (const log of receipt?.logs || []) {
    if (String(log.address || '').toLowerCase() !== BASE_USDC) continue;
    const topics = log.topics || [];
    if (String(topics[0] || '').toLowerCase() !== TRANSFER_TOPIC) continue;
    const to = topicAddress(topics[2]);
    if (to !== want) continue;
    let value = null;
    try {
      value = BigInt(log.data).toString();
    } catch {
      continue;
    }
    return { from: topicAddress(topics[1]) || null, to, value };
  }
  return null;
}

export function rememberRefused(set, key, cap = REFUSED_TX_CAP) {
  if (!key) return set;
  if (set.has(key)) set.delete(key);
  else if (set.size >= cap) set.delete(set.values().next().value);
  set.add(key);
  return set;
}
