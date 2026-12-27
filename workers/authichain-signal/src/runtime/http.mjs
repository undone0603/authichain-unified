// node:http stand-in for signal/src/server.mjs. Inside the Worker,
// createServer() hands the request handler to the Signal runtime, which feeds
// it Request objects through a minimal IncomingMessage / ServerResponse pair
// (only what server.mjs and its route modules touch). Under plain Node it is
// the real node:http.
import realHttp from 'node:http';

export const STATUS_CODES = realHttp.STATUS_CODES || {};

export function createServer(handler) {
  const rt = globalThis.__SIGNAL_RUNTIME__;
  if (!rt) return realHttp.createServer(handler);
  return rt.createServer(handler);
}

export default { createServer, STATUS_CODES };

function onceQueue() {
  const listeners = new Map();
  return {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    emit(event, ...args) {
      for (const fn of listeners.get(event) || []) fn(...args);
    },
    has(event) {
      return (listeners.get(event) || []).length > 0;
    },
  };
}

/** IncomingMessage subset: method, url, headers, socket, httpVersion, on(data|end|error). */
export class FetchIncomingMessage {
  constructor({ method, url, headers, body, remoteAddress }) {
    this.method = method;
    this.url = url;
    this.headers = headers;
    this.rawHeaders = Object.entries(headers).flat();
    this.httpVersion = '1.1';
    this.socket = { remoteAddress, remotePort: 0, encrypted: false };
    this.connection = this.socket;
    this.complete = false;
    this.#body = body;
    this.#events = onceQueue();
  }

  #body;
  #events;
  #scheduled = false;

  on(event, fn) {
    this.#events.on(event, fn);
    if ((event === 'data' || event === 'end') && !this.#scheduled) {
      this.#scheduled = true;
      // Emit after the caller has attached data, end and error listeners.
      queueMicrotask(() => queueMicrotask(() => {
        if (this.#body && this.#body.byteLength) this.#events.emit('data', Buffer.from(this.#body));
        this.complete = true;
        this.#events.emit('end');
      }));
    }
    return this;
  }

  once(event, fn) {
    return this.on(event, fn);
  }

  removeListener() { return this; }

  off() { return this; }

  resume() { return this; }

  setEncoding() { return this; }

  async *[Symbol.asyncIterator]() {
    if (this.#body && this.#body.byteLength) yield Buffer.from(this.#body);
  }
}

/** ServerResponse subset: statusCode, setHeader/getHeader, writeHead, write, end, headersSent. */
export class FetchServerResponse {
  constructor(req, resolve) {
    this.req = req;
    this.statusCode = 200;
    this.statusMessage = '';
    this.headersSent = false;
    this.writableEnded = false;
    this.finished = false;
    this.#headers = new Map();
    this.#chunks = [];
    this.#resolve = resolve;
    this.#events = onceQueue();
  }

  #headers;
  #chunks;
  #resolve;
  #events;

  setHeader(name, value) {
    this.#headers.set(String(name).toLowerCase(), value);
    return this;
  }

  getHeader(name) {
    return this.#headers.get(String(name).toLowerCase());
  }

  getHeaders() {
    return Object.fromEntries(this.#headers);
  }

  hasHeader(name) {
    return this.#headers.has(String(name).toLowerCase());
  }

  removeHeader(name) {
    this.#headers.delete(String(name).toLowerCase());
  }

  writeHead(status, messageOrHeaders, maybeHeaders) {
    this.statusCode = status;
    let headers = maybeHeaders;
    if (typeof messageOrHeaders === 'string') this.statusMessage = messageOrHeaders;
    else headers = messageOrHeaders;
    if (Array.isArray(headers)) {
      for (let i = 0; i + 1 < headers.length; i += 2) this.setHeader(headers[i], headers[i + 1]);
    } else if (headers) {
      for (const [k, v] of Object.entries(headers)) this.setHeader(k, v);
    }
    this.headersSent = true;
    return this;
  }

  flushHeaders() {
    this.headersSent = true;
  }

  write(chunk, encoding) {
    if (chunk === undefined || chunk === null) return true;
    this.headersSent = true;
    this.#chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, encoding || 'utf8') : Buffer.from(chunk));
    return true;
  }

  end(chunk, encoding, callback) {
    if (typeof chunk === 'function') { callback = chunk; chunk = undefined; }
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (this.writableEnded) return this;
    this.write(chunk, encoding);
    this.headersSent = true;
    this.writableEnded = true;
    this.finished = true;
    this.#resolve(this.toResponse());
    this.#events.emit('finish');
    this.#events.emit('close');
    if (typeof callback === 'function') callback();
    return this;
  }

  on(event, fn) {
    this.#events.on(event, fn);
    return this;
  }

  once(event, fn) {
    return this.on(event, fn);
  }

  toResponse() {
    const headers = new Headers();
    for (const [k, v] of this.#headers) {
      // The platform sets these from the body; a stale value would be wrong.
      if (k === 'content-length' || k === 'transfer-encoding' || k === 'connection' || k === 'keep-alive') continue;
      if (Array.isArray(v)) for (const item of v) headers.append(k, String(item));
      else if (v !== undefined) headers.set(k, String(v));
    }
    const status = this.statusCode;
    const nullBody = this.req.method === 'HEAD' || status === 204 || status === 304 || (status >= 100 && status < 200);
    const body = nullBody || !this.#chunks.length ? null : Buffer.concat(this.#chunks);
    return new Response(nullBody ? null : body, { status, headers, statusText: this.statusMessage || undefined });
  }
}

/** Run a node-style (req, res) handler for one Fetch Request. */
export async function dispatchToHandler(handler, request, { remoteAddress = '127.0.0.1' } = {}) {
  const url = new URL(request.url);
  const headers = {};
  for (const [k, v] of request.headers) {
    const key = k.toLowerCase();
    headers[key] = headers[key] === undefined ? v : `${headers[key]}, ${v}`;
  }
  if (!headers.host) headers.host = url.host;
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const body = hasBody ? new Uint8Array(await request.arrayBuffer()) : null;
  const req = new FetchIncomingMessage({
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers,
    body,
    remoteAddress,
  });
  return new Promise((resolve, reject) => {
    const res = new FetchServerResponse(req, resolve);
    try {
      handler(req, res);
    } catch (error) {
      reject(error);
    }
  });
}
