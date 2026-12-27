import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Directory the server reads terminal.html from. In the Worker the file is a
// bundled text module that the Durable Object places at this path in its
// VirtualFs; under plain Node it is the real signal/src directory.
export const WORKER_SOURCE_DIR = '/signal/src';

export function runtimeSourceDir(metaUrl) {
  if (globalThis.__SIGNAL_RUNTIME__) return WORKER_SOURCE_DIR;
  return path.dirname(fileURLToPath(metaUrl));
}
