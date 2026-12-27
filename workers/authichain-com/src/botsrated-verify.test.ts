import assert from "node:assert/strict";
import test from "node:test";
import worker from "./index";

test("GET /.well-known/botsrated-verify.txt returns 200 text/plain with exact token", async () => {
  const req = new Request(
    "https://authichain.com/.well-known/botsrated-verify.txt"
  );
  const res = await worker.fetch(req, {} as never, {} as never);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await res.text(), "e1347ea791f12696e7bfd28486583419");
});
