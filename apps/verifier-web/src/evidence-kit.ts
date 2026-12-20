export const EVIDENCE_KIT_SCHEMA = "org.authichain.open-product-evidence-kit/v1";
export const MAX_EVIDENCE_FILES = 50;
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

export interface EvidenceFile {
  name: string;
  size: number;
  type: string;
  lastModified?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface EvidenceDetails {
  title: string;
  subject: string;
  claim: string;
  source: string;
}

export interface EvidenceManifestFile {
  archivePath: string;
  fileName: string;
  sizeBytes: number;
  mediaType: string;
  lastModified?: string;
  sha256: string;
}

export interface EvidenceManifest {
  schema: typeof EVIDENCE_KIT_SCHEMA;
  createdAt: string;
  title: string;
  subject: string;
  claim: string;
  source: string;
  limitations: string[];
  files: EvidenceManifestFile[];
}

export interface EvidenceSigningIdentity {
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
  fingerprint: string;
  privateKeyFile: string;
}

export interface EvidenceSignatureRecord {
  schema: "org.authichain.open-evidence-envelope/signature/v1";
  algorithm: "Ed25519";
  signerPublicKeyRawBase64: string;
  signerFingerprint: string;
  manifestSha256: string;
  signatureBase64: string;
}

export interface CreatedEvidenceKit {
  blob: Blob;
  manifest: EvidenceManifest;
  bundleSha256: string;
  signerFingerprint: string;
}

export interface EvidenceVerification {
  status: "MATCH" | "MISMATCH";
  signatureStatus:
    | "VALID_TRUSTED_KEY"
    | "VALID_UNPINNED_KEY"
    | "KEY_FINGERPRINT_MISMATCH"
    | "INVALID_SIGNATURE"
    | "UNSIGNED";
  signerFingerprint?: string;
  bundleSha256: string;
  fileCount: number;
  issues: string[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function cleanText(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

function safeFileName(value: string): string {
  const cleaned = value
    .normalize("NFKC")
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\.\./g, "_")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 100);
  return cleaned || "evidence-file";
}

const SIGNING_KEY_SCHEMA = "org.authichain.open-evidence-envelope/signing-key/v1";
const SIGNATURE_SCHEMA = "org.authichain.open-evidence-envelope/signature/v1";

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (typeof encoded !== "string") throw new Error("Cannot canonicalize this value.");
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Invalid base64 key or signature data.");
  }
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function formatKeyFingerprint(fingerprint: string): string {
  return fingerprint.toLowerCase().match(/.{1,4}/g)?.join(":") ?? fingerprint;
}

export async function createEvidenceSigningIdentity(): Promise<EvidenceSigningIdentity> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("This browser does not provide secure Web Crypto.");
  }
  let pair: CryptoKeyPair;
  try {
    pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  } catch {
    throw new Error("This browser does not support Ed25519 signing. Use a current browser over HTTPS; no weaker fallback is enabled.");
  }
  const publicKeyRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateKeyPkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const fingerprint = await sha256(publicKeyRaw);
  const privateKeyFile = JSON.stringify({
    schema: SIGNING_KEY_SCHEMA,
    algorithm: "Ed25519",
    privateKeyPkcs8Base64: encodeBase64(privateKeyPkcs8),
    publicKeyRawBase64: encodeBase64(publicKeyRaw),
    fingerprint,
    warning: "SECRET: this unencrypted file controls this signing identity. Never share it or upload it. Store it in an encrypted password manager or offline secure storage.",
  }, null, 2) + "\n";
  return { privateKey: pair.privateKey, publicKeyRaw, fingerprint, privateKeyFile };
}

export async function importEvidenceSigningIdentity(json: string): Promise<EvidenceSigningIdentity> {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new Error("The signing-key file is not valid JSON.");
  }
  if (
    record.schema !== SIGNING_KEY_SCHEMA ||
    record.algorithm !== "Ed25519" ||
    typeof record.privateKeyPkcs8Base64 !== "string" ||
    typeof record.publicKeyRawBase64 !== "string" ||
    typeof record.fingerprint !== "string"
  ) {
    throw new Error("This is not a supported Open Evidence Envelope signing-key file.");
  }
  const publicKeyRaw = decodeBase64(record.publicKeyRawBase64);
  if (publicKeyRaw.length !== 32) throw new Error("The Ed25519 public key must be 32 bytes.");
  const fingerprint = await sha256(publicKeyRaw);
  if (fingerprint !== record.fingerprint) throw new Error("The signing-key fingerprint does not match its public key.");
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    decodeBase64(record.privateKeyPkcs8Base64),
    { name: "Ed25519" },
    true,
    ["sign"]
  );
  const publicKey = await crypto.subtle.importKey("raw", publicKeyRaw, { name: "Ed25519" }, true, ["verify"]);
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, challenge);
  const paired = await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, challenge);
  if (!paired) throw new Error("The private and public keys do not form a valid pair.");
  return { privateKey, publicKeyRaw, fingerprint, privateKeyFile: json };
}

async function signManifest(
  manifest: EvidenceManifest,
  identity: EvidenceSigningIdentity
): Promise<EvidenceSignatureRecord> {
  const bytes = encoder.encode(canonicalJson(manifest));
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, identity.privateKey, bytes);
  return {
    schema: SIGNATURE_SCHEMA,
    algorithm: "Ed25519",
    signerPublicKeyRawBase64: encodeBase64(identity.publicKeyRaw),
    signerFingerprint: identity.fingerprint,
    manifestSha256: await sha256(bytes),
    signatureBase64: encodeBase64(new Uint8Array(signature)),
  };
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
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
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function write16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true);
}

function write32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

function dosDateTime(date: Date): { date: number; time: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    date:
      ((year - 1980) << 9) |
      ((date.getMonth() + 1) << 5) |
      date.getDate(),
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
  };
}

interface ZipEntry {
  path: string;
  bytes: Uint8Array;
  crc: number;
}

function makeZip(entries: ZipEntry[], createdAt: Date): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const timestamp = dosDateTime(createdAt);
  let localOffset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    const local = new Uint8Array(30 + name.length);
    const localView = new DataView(local.buffer);
    write32(localView, 0, 0x04034b50);
    write16(localView, 4, 20);
    write16(localView, 6, 0x0800);
    write16(localView, 8, 0);
    write16(localView, 10, timestamp.time);
    write16(localView, 12, timestamp.date);
    write32(localView, 14, entry.crc);
    write32(localView, 18, entry.bytes.length);
    write32(localView, 22, entry.bytes.length);
    write16(localView, 26, name.length);
    write16(localView, 28, 0);
    local.set(name, 30);
    localParts.push(local, entry.bytes);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    write32(centralView, 0, 0x02014b50);
    write16(centralView, 4, 20);
    write16(centralView, 6, 20);
    write16(centralView, 8, 0x0800);
    write16(centralView, 10, 0);
    write16(centralView, 12, timestamp.time);
    write16(centralView, 14, timestamp.date);
    write32(centralView, 16, entry.crc);
    write32(centralView, 20, entry.bytes.length);
    write32(centralView, 24, entry.bytes.length);
    write16(centralView, 28, name.length);
    write16(centralView, 30, 0);
    write16(centralView, 32, 0);
    write16(centralView, 34, 0);
    write16(centralView, 36, 0);
    write32(centralView, 38, 0);
    write32(centralView, 42, localOffset);
    central.set(name, 46);
    centralParts.push(central);
    localOffset += local.length + entry.bytes.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  write32(endView, 0, 0x06054b50);
  write16(endView, 4, 0);
  write16(endView, 6, 0);
  write16(endView, 8, entries.length);
  write16(endView, 10, entries.length);
  write32(endView, 12, centralSize);
  write32(endView, 16, localOffset);
  write16(endView, 20, 0);

  const all = [...localParts, ...centralParts, end];
  const result = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of all) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export async function createEvidenceKit(
  selectedFiles: EvidenceFile[],
  details: EvidenceDetails,
  identity: EvidenceSigningIdentity,
  createdAt = new Date()
): Promise<CreatedEvidenceKit> {
  if (selectedFiles.length === 0) {
    throw new Error("Choose at least one evidence file.");
  }
  if (selectedFiles.length > MAX_EVIDENCE_FILES) {
    throw new Error(`Choose no more than ${MAX_EVIDENCE_FILES} files.`);
  }

  const totalSize = selectedFiles.reduce((sum, file) => sum + file.size, 0);
  if (totalSize > MAX_TOTAL_BYTES) {
    throw new Error("The selected files exceed the 100 MB kit limit.");
  }

  const manifestFiles: EvidenceManifestFile[] = [];
  const zipEntries: ZipEntry[] = [];

  for (const [index, file] of selectedFiles.entries()) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== file.size) {
      throw new Error(`The file size changed while reading ${file.name}.`);
    }
    const archivePath = `evidence/${String(index + 1).padStart(4, "0")}-${safeFileName(file.name)}`;
    manifestFiles.push({
      archivePath,
      fileName: file.name.slice(0, 255),
      sizeBytes: bytes.length,
      mediaType: file.type || "application/octet-stream",
      ...(file.lastModified
        ? { lastModified: new Date(file.lastModified).toISOString() }
        : {}),
      sha256: await sha256(bytes),
    });
    zipEntries.push({ path: archivePath, bytes, crc: crc32(bytes) });
  }

  const manifest: EvidenceManifest = {
    schema: EVIDENCE_KIT_SCHEMA,
    createdAt: createdAt.toISOString(),
    title: cleanText(details.title, 160) || "Product evidence",
    subject: cleanText(details.subject, 500),
    claim: cleanText(details.claim, 2000),
    source: cleanText(details.source, 500),
    limitations: [
      "A matching hash shows that the file bytes match this manifest. It does not prove who created the file or when.",
      "A signature or hash does not prove that a statement is true, that a product is genuine, or that a physical item matches a record.",
      "This kit is not an independent appraisal, certification, legal opinion, or regulatory compliance decision.",
      "A signature proves control of its private key, not the truth of any statement.",
    ],
    files: manifestFiles,
  };

  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2) + "\n");
  const signatureRecord = await signManifest(manifest, identity);
  const signatureBytes = encoder.encode(JSON.stringify(signatureRecord, null, 2) + "\n");
  const readmeBytes = encoder.encode(
    [
      "OPEN EVIDENCE ENVELOPE",
      "",
      "This kit contains original files, a SHA-256 manifest and an Ed25519 signature.",
      "The signature verifies against the public key included in manifest.sig.json.",
      "A valid signature proves the holder of that private key signed this manifest.",
      "It does NOT identify the signer unless you independently trust the key fingerprint.",
      "Share the signer fingerprint through a separate trusted channel and compare it",
      "with the fingerprint shown by the verifier. A self-included key is not a trust anchor.",
      "",
      "A matching file hash proves byte-for-byte integrity relative to the signed manifest.",
      "It does not prove authorship of source files, truth of statements, product authenticity,",
      "physical identity, legal compliance, or when a file was created.",
      "",
      "The manifest's createdAt is the creator's computer clock, not a trusted timestamp.",
      "The browser tool is designed to process the files locally; do not use it for secret",
      "material unless you have independently inspected and trust the application code.",
      "",
    ].join("\n")
  );
  const signatureEntryBytes = signatureBytes;

  const allEntries: ZipEntry[] = [
    { path: "manifest.json", bytes: manifestBytes, crc: crc32(manifestBytes) },
    { path: "manifest.sig.json", bytes: signatureEntryBytes, crc: crc32(signatureEntryBytes) },
    { path: "README.txt", bytes: readmeBytes, crc: crc32(readmeBytes) },
    ...zipEntries,
  ];
  const zipBytes = makeZip(allEntries, createdAt);
  return {
    blob: new Blob([zipBytes], { type: "application/zip" }),
    manifest,
    bundleSha256: await sha256(zipBytes),
    signerFingerprint: identity.fingerprint,
  };
}

interface ParsedZipEntry {
  path: string;
  bytes: Uint8Array;
  crc: number;
}

function readZipEntries(bytes: Uint8Array): Map<string, ParsedZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEnd = Math.max(0, bytes.length - 65_557);
  let endOffset = -1;

  for (let offset = bytes.length - 22; offset >= minEnd; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) throw new Error("This is not a supported evidence kit ZIP.");

  const diskNumber = view.getUint16(endOffset + 4, true);
  const centralDisk = view.getUint16(endOffset + 6, true);
  const entriesOnDisk = view.getUint16(endOffset + 8, true);
  const entryCount = view.getUint16(endOffset + 10, true);
  const centralSize = view.getUint32(endOffset + 12, true);
  const centralOffset = view.getUint32(endOffset + 16, true);

  if (
    diskNumber !== 0 ||
    centralDisk !== 0 ||
    entriesOnDisk !== entryCount ||
    entryCount > MAX_EVIDENCE_FILES + 3 ||
    centralOffset + centralSize > endOffset
  ) {
    throw new Error("The evidence kit ZIP structure is unsupported.");
  }

  const entries = new Map<string, ParsedZipEntry>();
  let cursor = centralOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("The evidence kit ZIP directory is malformed.");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const entryEnd = cursor + 46 + nameLength + extraLength + commentLength;

    if (entryEnd > bytes.length || (flags & 1) !== 0 || method !== 0) {
      throw new Error("Encrypted or compressed ZIP entries are not supported.");
    }
    const path = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (!path || path.startsWith("/") || path.includes("..") || entries.has(path)) {
      throw new Error("The evidence kit contains an unsafe or duplicate path.");
    }
    if (
      localOffset + 30 > bytes.length ||
      view.getUint32(localOffset, true) !== 0x04034b50
    ) {
      throw new Error("The evidence kit ZIP entry header is malformed.");
    }

    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + compressedSize;
    if (
      dataEnd > centralOffset ||
      compressedSize !== uncompressedSize ||
      dataEnd > bytes.length
    ) {
      throw new Error("The evidence kit ZIP entry has an invalid size.");
    }

    const data = bytes.slice(dataOffset, dataEnd);
    if (crc32(data) !== expectedCrc) {
      throw new Error(`ZIP checksum failed for ${path}.`);
    }
    entries.set(path, { path, bytes: data, crc: expectedCrc });
    cursor = entryEnd;
  }

  if (cursor !== centralOffset + centralSize) {
    throw new Error("The evidence kit ZIP directory size is inconsistent.");
  }
  return entries;
}

export async function verifyEvidenceKit(
  input: ArrayBuffer | Uint8Array,
  trustedFingerprint?: string
): Promise<EvidenceVerification> {
  const bytes =
    input instanceof Uint8Array ? new Uint8Array(input) : new Uint8Array(input);
  const bundleSha256 = await sha256(bytes);
  const entries = readZipEntries(bytes);
  const manifestEntry = entries.get("manifest.json");
  if (!manifestEntry) throw new Error("This ZIP does not contain manifest.json.");

  let manifest: EvidenceManifest;
  try {
    manifest = JSON.parse(decoder.decode(manifestEntry.bytes)) as EvidenceManifest;
  } catch {
    throw new Error("The evidence kit manifest is not valid JSON.");
  }
  if (
    manifest.schema !== EVIDENCE_KIT_SCHEMA ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > MAX_EVIDENCE_FILES
  ) {
    throw new Error("The evidence kit manifest has an unsupported schema.");
  }

  const issues: string[] = [];
  const expectedPaths = new Set<string>();

  for (const item of manifest.files) {
    if (
      !item ||
      typeof item.archivePath !== "string" ||
      !item.archivePath.startsWith("evidence/") ||
      typeof item.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(item.sha256) ||
      !Number.isSafeInteger(item.sizeBytes) ||
      item.sizeBytes < 0
    ) {
      issues.push("The manifest contains a malformed file entry.");
      continue;
    }

    expectedPaths.add(item.archivePath);
    const entry = entries.get(item.archivePath);
    if (!entry) {
      issues.push(`Missing file: ${item.fileName || item.archivePath}`);
      continue;
    }
    if (entry.bytes.length !== item.sizeBytes) {
      issues.push(`Size mismatch: ${item.fileName || item.archivePath}`);
      continue;
    }
    if ((await sha256(entry.bytes)) !== item.sha256) {
      issues.push(`SHA-256 mismatch: ${item.fileName || item.archivePath}`);
    }
  }

  for (const path of entries.keys()) {
    if (path.startsWith("evidence/") && !expectedPaths.has(path)) {
      issues.push(`Unlisted evidence file: ${path}`);
    }
  }

  let signatureStatus: EvidenceVerification["signatureStatus"] = "UNSIGNED";
  let signerFingerprint: string | undefined;
  const signatureEntry = entries.get("manifest.sig.json");
  if (signatureEntry) {
    try {
      const signatureRecord = JSON.parse(decoder.decode(signatureEntry.bytes)) as EvidenceSignatureRecord;
      if (
        signatureRecord.schema !== SIGNATURE_SCHEMA ||
        signatureRecord.algorithm !== "Ed25519" ||
        typeof signatureRecord.signerPublicKeyRawBase64 !== "string" ||
        typeof signatureRecord.signerFingerprint !== "string" ||
        typeof signatureRecord.manifestSha256 !== "string" ||
        typeof signatureRecord.signatureBase64 !== "string"
      ) throw new Error("Malformed signature record.");
      const publicKeyRaw = decodeBase64(signatureRecord.signerPublicKeyRawBase64);
      if (publicKeyRaw.length !== 32) throw new Error("Malformed Ed25519 public key.");
      signerFingerprint = await sha256(publicKeyRaw);
      const manifestBytes = encoder.encode(canonicalJson(manifest));
      const manifestDigest = await sha256(manifestBytes);
      if (
        signerFingerprint !== signatureRecord.signerFingerprint ||
        manifestDigest !== signatureRecord.manifestSha256
      ) {
        signatureStatus = "INVALID_SIGNATURE";
      } else {
        const publicKey = await crypto.subtle.importKey(
          "raw", publicKeyRaw, { name: "Ed25519" }, false, ["verify"]
        );
        const valid = await crypto.subtle.verify(
          { name: "Ed25519" }, publicKey,
          decodeBase64(signatureRecord.signatureBase64), manifestBytes
        );
        if (!valid) signatureStatus = "INVALID_SIGNATURE";
        else if (trustedFingerprint) {
          const normalizedTrusted = trustedFingerprint.toLowerCase().replace(/[^a-f0-9]/g, "");
          signatureStatus = normalizedTrusted === signerFingerprint
            ? "VALID_TRUSTED_KEY"
            : "KEY_FINGERPRINT_MISMATCH";
        } else signatureStatus = "VALID_UNPINNED_KEY";
      }
    } catch {
      signatureStatus = "INVALID_SIGNATURE";
    }
  }

  return {
    status: issues.length === 0 ? "MATCH" : "MISMATCH",
    signatureStatus,
    ...(signerFingerprint ? { signerFingerprint } : {}),
    bundleSha256,
    fileCount: manifest.files.length,
    issues,
  };
}
