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
