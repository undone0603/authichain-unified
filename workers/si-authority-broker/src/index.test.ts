import test from "node:test";
import assert from "node:assert/strict";
import broker from "./index.ts";

test("authorization endpoint fails closed without Hyperdrive",async()=>{
  const response=await broker.fetch(new Request("https://broker.example/v1/authorize",{
    method:"POST",headers:{"content-type":"application/json"},body:"{}",
  }),{});
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:"authority_store_unavailable"});
});
test("unknown paths and methods are not broker operations",async()=>{
  const path=await broker.fetch(new Request("https://broker.example/admin",{
    method:"POST",headers:{"content-type":"application/json"},body:"{}",
  }),{});
  assert.equal(path.status,404);
  const method=await broker.fetch(new Request("https://broker.example/v1/authorize"),{});
  assert.equal(method.status,404);
});
test("rejects non-JSON requests before parsing or connecting",async()=>{
  const response=await broker.fetch(new Request("https://broker.example/v1/authorize",{
    method:"POST",headers:{"content-type":"text/plain"},body:"{}",
  }),{});
  assert.equal(response.status,415);
});

test("rejects oversized declared body before touching the authority store",async()=>{
  const response=await broker.fetch(new Request("https://broker.example/v1/authorize",{
    method:"POST",headers:{"content-type":"application/json","content-length":"65537"},body:"{}",
  }),{});
  assert.equal(response.status,413);
  assert.deepEqual(await response.json(),{error:"request_too_large"});
});
