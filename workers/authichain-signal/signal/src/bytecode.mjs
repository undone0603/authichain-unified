// Walk executable opcodes. PUSH1–PUSH32 immediates are data, so a 0xff
// inside a push must not be reported as SELFDESTRUCT.
export function walkBytecode(hex) {
  const raw = String(hex || '').toLowerCase().replace(/^0x/, '');
  if (!raw || raw === '0') {
    return { empty: true, truncated: false, byteLen: 0, selfdestruct: false, delegatecall: false, hasBlacklist: false, hasTaxMutator: false };
  }
  if (raw.length % 2 !== 0 || /[^0-9a-f]/.test(raw)) {
    return { empty: true, truncated: true, byteLen: 0, selfdestruct: false, delegatecall: false, hasBlacklist: false, hasTaxMutator: false };
  }
  const bytes = Buffer.from(raw, 'hex');
  let selfdestruct = false;
  let delegatecall = false;
  let hasBlacklist = false;
  let hasTaxMutator = false;
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      if (i + n >= bytes.length) {
        return { empty: false, truncated: true, byteLen: bytes.length, selfdestruct, delegatecall, hasBlacklist, hasTaxMutator };
      }
      if (op === 0x63) {
        const sel = bytes.subarray(i + 1, i + 5).toString('hex');
        if (sel === 'fe575a87') hasBlacklist = true;
        if (sel === '69fe0e2d') hasTaxMutator = true;
      }
      i += 1 + n;
      continue;
    }
    if (op === 0xff) selfdestruct = true;
    if (op === 0xf4) delegatecall = true;
    i += 1;
  }
  return { empty: bytes.length === 0, truncated: false, byteLen: bytes.length, selfdestruct, delegatecall, hasBlacklist, hasTaxMutator };
}

export const EIP1167_PREFIX = '363d3d373d3d3d363d73';
export const EIP1167_SUFFIX = '5af43d82803e903d91602b57fd5bf3';
export const ERC1967_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const ERC1967_BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

export function stripHex(hex) {
  return String(hex || '').toLowerCase().replace(/^0x/, '');
}

export function addressFromWord(word) {
  const raw = stripHex(word).padStart(64, '0');
  if (raw.length !== 64 || /[^0-9a-f]/.test(raw)) return '';
  const addr = `0x${raw.slice(24)}`;
  if (addr === '0x0000000000000000000000000000000000000000') return '';
  return addr;
}

export function extractEip1167(hex) {
  const raw = stripHex(hex);
  const prefixes = [EIP1167_PREFIX, '3d3d373d3d3d363d73'];
  for (const prefix of prefixes) {
    const idx = raw.indexOf(prefix);
    if (idx < 0) continue;
    const addr = raw.slice(idx + prefix.length, idx + prefix.length + 40);
    if (!/^[0-9a-f]{40}$/.test(addr)) continue;
    const suffix = raw.slice(idx + prefix.length + 40, idx + prefix.length + 40 + EIP1167_SUFFIX.length);
    if (suffix.length && suffix !== EIP1167_SUFFIX && !EIP1167_SUFFIX.startsWith(suffix)) continue;
    return `0x${addr}`;
  }
  return '';
}

export function nextImplementation({ code, storage1967, storageBeacon }) {
  return extractEip1167(code) || addressFromWord(storage1967) || addressFromWord(storageBeacon) || '';
}

export function judgeBytecode(hex) {
  const info = walkBytecode(hex);
  if (info.truncated) {
    return { safe: false, action: 'fail', badge: 'TRUNCATED', detail: 'PUSH immediate ran past the end of the code' };
  }
  if (info.empty || info.byteLen < 24) {
    return { safe: false, action: 'fail', badge: 'EOA/EMPTY', detail: 'unverified minimal bytecode' };
  }
  if (info.selfdestruct) {
    return { safe: false, action: 'fail', badge: 'SELFDESTRUCT', detail: 'SELFDESTRUCT opcode in executable code' };
  }
  if (info.hasBlacklist && info.hasTaxMutator) {
    return { safe: false, action: 'fail', badge: 'BLACKLIST_TRAP', detail: 'PUSH4 blacklist selector plus tax mutator' };
  }
  if (info.hasBlacklist) {
    return { safe: false, action: 'fail', badge: 'BLACKLIST', detail: 'PUSH4 isBlacklisted(address)' };
  }
  const kb = (info.byteLen / 1024).toFixed(1);
  if (info.delegatecall && info.byteLen < 80) {
    return { safe: true, action: 'pass', badge: `PROXY ${kb}KB`, detail: `minimal proxy DELEGATECALL (${info.byteLen}B)` };
  }
  if (info.delegatecall) {
    return { safe: true, action: 'pass', badge: `RPC OK ${kb}KB`, detail: `DELEGATECALL present, no blacklist or selfdestruct (${info.byteLen}B)` };
  }
  return { safe: true, action: 'pass', badge: `RPC OK ${kb}KB`, detail: `Base bytecode verified (${info.byteLen}B)` };
}
