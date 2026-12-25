import fs from '../../src/runtime/fs.mjs';

// Crash-safe JSON persistence. A crash or power loss during the old
// copy-over write left night-book.json as 239,956 NUL bytes (2026-11-14),
// and the server then failed to start until it was restored by hand.

/** Write to `${file}.tmp`, flush it to disk, then rename over `file`. */
export function writeFileAtomic(file, body) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, body);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    // Windows can refuse a rename while another process (AV, indexer) holds
    // the target open. Retry once; if it still fails, leave the flushed tmp
    // in place for readJsonWithFallback and report the error.
    if (error.code !== 'EPERM' && error.code !== 'EBUSY' && error.code !== 'EACCES') throw error;
    fs.renameSync(tmp, file);
  }
}

/**
 * Parse `file`; if it is missing or unreadable, fall back to the last
 * flushed `${file}.tmp`. Returns { value, source } or { value: null }.
 */
export function readJsonWithFallback(file) {
  for (const candidate of [file, `${file}.tmp`]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return { value: JSON.parse(fs.readFileSync(candidate, 'utf8')), source: candidate };
    } catch {
      // try the next candidate
    }
  }
  return { value: null, source: null };
}
