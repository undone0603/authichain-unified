import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const RECIPIENT_EMAIL = process.env.BRIEFING_TO || 'authichain@gmail.com';
const SENDER_EMAIL = process.env.SMTP_USER || 'authichain@gmail.com';
const SMTP_APP_PASSWORD = process.env.SMTP_APP_PASSWORD || '';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);

const SNAPSHOT_FILE = path.resolve(process.cwd(), 'state-snapshot.json');
const CHAIN_FILE = path.resolve(process.cwd(), 'night-chain.jsonl');
const LOG_FILE = path.resolve(process.cwd(), 'night.log');
// Live counters live in the running server; nothing writes SNAPSHOT_FILE, so
// without this the briefing printed bootstrap defaults (0 probes, $133.70).
const STATE_URL = process.env.BRIEFING_STATE_URL || 'http://127.0.0.1:3099/api/state';

export async function fetchLiveState(url = STATE_URL, timeoutMs = 5000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function verifyChainLines(jsonlLines) {
  let prev = '0'.repeat(64);
  let count = 0;
  for (const raw of jsonlLines) {
    if (!raw.trim()) continue;
    count += 1;
    try {
      const row = JSON.parse(raw);
      const { receiptHash, ...rest } = row;
      if (rest.prevHash !== prev) {
        return { valid: false, brokenAt: rest.seq ?? count, reason: 'prevHash mismatch' };
      }
      const expected = crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex');
      if (expected !== receiptHash) {
        return { valid: false, brokenAt: rest.seq ?? count, reason: 'payload hash mismatch' };
      }
      prev = receiptHash;
    } catch {
      return { valid: false, brokenAt: count, reason: 'malformed JSON line' };
    }
  }
  return { valid: true, count, head: prev };
}

export function buildAuditReport(liveState = null) {
  let state = {
    equity: { startBalance: 133.70, currentBalance: 133.70, wins: 0, losses: 0 },
    agents: { SIZER: { pct: 28, formula: 'bootstrap 28%' }, RUGCHECK: { filteredCount: 0, rpcInspected: 0 } },
    chainHeadHash: '0'.repeat(64),
  };
  let stateSource = 'none';

  if (liveState) {
    state = { ...state, ...liveState };
    stateSource = 'live';
  } else if (fs.existsSync(SNAPSHOT_FILE)) {
    try {
      state = { ...state, ...JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8')) };
      stateSource = 'snapshot';
    } catch {
      // Fallback
    }
  }

  const lines = fs.existsSync(CHAIN_FILE)
    ? fs.readFileSync(CHAIN_FILE, 'utf8').trim().split('\n').filter(Boolean)
    : [];

  const chainStatus = verifyChainLines(lines);
  let recentReceipts = lines.slice(-10).map((raw) => {
    const r = JSON.parse(raw);
    return `#${String(r.seq ?? 0).padStart(3, '0')} [${String(r.tag ?? 'INFO').padEnd(8)}] ${String(r.symbol ?? '$BASE').padEnd(9)} | ${String(r.rightNote ?? '').padEnd(11)} | sha256:${String(r.receiptHash ?? '').slice(0, 12)} | ${r.reason ?? ''}`;
  });

  if (!recentReceipts.length && fs.existsSync(LOG_FILE)) {
    recentReceipts = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').filter(Boolean).slice(-10);
  }

  const startBal = Number(state.equity?.startBalance ?? 133.70);
  const curBal = Number(state.equity?.currentBalance ?? startBal);
  const netDelta = +(curBal - startBal).toFixed(2);
  const sign = netDelta >= 0 ? '+' : '-';
  const dateLabel = new Date().toISOString().slice(0, 10);

  const down = stateSource === 'none';
  const sinceStart = state.startedAt ? ` since ${new Date(state.startedAt).toISOString()}` : '';
  const probeLine = down
    ? `   Base RPC Probes  : UNAVAILABLE (Signal server unreachable at ${STATE_URL})`
    : `   Base RPC Probes  : ${state.agents?.RUGCHECK?.rpcInspected ?? 0} contracts inspected (${state.agents?.RUGCHECK?.filteredCount ?? 0} filtered)${sinceStart}`;
  const subject = down
    ? `[AgentZ Sovereign] SERVER DOWN - Daily Audit Briefing (${dateLabel})`
    : `[AgentZ Sovereign] Daily Audit & PnL Briefing (${dateLabel}) | ${sign}$${Math.abs(netDelta).toFixed(2)}`;
  const body = [
    `AGENTZ SOVEREIGN TERMINAL — DAILY CRYPTOGRAPHIC AUDIT BRIEFING`,
    `Date: ${new Date().toUTCString()}`,
    `====================================================================`,
    ``,
    `1. EQUITY & PERFORMANCE SUMMARY`,
    `   Starting Balance : $${startBal.toFixed(2)}`,
    `   Current Balance  : $${curBal.toFixed(2)} (${sign}$${Math.abs(netDelta).toFixed(2)})`,
    `   Win / Loss Record: ${state.equity?.wins ?? 0} W / ${state.equity?.losses ?? 0} L${Number(state.equity?.voids) > 0 ? ` · ${Number(state.equity.voids)} void` : ''}`,
    `   Active Sizer     : ${state.agents?.SIZER?.pct ?? 28}% (${state.agents?.SIZER?.formula ?? 'bootstrap'})`,
    probeLine,
    `   State Source     : ${down ? 'NONE - equity/sizer lines above are bootstrap defaults' : stateSource}`,
    ``,
    `2. SHA-256 AUDIT LEDGER INTEGRITY`,
    `   Chain Status     : ${chainStatus.valid ? 'VERIFIED INTACT' : `TAMPER DETECTED AT #${chainStatus.brokenAt}`}`,
    `   Total Receipts   : ${chainStatus.count ?? 0}`,
    `   Head Receipt Hash: ${chainStatus.head || state.chainHeadHash}`,
    ``,
    `3. LATEST SIGNED RECEIPTS (LAST ${recentReceipts.length})`,
    ...(recentReceipts.length ? recentReceipts : ['   No receipts logged yet.']),
    ``,
    `====================================================================`,
    `Generated locally by C:\\Users\\rac\\agentz-dex-terminal`,
  ].join('\r\n');

  return { subject, body, chainStatus, stateSource };
}

function sendViaSmtpTls({ host, port, user, pass, to, subject, body }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host }, () => {});
    let step = 0;
    let buffer = '';

    const sendLine = (cmd) => socket.write(`${cmd}\r\n`);

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (!buffer.endsWith('\r\n')) return;
      const code = Number(buffer.slice(0, 3));
      const lastResponse = buffer.trim();
      buffer = '';

      if (code >= 400) {
        socket.end();
        return reject(new Error(`SMTP error at step ${step}: ${lastResponse}`));
      }

      if (step === 0 && code === 220) {
        step = 1;
        sendLine(`EHLO agentz-terminal.local`);
      } else if (step === 1 && code === 250) {
        step = 2;
        sendLine(`AUTH LOGIN`);
      } else if (step === 2 && code === 334) {
        step = 3;
        sendLine(Buffer.from(user).toString('base64'));
      } else if (step === 3 && code === 334) {
        step = 4;
        sendLine(Buffer.from(pass).toString('base64'));
      } else if (step === 4 && code === 235) {
        step = 5;
        sendLine(`MAIL FROM:<${user}>`);
      } else if (step === 5 && code === 250) {
        step = 6;
        sendLine(`RCPT TO:<${to}>`);
      } else if (step === 6 && code === 250) {
        step = 7;
        sendLine(`DATA`);
      } else if (step === 7 && code === 354) {
        step = 8;
        const message = [
          `From: "AgentZ Sovereign Terminal" <${user}>`,
          `To: <${to}>`,
          `Subject: ${subject}`,
          `Date: ${new Date().toUTCString()}`,
          `Content-Type: text/plain; charset=utf-8`,
          ``,
          body,
          `.`,
        ].join('\r\n');
        socket.write(`${message}\r\n`);
      } else if (step === 8 && code === 250) {
        step = 9;
        sendLine(`QUIT`);
        resolve({ delivered: true, to, subject });
      }
    });

    socket.on('error', reject);
  });
}

async function main() {
  const dryRun = process.argv.includes('--dry-run') || !SMTP_APP_PASSWORD;
  const report = buildAuditReport(await fetchLiveState());

  if (dryRun) {
    console.log('=== DRY-RUN BRIEFING PREVIEW (Set SMTP_APP_PASSWORD to send live) ===\n');
    console.log(`TO     : ${RECIPIENT_EMAIL}`);
    console.log(`SUBJECT: ${report.subject}\n`);
    console.log(report.body);
    return;
  }

  const res = await sendViaSmtpTls({
    host: SMTP_HOST,
    port: SMTP_PORT,
    user: SENDER_EMAIL,
    pass: SMTP_APP_PASSWORD,
    to: RECIPIENT_EMAIL,
    subject: report.subject,
    body: report.body,
  });
  console.log(`SENT: ${res.subject} -> ${res.to}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Briefing failed:', err.message);
    process.exit(1);
  });
}
