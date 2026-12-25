// node:fs stand-in for the vendored Signal sources (signal/src/*.mjs).
// Inside the Worker, the Durable Object installs a VirtualFs on
// globalThis.__SIGNAL_RUNTIME__ before it imports the server, and every call
// goes there. Under plain Node (the upstream test suite) nothing is installed
// and every call goes to the real node:fs, so the vendored files behave
// exactly like upstream.
import realFs from 'node:fs';

const target = () => globalThis.__SIGNAL_RUNTIME__?.fs || realFs;

const METHODS = [
  'existsSync', 'readFileSync', 'writeFileSync', 'appendFileSync', 'statSync', 'renameSync',
  'truncateSync', 'copyFileSync', 'openSync', 'writeSync', 'fsyncSync', 'closeSync',
  'unlinkSync', 'rmSync', 'mkdirSync',
];

const fs = {};
for (const name of METHODS) {
  fs[name] = (...args) => target()[name](...args);
}
Object.defineProperty(fs, 'constants', { enumerable: true, get: () => target().constants });

export default fs;
