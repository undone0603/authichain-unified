// Smoke test for the basic-ftp 6.x override (pnpm-workspace.yaml
// `basic-ftp@<6.2.6: 6.2.6`). get-uri@6 declares basic-ftp ^5, so this proves
// the forced major still works on the real dependency path:
//   proxy-agent -> pac-proxy-agent -> get-uri -> basic-ftp
// against a minimal in-process FTP server on 127.0.0.1. No network access.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STORE = path.join(ROOT, "node_modules", ".pnpm");
const MIN_BASIC_FTP = [6, 2, 6];

function storeDirs(name) {
  const prefix = name.replace("/", "+") + "@";
  return readdirSync(STORE)
    .filter((e) => e.startsWith(prefix))
    .map((e) => path.join(STORE, e, "node_modules", name));
}

function atLeast(version, min) {
  const v = version.split(".").map(Number);
  for (let i = 0; i < min.length; i++) {
    if (v[i] !== min[i]) return v[i] > min[i];
  }
  return true;
}

// Minimal passive-mode FTP server: anonymous login, EPSV/PASV, MDTM, SIZE, RETR.
function startFtpServer(files) {
  const mtime = "20261130080000";
  const server = net.createServer((ctl) => {
    let dataServer = null;
    let dataSocket = null; // resolves with the client's data connection
    const reply = (line) => ctl.write(line + "\r\n");
    const openData = () =>
      new Promise((resolve) => {
        dataServer?.close();
        const ds = net.createServer();
        dataServer = ds;
        // The client may connect before it sends RETR, so capture it now.
        dataSocket = new Promise((r) => ds.once("connection", r));
        ds.listen(0, "127.0.0.1", () => resolve(ds.address().port));
      });
    reply("220 smoke-ftp ready");
    let buf = "";
    ctl.on("data", async (chunk) => {
      buf += chunk.toString("utf8");
      let idx;
      while ((idx = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const [cmd, ...rest] = line.split(" ");
        const arg = rest.join(" ");
        const name = arg.replace(/^\/+/, "");
        switch (cmd.toUpperCase()) {
          case "USER": reply("331 password please"); break;
          case "PASS": reply("230 logged in"); break;
          case "FEAT": ctl.write("211-Features:\r\n MDTM\r\n SIZE\r\n EPSV\r\n UTF8\r\n211 End\r\n"); break;
          case "TYPE": case "STRU": case "OPTS": reply("200 ok"); break;
          case "PWD": reply('257 "/"'); break;
          case "MDTM": reply(name in files ? "213 " + mtime : "550 not found"); break;
          case "SIZE": reply(name in files ? "213 " + Buffer.byteLength(files[name]) : "550 not found"); break;
          case "EPSV": reply(`229 Entering Extended Passive Mode (|||${await openData()}|)`); break;
          case "PASV": {
            const p = await openData();
            reply(`227 Entering Passive Mode (127,0,0,1,${p >> 8},${p & 255})`);
            break;
          }
          case "RETR": {
            if (!(name in files) || !dataSocket) { reply("550 not found"); break; }
            const ds = dataServer;
            const sock = await dataSocket;
            dataSocket = null;
            reply("150 opening data connection");
            sock.end(files[name], () => { reply("226 transfer complete"); ds.close(); });
            break;
          }
          case "QUIT": reply("221 bye"); ctl.end(); break;
          default: reply("502 not implemented");
        }
      }
    });
    ctl.on("error", () => {});
    ctl.on("close", () => dataServer?.close());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const getUriDirs = storeDirs("get-uri");

test("every installed get-uri resolves basic-ftp >= 6.2.6", () => {
  assert.ok(getUriDirs.length > 0, "get-uri not installed under node_modules/.pnpm");
  for (const dir of getUriDirs) {
    const req = createRequire(path.join(dir, "package.json"));
    const { version } = req("basic-ftp/package.json");
    assert.ok(atLeast(version, MIN_BASIC_FTP), `${dir} resolves basic-ftp ${version}`);
  }
});

test("get-uri downloads an ftp: URL through basic-ftp 6.x", async () => {
  const body = "smoke-basic-ftp-6\n";
  const server = await startFtpServer({ "probe.txt": body });
  try {
    for (const dir of getUriDirs) {
      const { getUri } = createRequire(path.join(dir, "package.json"))("get-uri");
      const stream = await getUri(`ftp://127.0.0.1:${server.address().port}/probe.txt`);
      let got = "";
      for await (const c of stream) got += c;
      assert.equal(got, body);
      assert.ok(stream.lastModified instanceof Date, "MDTM lastModified set");
    }
  } finally {
    server.close();
  }
});

test("proxy-agent's pac-proxy-agent loads a pac+ftp: PAC file via get-uri", async () => {
  const pacDirs = storeDirs("pac-proxy-agent");
  assert.ok(pacDirs.length > 0, "pac-proxy-agent not installed under node_modules/.pnpm");
  const pac = 'function FindProxyForURL(url, host) { return "DIRECT"; }\n';
  const ftp = await startFtpServer({ "proxy.pac": pac });
  const web = http.createServer((_, res) => res.end("direct-ok"));
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  try {
    for (const dir of pacDirs) {
      const { PacProxyAgent } = createRequire(path.join(dir, "package.json"))("pac-proxy-agent");
      const agent = new PacProxyAgent(`pac+ftp://127.0.0.1:${ftp.address().port}/proxy.pac`);
      const text = await new Promise((resolve, reject) => {
        http
          .get({ host: "127.0.0.1", port: web.address().port, path: "/", agent }, (res) => {
            let b = "";
            res.on("data", (c) => (b += c));
            res.on("end", () => resolve(b));
          })
          .on("error", reject);
      });
      assert.equal(text, "direct-ok");
      agent.destroy();
    }
  } finally {
    ftp.close();
    web.close();
  }
});
