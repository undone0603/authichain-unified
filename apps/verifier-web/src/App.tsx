import { useState, type ChangeEvent } from "react";
import {
  createEvidenceKit,
  createEvidenceSigningIdentity,
  formatKeyFingerprint,
  importEvidenceSigningIdentity,
  verifyEvidenceKit,
  type EvidenceSigningIdentity,
  type EvidenceVerification,
} from "./evidence-kit";

type Mode = "create" | "verify";

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function downloadText(value: string, filename: string, type = "application/json"): void {
  downloadBlob(new Blob([value], { type }), filename);
}

function normalizeFingerprint(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-f0-9]/g, "");
}

const panel: React.CSSProperties = {
  border: "1px solid #d8dee8",
  borderRadius: 14,
  padding: 20,
  background: "#fff",
};
const field: React.CSSProperties = {
  display: "grid",
  gap: 6,
  marginBottom: 14,
};
const input: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  border: "1px solid #aab4c3",
  borderRadius: 8,
  padding: "10px 12px",
  font: "inherit",
};
const primaryButton: React.CSSProperties = {
  border: 0,
  borderRadius: 8,
  background: "#142c45",
  color: "#fff",
  padding: "11px 16px",
  font: "inherit",
  fontWeight: 650,
  cursor: "pointer",
};
const secondaryButton: React.CSSProperties = {
  border: "1px solid #8796a9",
  borderRadius: 8,
  background: "#fff",
  color: "#142c45",
  padding: "10px 14px",
  font: "inherit",
  cursor: "pointer",
};

export default function App() {
  const [mode, setMode] = useState<Mode>("create");
  const [files, setFiles] = useState<File[]>([]);
  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState("");
  const [claim, setClaim] = useState("");
  const [source, setSource] = useState("");
  const [identity, setIdentity] = useState<EvidenceSigningIdentity | null>(null);
  const [importKeyMessage, setImportKeyMessage] = useState("");
  const [signing, setSigning] = useState(false);
  const [createdFingerprint, setCreatedFingerprint] = useState("");
  const [createError, setCreateError] = useState("");
  const [verifyFile, setVerifyFile] = useState<File | null>(null);
  const [trustedFingerprint, setTrustedFingerprint] = useState("");
  const [verification, setVerification] = useState<EvidenceVerification | null>(null);
  const [verifyError, setVerifyError] = useState("");
  const [checking, setChecking] = useState(false);

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    setFiles(Array.from(event.target.files ?? []));
    setCreateError("");
  };

  const createKey = async () => {
    setImportKeyMessage("");
    setCreateError("");
    try {
      const next = await createEvidenceSigningIdentity();
      setIdentity(next);
      setImportKeyMessage("New Ed25519 key created in this browser. Download the private-key backup before closing this page.");
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Could not create a signing key.");
    }
  };

  const importKey = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportKeyMessage("");
    setCreateError("");
    try {
      const imported = await importEvidenceSigningIdentity(await file.text());
      setIdentity(imported);
      setImportKeyMessage("Signing key loaded and public/private pair checked in this browser.");
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Could not import this key.");
    } finally {
      event.target.value = "";
    }
  };

  const createPacket = async () => {
    setCreateError("");
    setCreatedFingerprint("");
    if (!identity) {
      setCreateError("Create a new signing key or import your existing key first.");
      return;
    }
    if (!files.length) {
      setCreateError("Choose at least one evidence file.");
      return;
    }
    setSigning(true);
    try {
      const result = await createEvidenceKit(
        files,
        { title, subject, claim, source },
        identity
      );
      downloadBlob(result.blob, "open-evidence-envelope.zip");
      setCreatedFingerprint(result.signerFingerprint);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Could not create the evidence envelope.");
    } finally {
      setSigning(false);
    }
  };

  const verifyPacket = async () => {
    setVerifyError("");
    setVerification(null);
    if (!verifyFile) {
      setVerifyError("Choose an evidence-envelope ZIP to check.");
      return;
    }
    const pin = normalizeFingerprint(trustedFingerprint);
    if (trustedFingerprint.trim() && pin.length !== 64) {
      setVerifyError("A trusted SHA-256 fingerprint must contain 64 hexadecimal characters.");
      return;
    }
    setChecking(true);
    try {
      const result = await verifyEvidenceKit(
        await verifyFile.arrayBuffer(),
        pin || undefined
      );
      setVerification(result);
    } catch (error) {
      setVerifyError(error instanceof Error ? error.message : "Could not verify this evidence envelope.");
    } finally {
      setChecking(false);
    }
  };

  const fingerprint = identity?.fingerprint ?? createdFingerprint;
  const fingerprintText = [
    "Open Evidence Envelope signer fingerprint (SHA-256 of Ed25519 public key)",
    fingerprint ? formatKeyFingerprint(fingerprint) : "",
    "",
    "Give this fingerprint to the recipient through a separate trusted channel.",
    "Do not send only the ZIP and assume the included key is trusted.",
    "",
  ].join("\n");

  const signatureLabel = (value: EvidenceVerification["signatureStatus"]) => {
    switch (value) {
      case "VALID_TRUSTED_KEY": return "Signature valid; signer fingerprint matches your trusted reference.";
      case "VALID_UNPINNED_KEY": return "Signature valid for the included key, but signer is not independently trusted.";
      case "KEY_FINGERPRINT_MISMATCH": return "Signature valid for the included key, but its fingerprint does not match your trusted reference.";
      case "INVALID_SIGNATURE": return "Signature invalid. The signed manifest or signature has been altered or is malformed.";
      case "UNSIGNED": return "No detached signature found. File hashes alone do not protect the manifest from replacement.";
    }
  };

  return (
    <main style={{ minHeight: "100vh", background: "#f3f6fa", color: "#142c45", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ maxWidth: 920, margin: "0 auto", padding: "28px 18px 60px" }}>
        <header style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, letterSpacing: "0.14em", textTransform: "uppercase", fontWeight: 750, color: "#53667e" }}>A free public utility</div>
          <h1 style={{ fontSize: "clamp(32px, 6vw, 48px)", lineHeight: 1.06, margin: "8px 0 12px" }}>Open Evidence Envelope</h1>
          <p style={{ fontSize: 18, maxWidth: 720, lineHeight: 1.55, margin: 0 }}>
            Package evidence, sign its manifest with a key you control, and let anyone check the files independently. No account, payment, blockchain, or evidence upload required.
          </p>
        </header>

        <section style={{ ...panel, marginBottom: 18, background: "#fffaf0", borderColor: "#e7d7af" }} aria-label="Important limits">
          <strong>Integrity is not truth.</strong>
          <p style={{ margin: "7px 0 0", lineHeight: 1.55 }}>
            A matching hash shows that file bytes match a signed manifest. A valid signature shows that the holder of a private key signed that manifest. Neither proves that a statement is true, identifies a person without a separately trusted key, or proves that a physical item matches a record.
          </p>
        </section>

        <nav style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }} aria-label="Evidence envelope actions">
          <button type="button" onClick={() => setMode("create")} aria-pressed={mode === "create"} style={{ ...secondaryButton, ...(mode === "create" ? { background: "#142c45", color: "#fff" } : {}) }}>Create an envelope</button>
          <button type="button" onClick={() => setMode("verify")} aria-pressed={mode === "verify"} style={{ ...secondaryButton, ...(mode === "verify" ? { background: "#142c45", color: "#fff" } : {}) }}>Check an envelope</button>
        </nav>

        {mode === "create" ? (
          <section style={panel}>
            <h2 style={{ fontSize: 23, marginTop: 0 }}>Create a signed evidence envelope</h2>
            <p style={{ lineHeight: 1.55, color: "#45576e" }}>
              Files are read in this browser to calculate SHA-256 hashes. They are placed in a ZIP with a manifest and detached Ed25519 signature.
            </p>

            <div style={{ ...field, padding: 14, background: "#f7f9fc", borderRadius: 10 }}>
              <strong>1. Choose your signing identity</strong>
              <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>
                Your private key stays in this page's memory while you work. Export and protect its backup. Anyone with the private-key file can sign as this key.
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button type="button" style={secondaryButton} onClick={createKey}>Create a new Ed25519 key</button>
                <label style={{ ...secondaryButton, display: "inline-flex", alignItems: "center", gap: 8 }}>
                  Import existing key
                  <input type="file" accept="application/json,.json" onChange={importKey} style={{ maxWidth: 180 }} />
                </label>
              </div>
              {identity && (
                <div style={{ borderLeft: "3px solid #31734c", paddingLeft: 12, overflowWrap: "anywhere" }}>
                  <strong>Signing key loaded</strong>
                  <div style={{ fontSize: 13, marginTop: 4 }}>Fingerprint: {formatKeyFingerprint(identity.fingerprint)}</div>
                  <button type="button" style={{ ...secondaryButton, marginTop: 8 }} onClick={() => downloadText(identity.privateKeyFile, "open-evidence-signing-key-SECRET.json")}>Download private-key backup</button>
                  <button type="button" style={{ ...secondaryButton, marginTop: 8, marginLeft: 8 }} onClick={() => downloadText(fingerprintText, "open-evidence-signer-fingerprint.txt", "text/plain")}>Download public fingerprint</button>
                </div>
              )}
              {importKeyMessage && <p role="status" style={{ margin: 0, color: "#23613b" }}>{importKeyMessage}</p>}
            </div>

            <div style={field}>
              <strong>2. Describe what the evidence relates to</strong>
              <label>Title<input style={input} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="e.g. Repair completed — order 1234" /></label>
              <label>Subject or reference<input style={input} value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={500} placeholder="e.g. Product, order, project, case, or delivery ID" /></label>
              <label>Claim or description<textarea style={{ ...input, minHeight: 92, resize: "vertical" }} value={claim} onChange={(event) => setClaim(event.target.value)} maxLength={2000} placeholder="Describe the statement these files relate to. Label it as a claim, not a proven fact." /></label>
              <label>Source or organization (optional)<input style={input} value={source} onChange={(event) => setSource(event.target.value)} maxLength={500} placeholder="Who supplied the evidence?" /></label>
            </div>

            <div style={field}>
              <strong>3. Add the original files</strong>
              <input type="file" multiple onChange={handleFiles} />
              <small>{files.length} file(s) selected. Maximum 50 files and 100 MB total. Keep original files unchanged.</small>
              {files.length > 0 && <ul style={{ margin: "2px 0", paddingLeft: 20 }}>{files.map((file, index) => <li key={file.name + "-" + index}>{file.name} — {file.size.toLocaleString()} bytes</li>)}</ul>}
            </div>

            <button type="button" style={primaryButton} onClick={createPacket} disabled={signing || !identity || files.length === 0}>{signing ? "Signing and packaging…" : "Create and download the evidence envelope"}</button>
            {createError && <p role="alert" style={{ color: "#9b2525" }}>{createError}</p>}
            {createdFingerprint && (
              <div role="status" style={{ marginTop: 16, padding: 14, borderRadius: 10, background: "#eef7f0", overflowWrap: "anywhere" }}>
                <strong>Envelope created.</strong>
                <p style={{ margin: "6px 0" }}>To let the recipient trust this signing key, send them this fingerprint separately using a channel they already trust:</p>
                <code>{formatKeyFingerprint(createdFingerprint)}</code>
                <button type="button" style={{ ...secondaryButton, display: "block", marginTop: 10 }} onClick={() => downloadText(fingerprintText, "open-evidence-signer-fingerprint.txt", "text/plain")}>Download fingerprint for separate sharing</button>
              </div>
            )}
          </section>
        ) : (
          <section style={panel}>
            <h2 style={{ fontSize: 23, marginTop: 0 }}>Check an evidence envelope</h2>
            <div style={field}>
              <label><strong>Evidence-envelope ZIP</strong><input type="file" accept=".zip,application/zip" onChange={(event) => { setVerifyFile(event.target.files?.[0] ?? null); setVerification(null); setVerifyError(""); }} /></label>
            </div>
            <div style={field}>
              <label><strong>Trusted signer fingerprint (optional, but required to trust the signer)</strong>
                <input style={input} value={trustedFingerprint} onChange={(event) => setTrustedFingerprint(event.target.value)} placeholder="Paste the 64-character SHA-256 fingerprint" autoComplete="off" />
              </label>
              <small>Get this value from the sender through a separate channel you already trust. Do not copy it only from the same ZIP.</small>
            </div>
            <button type="button" style={primaryButton} onClick={verifyPacket} disabled={checking || !verifyFile}>{checking ? "Checking…" : "Verify files and signature"}</button>
            {verifyError && <p role="alert" style={{ color: "#9b2525" }}>{verifyError}</p>}
            {verification && (
              <div style={{ marginTop: 18, border: "1px solid #d8dee8", borderRadius: 10, padding: 16 }}>
                <h3 style={{ margin: "0 0 10px", fontSize: 21 }}>File integrity: {verification.status}</h3>
                <p><strong>Signer status:</strong> {signatureLabel(verification.signatureStatus)}</p>
                {verification.signerFingerprint && <p style={{ overflowWrap: "anywhere" }}><strong>Key fingerprint:</strong> <code>{formatKeyFingerprint(verification.signerFingerprint)}</code></p>}
                <p><strong>Files in manifest:</strong> {verification.fileCount}</p>
                <p style={{ overflowWrap: "anywhere" }}><strong>ZIP SHA-256:</strong> <code>{verification.bundleSha256}</code></p>
                {verification.issues.length > 0 && <ul>{verification.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
                <p style={{ marginBottom: 0, fontSize: 14, lineHeight: 1.5 }}>
                  Even when both checks pass, the verifier has checked file integrity and key control only. It has not established the truth of the claim or the identity of the human or organization behind the key.
                </p>
              </div>
            )}
          </section>
        )}

        <footer style={{ marginTop: 22, color: "#53667e", fontSize: 13, lineHeight: 1.6 }}>
          <p><strong>Privacy note:</strong> The intended design performs hashing, signing, and ZIP creation in the browser without an upload endpoint. Because this is a web application, inspect and trust the code delivered to your browser before using it with sensitive material. For highly sensitive evidence, use a reviewed offline copy.</p>
          <p>Open format · Offline-capable design · No account · No charge · No tracking requirement</p>
        </footer>
      </div>
    </main>
  );
}
