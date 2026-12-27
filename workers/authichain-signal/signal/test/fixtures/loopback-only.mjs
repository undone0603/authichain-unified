// Test preload: refuse any fetch() that is not to 127.0.0.1/localhost, so a
// test server never reaches an outside host (scanner feeds, RPC, facilitator).
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const u = new URL(typeof input === 'string' ? input : input.url);
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
    throw new Error(`loopback-only: blocked ${u.hostname}`);
  }
  return real(input, init);
};
