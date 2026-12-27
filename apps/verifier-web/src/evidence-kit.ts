export const EVIDENCE_PACK_SPEC_VERSION = "1.0";
export const MAX_ARTIFACT_SIZE_BYTES = 50 * 1024 * 1024;
export const MAX_PACK_SIZE_BYTES = 100 * 1024 * 1024;
export const MAX_ARTIFACT_COUNT = 500;
export const MAX_ZIP_ENTRIES = 520;
export const MAX_COMPRESSION_RATIO = 100;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/;
const ATTESTATION_NAME_PATTERN = /^attestations\/[a-f0-9]{8}\.sigstore\.json$/;

export interface EvidencePackMetadata {
  title: string;
  subject: string;
  description: string;
}

export interface EvidencePackArtifact {
  type: "embedded" | "reference";
  path?: string;
  digest?: string;
  size?: number;
  content_type?: string;
  display_name?: string;
  description?: string;
  collected_at?: string;
  schema?: string;
  controls?: string[];
  name?: string;
  uri?: string;
  access?: Record<string, unknown>;
}

export interface EvidencePackManifest {
  spec_version: "1.0";
  stream: string;
  generated_at: string;
  pack_digest: string;
  sources: Array<{
    name: string;
    version?: string;
    source?: string;
    commit?: string;
    binary_digest?: string;
    artifacts?: number;
  }>;
  artifacts: EvidencePackArtifact[];
  provenance?: Record<string, unknown>;
  profiles?: Array<{ source: string; digest?: string }>;
  overlays?: Array<{ source: string; digest?: string }>;
}

export interface CreatedEvidencePack {
  blob: Blob;
  manifest: EvidencePackManifest;
  packDigest: string;
  artifactCount: number;
  byteLength: number;
}

export interface EvidencePackVerification {
  status: "VALID" | "INVALID";
  conformanceClaim: "NOT_CLAIMED";
  packDigest?: string;
  externallyPinnedDigest: "NOT_PROVIDED" | "MATCH" | "MISMATCH";
  artifactCount: number;
  attestationCount: number;
  attestationStatus: "NOT_PRESENT" | "PRESENT_NOT_VERIFIED";
  issues: string[];
  warnings: string[];
}

interface ZipOutputEntry {
  path: string;
  bytes: Uint8Array;
  crc: number;
  directory: boolean;
}

interface ZipInputEntry {
  path: string;
  bytes: Uint8Array;
  directory: boolean;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  crc: number;
}

function write16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true);
}

function write32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

function read16(view: DataView, offset: number): number {
  if (offset < 0 || offset + 2 > view.byteLength) throw new Error("ZIP is truncated.");
  return view.getUint16(offset, true);
}

function read32(view: DataView, offset: number): number {
  if (offset < 0 || offset + 4 > view.byteLength) throw new Error("ZIP is truncated.");
  return view.getUint32(offset, true);
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const result = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function compareUtf8(a: string, b: string): number {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}

export async function computeEvidencePackDigest(artifacts: EvidencePackArtifact[]): Promise<string> {
  const embedded = artifacts
    .filter((artifact) => artifact.type === "embedded")
    .map((artifact) => {
      if (!artifact.path || !artifact.digest || !SHA256_PATTERN.test(artifact.digest)) {
        throw new Error("An embedded artifact has a missing or invalid path/digest.");
      }
      return { path: artifact.path, digest: artifact.digest };
    })
    .sort((a, b) => compareUtf8(a.path, b.path));
  const canonical = embedded.map((item) => `${item.path}\t${item.digest}\n`).join("");
  return `sha256:${await sha256(encoder.encode(canonical))}`;
}

function isWellFormedUnicode(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function validateEvidencePackPath(path: string, directory = false): string | null {
  if (!path) return "empty_path";
  if (!isWellFormedUnicode(path)) return "invalid_unicode";
  if (path.includes("\\") || /[\u0000-\u001f\u007f<>:"|?*]/.test(path)) return "invalid_character";
  if (path.normalize("NFC") !== path) return "not_nfc";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.startsWith("//")) return "absolute_path";
  if (encoder.encode(path).length > 240) return "path_too_long";
  const isDirectory = directory && path.endsWith("/");
  if (!directory && path.endsWith("/")) return "trailing_slash";
  const cleanPath = isDirectory ? path.slice(0, -1) : path;
  if (!cleanPath) return "empty_path";
  const segments = cleanPath.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return "invalid_segment";
  for (const segment of segments) {
    if (encoder.encode(segment).length > 80) return "segment_too_long";
    if (segment.endsWith(".") || segment.endsWith(" ")) return "trailing_dot_or_space";
    const base = segment.split(".", 1)[0]!.toLowerCase();
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(base)) return "reserved_name";
  }
  return null;
}

/** Reject duplicate JSON object keys before JSON.parse applies last-value-wins semantics. */
function assertStrictJson(text: string): void {
  let index = 0;
  const fail = (): never => { throw new Error("Manifest JSON is malformed or contains duplicate object keys."); };
  const whitespace = () => { while (/[\u0009\u000a\u000d\u0020]/.test(text[index] ?? "")) index += 1; };
  const parseString = (): string => {
    const start = index;
    if (text[index] !== '"') return fail();
    index += 1;
    while (index < text.length) {
      const char = text[index]!;
      if (char === '"') {
        index += 1;
        try { return JSON.parse(text.slice(start, index)) as string; } catch { return fail(); }
      }
      if (char === "\\") {
        index += 1;
        if (index >= text.length) return fail();
        const escape = text[index]!;
        if (escape === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(index + 1, index + 5))) return fail();
          index += 5;
          continue;
        }
        if (!'"\\/bfnrt'.includes(escape)) return fail();
      } else if (char.charCodeAt(0) < 0x20) return fail();
      index += 1;
    }
    return fail();
  };
  const parseValue = (): void => {
    whitespace();
    const char = text[index];
    if (char === "{") {
      index += 1;
      whitespace();
      const keys = new Set<string>();
      if (text[index] === "}") { index += 1; return; }
      while (index < text.length) {
        whitespace();
        const key = parseString();
        if (keys.has(key)) fail();
        keys.add(key);
        whitespace();
        if (text[index++] !== ":") fail();
        parseValue();
        whitespace();
        if (text[index] === "}") { index += 1; return; }
        if (text[index++] !== ",") fail();
      }
      fail();
    }
    if (char === "[") {
      index += 1;
      whitespace();
      if (text[index] === "]") { index += 1; return; }
      while (index < text.length) {
        parseValue();
        whitespace();
        if (text[index] === "]") { index += 1; return; }
        if (text[index++] !== ",") fail();
      }
      fail();
    }
    if (char === '"') { parseString(); return; }
    if (char === "t" && text.slice(index, index + 4) === "true") { index += 4; return; }
    if (char === "f" && text.slice(index, index + 5) === "false") { index += 5; return; }
    if (char === "n" && text.slice(index, index + 4) === "null") { index += 4; return; }
    const number = text.slice(index).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (number) {
      const value = Number(number[0]);
      if (!Number.isFinite(value)) fail();
      index += number[0].length;
      return;
    }
    fail();
  };
  parseValue();
  whitespace();
  if (index !== text.length) fail();
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unsupported manifest field ${where}.${key}.`);
  }
}

function expectString(value: unknown, where: string, nonEmpty = false): string {
  if (typeof value !== "string" || (nonEmpty && !value.trim())) {
    throw new Error(`${where} must be ${nonEmpty ? "a non-empty " : "a "}string.`);
  }
  return value;
}

function expectInteger(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${where} must be a non-negative safe integer.`);
  }
  return value;
}

function validateTimestamp(value: unknown, where: string): void {
  const timestamp = expectString(value, where);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(timestamp)) {
    throw new Error(`${where} must use YYYY-MM-DDTHH:MM:SSZ.`);
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) + "Z" !== timestamp) {
    throw new Error(`${where} is not a real UTC calendar time.`);
  }
}

function validateReferenceUri(uri: string): void {
  let parsed: URL;
  try { parsed = new URL(uri); } catch { throw new Error("Referenced artifact URI is invalid."); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) {
    throw new Error("Referenced artifact URI must be HTTPS and must not include userinfo or a fragment.");
  }
}

function validateManifest(value: unknown): EvidencePackManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Manifest must be a JSON object.");
  const manifest = value as Record<string, unknown>;
  hasOnlyKeys(manifest, ["spec_version", "stream", "generated_at", "pack_digest", "sources", "artifacts", "provenance", "profiles", "overlays"], "manifest");
  if (manifest.spec_version !== EVIDENCE_PACK_SPEC_VERSION) throw new Error("Unsupported Evidence Pack spec_version.");
  expectString(manifest.stream, "stream", true);
  validateTimestamp(manifest.generated_at, "generated_at");
  if (typeof manifest.pack_digest !== "string" || !SHA256_PATTERN.test(manifest.pack_digest)) throw new Error("pack_digest must be sha256: followed by 64 lowercase hexadecimal characters.");
  if (!Array.isArray(manifest.sources) || !Array.isArray(manifest.artifacts)) throw new Error("sources and artifacts must be arrays.");
  if (manifest.artifacts.length > MAX_ARTIFACT_COUNT) throw new Error("Artifact count exceeds this browser tool's configured limit.");
  for (const [index, item] of manifest.sources.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`sources[${index}] must be an object.`);
    const source = item as Record<string, unknown>;
    hasOnlyKeys(source, ["name", "version", "source", "commit", "binary_digest", "artifacts"], `sources[${index}]`);
    expectString(source.name, `sources[${index}].name`, true);
    for (const field of ["version", "source", "commit"] as const) if (source[field] !== undefined) expectString(source[field], `sources[${index}].${field}`);
    if (source.binary_digest !== undefined && (typeof source.binary_digest !== "string" || !SHA256_PATTERN.test(source.binary_digest))) throw new Error(`sources[${index}].binary_digest is invalid.`);
    if (source.artifacts !== undefined) expectInteger(source.artifacts, `sources[${index}].artifacts`);
  }

  const paths = new Set<string>();
  for (const [index, item] of manifest.artifacts.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`artifacts[${index}] must be an object.`);
    const artifact = item as Record<string, unknown>;
    if (artifact.type === "embedded") {
      hasOnlyKeys(artifact, ["type", "path", "digest", "size", "content_type", "display_name", "description", "collected_at", "schema", "controls"], `artifacts[${index}]`);
      const path = expectString(artifact.path, `artifacts[${index}].path`, true);
      const pathIssue = validateEvidencePackPath(path);
      if (pathIssue) throw new Error(`Invalid artifact path ${path}: ${pathIssue}.`);
      if (!path.startsWith("artifacts/")) throw new Error(`Embedded artifact path must start with artifacts/: ${path}.`);
      const canonical = path.toLowerCase();
      if (paths.has(canonical)) throw new Error(`Duplicate artifact path (Windows-canonical): ${path}.`);
      paths.add(canonical);
      if (typeof artifact.digest !== "string" || !SHA256_PATTERN.test(artifact.digest)) throw new Error(`artifacts[${index}].digest is invalid.`);
      const size = expectInteger(artifact.size, `artifacts[${index}].size`);
      if (size > MAX_ARTIFACT_SIZE_BYTES) throw new Error(`Artifact ${path} exceeds this browser tool's configured per-file limit.`);
      for (const field of ["content_type", "display_name", "description", "collected_at", "schema"] as const) if (artifact[field] !== undefined) expectString(artifact[field], `artifacts[${index}].${field}`);
      if (artifact.controls !== undefined && (!Array.isArray(artifact.controls) || !artifact.controls.every((entry) => typeof entry === "string"))) throw new Error(`artifacts[${index}].controls must be an array of strings.`);
    } else if (artifact.type === "reference") {
      hasOnlyKeys(artifact, ["type", "name", "uri", "access", "digest"], `artifacts[${index}]`);
      expectString(artifact.name, `artifacts[${index}].name`, true);
      const uri = expectString(artifact.uri, `artifacts[${index}].uri`, true);
      validateReferenceUri(uri);
      if (artifact.digest !== undefined && (typeof artifact.digest !== "string" || !SHA256_PATTERN.test(artifact.digest))) throw new Error(`artifacts[${index}].digest is invalid.`);
      if (artifact.access !== undefined && (!artifact.access || typeof artifact.access !== "object" || Array.isArray(artifact.access))) throw new Error(`artifacts[${index}].access must be an object.`);
    } else {
      throw new Error(`artifacts[${index}].type must be embedded or reference.`);
    }
  }

  if (manifest.provenance !== undefined && (!manifest.provenance || typeof manifest.provenance !== "object" || Array.isArray(manifest.provenance))) throw new Error("provenance must be an object.");
  for (const field of ["profiles", "overlays"] as const) {
    if (manifest[field] !== undefined) {
      const list = manifest[field];
      if (!Array.isArray(list)) throw new Error(`${field} must be an array.`);
      for (const [index, entry] of list.entries()) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${field}[${index}] must be an object.`);
        const ref = entry as Record<string, unknown>;
        hasOnlyKeys(ref, ["source", "digest"], `${field}[${index}]`);
        expectString(ref.source, `${field}[${index}].source`, true);
        if (ref.digest !== undefined && (typeof ref.digest !== "string" || !SHA256_PATTERN.test(ref.digest))) throw new Error(`${field}[${index}].digest is invalid.`);
      }
    }
  }
  return value as EvidencePackManifest;
}

export function validateEvidencePackManifestJSON(text: string): EvidencePackManifest {
  assertStrictJson(text);
  return validateManifest(JSON.parse(text) as unknown);
}

function safeFileName(value: string): string {
  let result = value.normalize("NFC")
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^\p{L}\p{N}._ -]/gu, "_")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/g, "");
  if (!result) result = "evidence-file";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(result)) result = `_${result}`;
  while (encoder.encode(result).length > 70) result = Array.from(result).slice(0, -1).join("");
  return result || "evidence-file";
}

function dosDateTime(date: Date): { date: number; time: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
  };
}

function makeZip(entries: ZipOutputEntry[], createdAt: Date): Uint8Array {
  if (entries.length > MAX_ZIP_ENTRIES) throw new Error("ZIP entry count exceeds this browser tool's limit.");
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  const stamp = dosDateTime(createdAt);
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    if (name.length > 0xffff) throw new Error("ZIP path is too long.");
    const local = new Uint8Array(30 + name.length);
    const localView = new DataView(local.buffer);
    write32(localView, 0, 0x04034b50);
    write16(localView, 4, 20);
    write16(localView, 6, 0x0800);
    write16(localView, 8, 0);
    write16(localView, 10, stamp.time);
    write16(localView, 12, stamp.date);
    write32(localView, 14, entry.crc);
    write32(localView, 18, entry.bytes.length);
    write32(localView, 22, entry.bytes.length);
    write16(localView, 26, name.length);
    write16(localView, 28, 0);
    local.set(name, 30);
    parts.push(local, entry.bytes);

    const header = new Uint8Array(46 + name.length);
    const view = new DataView(header.buffer);
    write32(view, 0, 0x02014b50);
    write16(view, 4, (3 << 8) | 20);
    write16(view, 6, 20);
    write16(view, 8, 0x0800);
    write16(view, 10, 0);
    write16(view, 12, stamp.time);
    write16(view, 14, stamp.date);
    write32(view, 16, entry.crc);
    write32(view, 20, entry.bytes.length);
    write32(view, 24, entry.bytes.length);
    write16(view, 28, name.length);
    write16(view, 30, 0);
    write16(view, 32, 0);
    write16(view, 34, 0);
    write16(view, 36, 0);
    const mode = entry.directory ? 0o040755 : 0o100644;
    write32(view, 38, ((mode << 16) | (entry.directory ? 0x10 : 0)) >>> 0);
    write32(view, 42, offset);
    header.set(name, 46);
    central.push(header);
    offset += local.length + entry.bytes.length;
  }

  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  if (offset > 0xffffffff || centralSize > 0xffffffff) throw new Error("ZIP64 is not supported by this browser-size profile.");
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  write32(endView, 0, 0x06054b50);
  write16(endView, 4, 0);
  write16(endView, 6, 0);
  write16(endView, 8, entries.length);
  write16(endView, 10, entries.length);
  write32(endView, 12, centralSize);
  write32(endView, 16, offset);
  write16(endView, 20, 0);

  const all = [...parts, ...central, end];
  const result = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let cursor = 0;
  for (const part of all) { result.set(part, cursor); cursor += part.length; }
  return result;
}

async function decompressEntry(method: number, compressed: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  if (method === 0) {
    if (compressed.length !== expectedSize) throw new Error("Stored ZIP entry size mismatch.");
    return compressed.slice();
  }
  if (method !== 8) throw new Error(`Unsupported ZIP compression method ${method}.`);
  if (typeof DecompressionStream === "undefined") throw new Error("This browser cannot safely decompress Deflate ZIP entries. Use a current browser.");
  const compressedCopy = new ArrayBuffer(compressed.byteLength);
  new Uint8Array(compressedCopy).set(compressed);
  const stream = new Blob([compressedCopy]).stream().pipeThrough(new DecompressionStream("deflate-raw" as CompressionFormat));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > MAX_PACK_SIZE_BYTES || total > expectedSize) {
        await reader.cancel();
        throw new Error("Decompressed ZIP entry exceeds declared or configured size.");
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total !== expectedSize) throw new Error("Deflate ZIP entry size does not match its central directory record.");
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

function rejectAmbiguousZipExtraFields(view: DataView, start: number, length: number): void {
  const end = start + length;
  if (start < 0 || end > view.byteLength) throw new Error("ZIP extra field exceeds archive bounds.");
  let cursor = start;
  while (cursor < end) {
    if (cursor + 4 > end) throw new Error("ZIP extra field header is truncated.");
    const fieldId = read16(view, cursor);
    const fieldLength = read16(view, cursor + 2);
    if (cursor + 4 + fieldLength > end) throw new Error("ZIP extra field length is invalid.");
    if (fieldId === 0x0001) throw new Error("ZIP64 extra fields are outside this browser-size profile.");
    if (fieldId === 0x7075) throw new Error("ZIP Unicode path extra fields are rejected to prevent filename ambiguity.");
    cursor += 4 + fieldLength;
  }
}

function descriptorEnd(
  view: DataView,
  start: number,
  centralOffset: number,
  expectedCrc: number,
  expectedCompressed: number,
  expectedUncompressed: number
): number {
  const matches = (offset: number) =>
    offset + 12 <= centralOffset &&
    read32(view, offset) === expectedCrc &&
    read32(view, offset + 4) === expectedCompressed &&
    read32(view, offset + 8) === expectedUncompressed;
  if (start + 16 <= centralOffset && read32(view, start) === 0x08074b50 && matches(start + 4)) {
    return start + 16;
  }
  if (matches(start)) return start + 12;
  throw new Error("ZIP data descriptor does not match the central directory.");
}

async function readZip(bytes: Uint8Array): Promise<Map<string, ZipInputEntry>> {
  if (bytes.length > MAX_PACK_SIZE_BYTES) throw new Error("Pack exceeds this browser tool's 100 MB file limit.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEnd = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= minEnd; offset -= 1) {
    if (read32(view, offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error("File is not a supported ZIP archive.");
  const disk = read16(view, eocd + 4);
  const centralDisk = read16(view, eocd + 6);
  const diskEntries = read16(view, eocd + 8);
  const count = read16(view, eocd + 10);
  const centralSize = read32(view, eocd + 12);
  const centralOffset = read32(view, eocd + 16);
  const commentLength = read16(view, eocd + 20);
  if (eocd + 22 + commentLength !== bytes.length || disk !== 0 || centralDisk !== 0 || diskEntries !== count) throw new Error("Multi-disk or malformed ZIP archives are not supported.");
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw new Error("ZIP64 archives exceed this browser-size profile.");
  if (count > MAX_ZIP_ENTRIES || centralOffset + centralSize > eocd) throw new Error("ZIP directory exceeds configured limits or is malformed.");

  const output = new Map<string, ZipInputEntry>();
  const exactPaths = new Set<string>();
  const canonicalPaths = new Set<string>();
  let cursor = centralOffset;
  let totalUncompressed = 0;
  const localRanges: Array<{ start: number; end: number; path: string }> = [];

  for (let index = 0; index < count; index += 1) {
    if (read32(view, cursor) !== 0x02014b50) throw new Error("ZIP central directory is malformed.");
    const madeBy = read16(view, cursor + 4);
    const flags = read16(view, cursor + 8);
    const method = read16(view, cursor + 10);
    const crc = read32(view, cursor + 16);
    const compressedSize = read32(view, cursor + 20);
    const uncompressedSize = read32(view, cursor + 24);
    const nameLength = read16(view, cursor + 28);
    const extraLength = read16(view, cursor + 30);
    const commentSize = read16(view, cursor + 32);
    const startDisk = read16(view, cursor + 34);
    const externalAttributes = read32(view, cursor + 38);
    const localOffset = read32(view, cursor + 42);
    const centralEnd = cursor + 46 + nameLength + extraLength + commentSize;
    if (centralEnd > eocd || startDisk !== 0) throw new Error("Malformed or multi-disk ZIP entry.");
    rejectAmbiguousZipExtraFields(view, cursor + 46 + nameLength, extraLength);
    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) throw new Error("Encrypted ZIP entries are not supported.");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw new Error("ZIP64 entry exceeds this browser-size profile.");

    let path: string;
    try { path = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)); }
    catch { throw new Error("ZIP contains a path that is not valid UTF-8."); }
    const isDirectory = path.endsWith("/");
    const pathIssue = validateEvidencePackPath(path, isDirectory);
    if (pathIssue) throw new Error(`Unsafe ZIP entry path: ${pathIssue}.`);
    if (exactPaths.has(path)) throw new Error(`Duplicate ZIP entry path: ${path}.`);
    exactPaths.add(path);
    const canonical = path.toLowerCase();
    if (canonicalPaths.has(canonical)) throw new Error(`ZIP has a cross-platform path collision: ${path}.`);
    canonicalPaths.add(canonical);
    if (path.startsWith("__MACOSX/") || path.split("/").some((segment) => segment.startsWith("._"))) throw new Error("AppleDouble metadata entries are not supported.");

    const os = madeBy >>> 8;
    const mode = externalAttributes >>> 16;
    const type = mode & 0xf000;
    if ((os === 3 || os === 19) && type !== 0 && type !== 0x8000 && type !== 0x4000) throw new Error("ZIP contains a symlink, device, or special file entry.");
    if ((os === 3 || os === 19) && type === 0x4000 && !isDirectory) throw new Error("ZIP directory attributes do not match its path.");
    if ((os === 3 || os === 19) && type === 0x8000 && isDirectory) throw new Error("ZIP file attributes do not match its path.");
    if (isDirectory && (compressedSize !== 0 || uncompressedSize !== 0)) throw new Error("ZIP directory entries must be empty.");
    if (uncompressedSize > MAX_ARTIFACT_SIZE_BYTES && !isDirectory) throw new Error("ZIP entry exceeds this browser tool's 50 MB per-artifact limit.");
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_PACK_SIZE_BYTES) throw new Error("ZIP exceeds this browser tool's 100 MB uncompressed pack limit.");
    if (!isDirectory && uncompressedSize > 0) {
      const ratio = compressedSize === 0 ? Infinity : uncompressedSize / compressedSize;
      if (ratio > MAX_COMPRESSION_RATIO) throw new Error("ZIP compression ratio exceeds the 100:1 safety limit.");
    }

    if (localOffset >= centralOffset || localOffset + 30 > centralOffset || read32(view, localOffset) !== 0x04034b50) {
      throw new Error("ZIP local entry header is malformed or overlaps the central directory.");
    }
    const localFlags = read16(view, localOffset + 6);
    const localMethod = read16(view, localOffset + 8);
    const localCrc = read32(view, localOffset + 14);
    const localCompressedSize = read32(view, localOffset + 18);
    const localUncompressedSize = read32(view, localOffset + 22);
    const localNameLength = read16(view, localOffset + 26);
    const localExtraLength = read16(view, localOffset + 28);
    if (localFlags !== flags || localMethod !== method) throw new Error("ZIP local and central entry headers do not agree.");
    rejectAmbiguousZipExtraFields(view, localOffset + 30 + localNameLength, localExtraLength);
    const localNameBytes = bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength);
    let localName: string;
    try { localName = decoder.decode(localNameBytes); } catch { throw new Error("ZIP local entry name is not valid UTF-8."); }
    if (localName !== path) throw new Error("ZIP local and central entry paths do not match.");
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataStart < localOffset + 30 || dataStart > centralOffset || dataEnd > centralOffset || dataEnd > bytes.length) {
      throw new Error("ZIP entry data is outside its allowed bounds.");
    }
    const hasDescriptor = (flags & 0x0008) !== 0;
    if (hasDescriptor) {
      const compatibleLocalValues =
        (localCrc === 0 || localCrc === crc) &&
        (localCompressedSize === 0 || localCompressedSize === compressedSize) &&
        (localUncompressedSize === 0 || localUncompressedSize === uncompressedSize);
      if (!compatibleLocalValues) throw new Error("ZIP local header conflicts with its data descriptor.");
    } else if (
      localCrc !== crc ||
      localCompressedSize !== compressedSize ||
      localUncompressedSize !== uncompressedSize
    ) {
      throw new Error("ZIP local sizes or CRC do not match the central directory.");
    }
    const compressed = bytes.subarray(dataStart, dataEnd);
    const content = isDirectory ? new Uint8Array() : await decompressEntry(method, compressed, uncompressedSize);
    if (crc32(content) !== crc) throw new Error(`ZIP CRC check failed for ${path}.`);
    const recordEnd = hasDescriptor
      ? descriptorEnd(view, dataEnd, centralOffset, crc, compressedSize, uncompressedSize)
      : dataEnd;
    localRanges.push({ start: localOffset, end: recordEnd, path });

    output.set(path, { path, bytes: content, directory: isDirectory, compressedSize, uncompressedSize, compressionMethod: method, crc });
    cursor = centralEnd;
  }
  if (cursor !== centralOffset + centralSize) throw new Error("ZIP central directory length is inconsistent.");
  localRanges.sort((a, b) => a.start - b.start);
  for (let index = 1; index < localRanges.length; index += 1) {
    const previous = localRanges[index - 1]!;
    const current = localRanges[index]!;
    if (current.start < previous.end) {
      throw new Error(`ZIP local entry regions overlap: ${previous.path} and ${current.path}.`);
    }
  }
  return output;
}

function validateArchiveLayout(entries: Map<string, ZipInputEntry>): { manifest: ZipInputEntry; artifactFiles: Map<string, ZipInputEntry>; attestations: string[] } {
  const manifest = entries.get("manifest.json");
  if (!manifest || manifest.directory) throw new Error("Evidence Pack is missing a root manifest.json file.");
  let artifactsFolderPresent = false;
  const artifactFiles = new Map<string, ZipInputEntry>();
  const attestations: string[] = [];
  for (const [path, entry] of entries) {
    if (path === "manifest.json") continue;
    if (path === "artifacts/" && entry.directory) { artifactsFolderPresent = true; continue; }
    if (path.startsWith("artifacts/")) {
      if (entry.directory) { artifactsFolderPresent = true; continue; }
      artifactsFolderPresent = true;
      artifactFiles.set(path, entry);
      continue;
    }
    if (path === "attestations/" && entry.directory) continue;
    if (path.startsWith("attestations/")) {
      if (entry.directory || path.slice("attestations/".length).includes("/") || !ATTESTATION_NAME_PATTERN.test(path)) {
        throw new Error("Attestations must be direct children of attestations/ named {identity-hash}.sigstore.json.");
      }
      attestations.push(path);
      continue;
    }
    throw new Error(`Unsupported top-level ZIP entry: ${path}.`);
  }
  if (!artifactsFolderPresent) throw new Error("Evidence Pack is missing its required artifacts/ area.");
  return { manifest, artifactFiles, attestations };
}

export async function createEvidencePack(
  selectedFiles: Array<{ name: string; size: number; type: string; arrayBuffer(): Promise<ArrayBuffer> }>,
  metadata: EvidencePackMetadata,
  createdAt = new Date()
): Promise<CreatedEvidencePack> {
  const noteLines = [
    metadata.title.trim() ? `Title: ${metadata.title.trim()}` : "",
    metadata.subject.trim() ? `Subject/reference: ${metadata.subject.trim()}` : "",
    metadata.description.trim() ? `Creator-supplied context (not independently verified):\n${metadata.description.trim()}` : "",
  ].filter(Boolean);
  const noteBytes = noteLines.length
    ? encoder.encode(noteLines.join("\n\n") + "\n\nThe statements in this note were supplied by the pack creator. This tool does not verify their truth.\n")
    : null;
  const contextNote = noteBytes ? [{
    name: "context-note.txt",
    size: noteBytes.length,
    type: "text/plain; charset=utf-8",
    arrayBuffer: async () => {
      const copy = new ArrayBuffer(noteBytes.length);
      new Uint8Array(copy).set(noteBytes);
      return copy;
    },
  }] : [];
  const allFiles = [...contextNote, ...selectedFiles];
  if (allFiles.length === 0) throw new Error("Add evidence files or a context note.");
  if (allFiles.length > MAX_ARTIFACT_COUNT) throw new Error(`Choose no more than ${MAX_ARTIFACT_COUNT - contextNote.length} evidence files.`);
  let totalBytes = 0;
  const artifacts: EvidencePackArtifact[] = [];
  const zipEntries: ZipOutputEntry[] = [];
  const names = new Set<string>();

  for (const [index, file] of allFiles.entries()) {
    if (file.size > MAX_ARTIFACT_SIZE_BYTES) throw new Error(`${file.name} exceeds the 50 MB per-file limit.`);
    totalBytes += file.size;
    if (totalBytes > MAX_PACK_SIZE_BYTES) throw new Error("Selected evidence exceeds the 100 MB pack limit.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== file.size) throw new Error(`File size changed while reading ${file.name}.`);
    const displayName = file.name.slice(0, 255);
    const safeName = safeFileName(file.name);
    const path = `artifacts/${String(index + 1).padStart(4, "0")}-${safeName}`;
    const canonical = path.toLowerCase();
    if (names.has(canonical)) throw new Error(`Two selected filenames collide on Windows: ${file.name}.`);
    names.add(canonical);
    const digest = `sha256:${await sha256(bytes)}`;
    artifacts.push({ type: "embedded", path, digest, size: bytes.length, content_type: file.type || "application/octet-stream", display_name: displayName });
    zipEntries.push({ path, bytes, crc: crc32(bytes), directory: false });
  }

  const packDigest = await computeEvidencePackDigest(artifacts);
  const generatedAt = createdAt.toISOString().replace(/\.\d{3}Z$/, "Z");
  const manifest: EvidencePackManifest = {
    spec_version: "1.0",
    stream: `local/${crypto.randomUUID()}`,
    generated_at: generatedAt,
    pack_digest: packDigest,
    sources: [],
    artifacts,
  };
  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2) + "\n");
  const zip: ZipOutputEntry[] = [
    { path: "manifest.json", bytes: manifestBytes, crc: crc32(manifestBytes), directory: false },
    { path: "artifacts/", bytes: new Uint8Array(), crc: 0, directory: true },
    ...zipEntries,
  ];
  const zipBytes = makeZip(zip, createdAt);
  if (zipBytes.length > MAX_PACK_SIZE_BYTES) throw new Error("Resulting Evidence Pack exceeds the 100 MB file limit.");
  return { blob: new Blob([new Uint8Array(zipBytes)], { type: "application/zip" }), manifest, packDigest, artifactCount: artifacts.length, byteLength: zipBytes.length };
}

export async function verifyEvidencePack(
  input: ArrayBuffer | Uint8Array,
  filename = "evidence.epack",
  expectedPackDigest = ""
): Promise<EvidencePackVerification> {
  const issues: string[] = [];
  const warnings: string[] = [
    "Level 1 integrity does not authenticate the publisher, prove when the pack was created, or establish that its claims are true.",
    "A publisher can replace both artifacts and the unsigned manifest. Compare pack_digest through a separate trusted channel when you need to detect replacement.",
  ];
  if (!filename.toLowerCase().endsWith(".epack")) throw new Error("Evidence Pack files must use the .epack extension.");
  const bytes = input instanceof Uint8Array ? new Uint8Array(input) : new Uint8Array(input);
  const entries = await readZip(bytes);
  const layout = validateArchiveLayout(entries);
  let manifest: EvidencePackManifest;
  try {
    const text = decoder.decode(layout.manifest.bytes);
    manifest = validateEvidencePackManifestJSON(text);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Could not parse the Evidence Pack manifest.");
  }

  const expectedArtifacts = new Set<string>();
  for (const artifact of manifest.artifacts) {
    if (artifact.type !== "embedded") continue;
    const path = artifact.path!;
    expectedArtifacts.add(path);
    const entry = layout.artifactFiles.get(path);
    if (!entry) { issues.push(`Missing embedded artifact: ${path}`); continue; }
    if (entry.bytes.length !== artifact.size) { issues.push(`Size mismatch: ${path}`); continue; }
    const computed = `sha256:${await sha256(entry.bytes)}`;
    if (computed !== artifact.digest) issues.push(`SHA-256 mismatch: ${path}`);
  }
  for (const path of layout.artifactFiles.keys()) if (!expectedArtifacts.has(path)) issues.push(`Unlisted artifact in ZIP: ${path}`);

  const computedPackDigest = await computeEvidencePackDigest(manifest.artifacts);
  if (computedPackDigest !== manifest.pack_digest) issues.push("pack_digest does not match the canonical artifact list.");
  const expected = expectedPackDigest.trim().toLowerCase();
  let externallyPinnedDigest: EvidencePackVerification["externallyPinnedDigest"] = "NOT_PROVIDED";
  if (expected) {
    const normalized = expected.startsWith("sha256:") ? expected : `sha256:${expected}`;
    externallyPinnedDigest = normalized === computedPackDigest ? "MATCH" : "MISMATCH";
    if (externallyPinnedDigest === "MISMATCH") issues.push("The pack digest does not match the reference supplied separately.");
  }
  if (layout.attestations.length > 0) warnings.push("Sigstore attestation files are present but are NOT verified by this browser tool. Use the official epack verifier with an explicit expected signer identity for Level 2 verification.");

  return {
    status: issues.length === 0 ? "VALID" : "INVALID",
    conformanceClaim: "NOT_CLAIMED",
    packDigest: computedPackDigest,
    externallyPinnedDigest,
    artifactCount: expectedArtifacts.size,
    attestationCount: layout.attestations.length,
    attestationStatus: layout.attestations.length ? "PRESENT_NOT_VERIFIED" : "NOT_PRESENT",
    issues,
    warnings,
  };
}
