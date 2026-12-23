import test from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, parseJsonPreservingNumbers } from "./protocol.ts";

test("canonicalizes sorted object keys while preserving Python float serialization",()=>{
  const parsed=parseJsonPreservingNumbers('{"z":0.0,"items":[1e-07,-0.0],"a":1}') as Record<string,unknown>;
  assert.equal(canonicalJson(parsed),'{"a":1,"items":[1e-07,-0.0],"z":0.0}');
});
test("rejects trailing or malformed JSON",()=>{
  assert.throws(()=>parseJsonPreservingNumbers('{"a":1} garbage'));
  assert.throws(()=>parseJsonPreservingNumbers('{"a":01}'));
});

test("preserves __proto__ as inert signed data instead of mutating object prototype",()=>{
  const parsed=parseJsonPreservingNumbers('{"__proto__":{"admin":true},"constructor":"data"}') as Record<string,unknown>;
  assert.equal(Object.getPrototypeOf(parsed),null);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed,"__proto__"),true);
  assert.equal(canonicalJson(parsed),'{"__proto__":{"admin":true},"constructor":"data"}');
});
test("does not reuse stale source number lexemes after a value changes",()=>{
  const parsed=parseJsonPreservingNumbers('{"cost":0.0}') as Record<string,unknown>;
  parsed.cost=1;
  assert.equal(canonicalJson(parsed),'{"cost":1}');
});
