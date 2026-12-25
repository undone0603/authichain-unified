import { useState, type ChangeEvent, type CSSProperties } from "react";
import {
  createEvidencePack,
  MAX_ARTIFACT_COUNT,
  MAX_ARTIFACT_SIZE_BYTES,
  MAX_PACK_SIZE_BYTES,
  verifyEvidencePack,
  type EvidencePackVerification,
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

function downloadText(value: string, filename: string): void {
  downloadBlob(new Blob([value], { type: "text/plain;charset=utf-8" }), filename);
}

const panel: CSSProperties = {
  border: "1px solid #d8dee8",
  borderRadius: 14,
  padding: 20,
  background: "#fff",
};
const field: CSSProperties = {
  display: "grid",
  gap: 6,
  marginBottom: 14,
};
const input: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  border: "1px solid #aab4c3",
  borderRadius: 8,
  padding: "10px 12px",
  font: "inherit",
};
const primaryButton: CSSProperties = {
  border: 0,
  borderRadius: 8,
  background: "#142c45",
  color: "#fff",
  padding: "11px 16px",
  font: "inherit",
  fontWeight: 650,
  cursor: "pointer",
};
const secondaryButton: CSSProperties = {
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
  const [description, setDescription] = useState("");
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  const [createdDigest, setCreatedDigest] = useState("");
  const [createdCount, setCreatedCount] = useState(0);
  const [verifyFile, setVerifyFile] = useState<File | null>(null);
  const [expectedDigest, setExpectedDigest] = useState("");
  const [verification, setVerification] = useState<EvidencePackVerification | null>(null);
  const [verifyError, setVerifyError] = useState("");
  const [checking, setChecking] = useState(false);

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    setFiles(Array.from(event.target.files ?? []));
    setCreateError("");
    setCreatedDigest("");
  };

  const createPack = async () => {
    setCreateError("");
    setCreatedDigest("");
    setCreatedCount(0);
    if (files.length === 0 && !title.trim() && !subject.trim() && !description.trim()) {
      setCreateError("Add at least one evidence file or a context note.");
      return;
    }
    setCreating(true);
    try {
      const result = await createEvidencePack(
        files,
        { title, subject, description }
      );
      downloadBlob(result.blob, "evidence.epack");
      setCreatedDigest(result.packDigest);
      setCreatedCount(result.artifactCount);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Could not create this Evidence Pack.");
    } finally {
      setCreating(false);
    }
  };

  const verifyPack = async () => {
    setVerifyError("");
    setVerification(null);
    if (!verifyFile) {
      setVerifyError("Choose an .epack file to check.");
      return;
    }
    const pin = expectedDigest.trim().toLowerCase();
    if (pin && !/^(?:sha256:)?[a-f0-9]{64}$/.test(pin)) {
      setVerifyError("The expected digest must be 64 hexadecimal characters, optionally prefixed with sha256:.");
      return;
    }
    setChecking(true);
    try {
      const result = await verifyEvidencePack(
        await verifyFile.arrayBuffer(),
        verifyFile.name,
        pin
      );
      setVerification(result);
    } catch (error) {
      setVerifyError(error instanceof Error ? error.message : "Could not verify this Evidence Pack.");
    } finally {
      setChecking(false);
    }
  };

  const limits = `${MAX_ARTIFACT_COUNT} artifacts maximum (including an optional context note) · ${Math.round(MAX_ARTIFACT_SIZE_BYTES / 1024 / 1024)} MB per artifact · ${Math.round(MAX_PACK_SIZE_BYTES / 1024 / 1024)} MB total in this browser tool`;

  return (
    <main style={{ minHeight: "100vh", background: "#f3f6fa", color: "#142c45", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ maxWidth: 920, margin: "0 auto", padding: "28px 18px 60px" }}>
        <header style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, letterSpacing: "0.14em", textTransform: "uppercase", fontWeight: 750, color: "#53667e" }}>A free public utility</div>
          <h1 style={{ fontSize: "clamp(32px, 6vw, 48px)", lineHeight: 1.06, margin: "8px 0 12px" }}>Open Evidence Pack</h1>
          <p style={{ fontSize: 18, maxWidth: 720, lineHeight: 1.55, margin: 0 }}>
            Put receipts, delivery records, repairs, inspections, invoices, donations, and product documents into one portable evidence package. Check the files locally, without an account or upload.
          </p>
        </header>

        <section style={{ ...panel, marginBottom: 18, background: "#fffaf0", borderColor: "#e7d7af" }} aria-label="Important limits">
          <strong>Integrity is not truth.</strong>
          <p style={{ margin: "7px 0 0", lineHeight: 1.55 }}>
            A valid Level 1 integrity result means the embedded files match the pack manifest and its artifact digest. The manifest itself is not signed by this tool. Anyone can replace both files and manifest together. This does not prove who created the pack, when it was created, that a claim is true, or that a physical item matches a record.
          </p>
        </section>

        <nav style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }} aria-label="Evidence Pack actions">
          <button type="button" onClick={() => setMode("create")} aria-pressed={mode === "create"} style={{ ...secondaryButton, ...(mode === "create" ? { background: "#142c45", color: "#fff" } : {}) }}>Create a pack</button>
          <button type="button" onClick={() => setMode("verify")} aria-pressed={mode === "verify"} style={{ ...secondaryButton, ...(mode === "verify" ? { background: "#142c45", color: "#fff" } : {}) }}>Check a pack</button>
        </nav>

        {mode === "create" ? (
          <section style={panel}>
            <h2 style={{ fontSize: 23, marginTop: 0 }}>Create a portable Evidence Pack</h2>
            <p style={{ lineHeight: 1.55, color: "#45576e" }}>
              The pack follows the published Evidence Pack v1.0 file layout and digest model. This browser implementation is a preview, not a claim of formal conformance.
            </p>

            <div style={field}>
              <strong>1. Add a context note (optional)</strong>
              <label>Title<input style={input} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="e.g. Repair completed — order 1234" /></label>
              <label>Subject or reference<input style={input} value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={500} placeholder="e.g. Product, order, project, case, or delivery ID" /></label>
              <label>What should the recipient know?<textarea style={{ ...input, minHeight: 100, resize: "vertical" }} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} placeholder="Describe why these files are being shared. The note will be labelled as creator-supplied context, not independently verified fact." /></label>
            </div>

            <div style={field}>
              <strong>2. Add original evidence files</strong>
              <input type="file" multiple onChange={handleFiles} />
              <small>{files.length} file(s) selected. {limits}.</small>
              {files.length > 0 && <ul style={{ margin: "2px 0", paddingLeft: 20 }}>{files.map((file, index) => <li key={file.name + "-" + index}>{file.name} — {file.size.toLocaleString()} bytes</li>)}</ul>}
            </div>

            <button type="button" style={primaryButton} onClick={createPack} disabled={creating}>{creating ? "Building pack…" : "Create and download .epack"}</button>
            {createError && <p role="alert" style={{ color: "#9b2525" }}>{createError}</p>}
            {createdDigest && (
              <div role="status" style={{ marginTop: 16, padding: 14, borderRadius: 10, background: "#eef7f0", overflowWrap: "anywhere" }}>
                <strong>Evidence Pack created.</strong>
                <p style={{ margin: "6px 0" }}>{createdCount} embedded artifact(s).</p>
                <p style={{ margin: "6px 0" }}>Share this pack digest separately with the recipient through a channel they already trust:</p>
                <code>{createdDigest}</code>
                <button type="button" style={{ ...secondaryButton, display: "block", marginTop: 10 }} onClick={() => downloadText(`Evidence Pack digest\n${createdDigest}\n\nThis digest was generated by the local browser tool. Share it separately so the recipient can compare the received pack.\n`, "evidence-pack-digest.txt")}>Download pack-digest receipt</button>
              </div>
            )}
          </section>
        ) : (
          <section style={panel}>
            <h2 style={{ fontSize: 23, marginTop: 0 }}>Check an Evidence Pack</h2>
            <div style={field}>
              <label><strong>Evidence Pack (.epack)</strong><input type="file" accept=".epack" onChange={(event) => { setVerifyFile(event.target.files?.[0] ?? null); setVerification(null); setVerifyError(""); }} /></label>
            </div>
            <div style={field}>
              <label><strong>Expected pack digest (optional, recommended when received from someone else)</strong>
                <input style={input} value={expectedDigest} onChange={(event) => setExpectedDigest(event.target.value)} placeholder="sha256:… supplied separately by the sender" autoComplete="off" />
              </label>
              <small>Obtain this value from a channel you already trust. Copying the digest only from the same ZIP does not pin the sender.</small>
            </div>
            <button type="button" style={primaryButton} onClick={verifyPack} disabled={checking || !verifyFile}>{checking ? "Checking…" : "Check pack integrity"}</button>
            {verifyError && <p role="alert" style={{ color: "#9b2525" }}>{verifyError}</p>}
            {verification && (
              <div style={{ marginTop: 18, border: "1px solid #d8dee8", borderRadius: 10, padding: 16 }}>
                <h3 style={{ margin: "0 0 10px", fontSize: 21 }}>Level 1 integrity checks: {verification.status === "VALID" ? "PASS" : "FAIL"}</h3>
                <p><strong>Authentication:</strong> Not established by this result. The manifest is unsigned in this browser preview.</p>
                <p><strong>Formal conformance:</strong> Not claimed. This browser preview does not run the complete official Level 1 vector suite.</p>
                <p><strong>External digest pin:</strong> {verification.externallyPinnedDigest}</p>
                {verification.packDigest && <p style={{ overflowWrap: "anywhere" }}><strong>Computed pack digest:</strong> <code>{verification.packDigest}</code></p>}
                <p><strong>Embedded artifacts checked:</strong> {verification.artifactCount}</p>
                <p><strong>Sigstore attestations:</strong> {verification.attestationCount === 0 ? "None present" : `${verification.attestationCount} present, not cryptographically verified here`}</p>
                {verification.issues.length > 0 && <ul>{verification.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
                {verification.warnings.length > 0 && <ul>{verification.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
                {verification.attestationCount > 0 && <p>For Level 2 attestation verification, use the <a href="https://epack.dev/" target="_blank" rel="noreferrer">official epack project</a> and configure the signer identity you expect.</p>}
              </div>
            )}
          </section>
        )}

        <section style={{ ...panel, marginTop: 18 }}>
          <h2 style={{ fontSize: 20, marginTop: 0 }}>What this checker can and cannot say</h2>
          <p style={{ lineHeight: 1.55, marginBottom: 8 }}><strong>It can:</strong> reject unsafe archive paths and special files, detect missing or changed artifact bytes, and recompute the published pack digest using the v1 artifact-list rule.</p>
          <p style={{ lineHeight: 1.55, marginBottom: 8 }}><strong>It cannot:</strong> establish the identity of the publisher, prove a trusted creation time, verify Sigstore certificates or transparency proofs, fact-check statements, or prove a physical item's identity.</p>
          <p style={{ lineHeight: 1.55, marginBottom: 0 }}>The pack's own unsigned manifest can be replaced. A digest received through a separately trusted channel helps detect replacement. A Sigstore attestation can bind a manifest to an OIDC identity and transparency proof, but that identity must still be the one the recipient expects.</p>
        </section>

        <footer style={{ marginTop: 22, color: "#53667e", fontSize: 13, lineHeight: 1.6 }}>
          <p><strong>Privacy:</strong> This app reads selected files in your browser. It does not send evidence files to an upload endpoint. The web app itself is remote code; review the served code before using highly sensitive material. For sensitive records, use a separately reviewed offline copy.</p>
          <p>Evidence Pack v1.0-shaped preview · English-first · Local processing · No account · No charge</p>
        </footer>
      </div>
    </main>
  );
}
