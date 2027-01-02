import {test} from "node:test";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";
import {
  assertAnonymousDenied,
  assertDispatchMatchesMain,
  assertLatestSuccessfulRun,
  assertReleaseMatchesMain,
  assertNoAuthBypassSourceMatches,
  assertOnlyMainProtected,
  assertSupabaseTarget,
  safeDatabaseIdentityFingerprint,
  hasAnonymousServiceRoleFallback,
  PRODUCTION_SOURCE_SCAN_EXCLUDES,
  shouldScanProductionSource,
  UNSAFE_AUTH_BYPASS_PATTERN,
  verifyProductionSourceHasNoKnownBypass,
} from "./pre-migration-gates.mjs";
import {assertAttestationResult} from "./verify-runtime-attestation-live.mjs";

const SHA="a".repeat(40);
const REF="nhdnkzhtadfkkluiulhs";
const run=(id,number,created,conclusion="success",status="completed")=>({
  id,run_number:number,head_branch:"main",head_sha:SHA,
  created_at:created,updated_at:created,status,conclusion,
});

test("rejects known production auth-bypass flags and anonymous service-role fallbacks",()=>{
  assert.equal(assertNoAuthBypassSourceMatches([]),true);
  assert.throws(()=>assertNoAuthBypassSourceMatches(["src/auth.ts"]),/auth-bypass flag/);
  assert.throws(()=>assertNoAuthBypassSourceMatches(["server/db.ts"]),/auth-bypass flag/);
});

test("the credential fallback detector handles quoted envVar access and multiline OR chains",()=>{
  const cases=[
    'const key = envVar("SUPABASE_SERVICE_ROLE_KEY") || SUPABASE_ANON_KEY;',
    "const key = process.env.SUPABASE_SERVICE_ROLE_KEY ||\n  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;",
    [
      "const supabaseKey =",
      "  c.env?.NEXT_PUBLIC_SUPABASE_ANON_KEY ||",
      "  c.env?.SUPABASE_ANON_KEY ||",
      "  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||",
      "  process.env.SUPABASE_ANON_KEY ||",
      "  c.env?.SUPABASE_SERVICE_ROLE_KEY ||",
      "  process.env.SUPABASE_SERVICE_ROLE_KEY;",
    ].join("\n"),
    "const key = SUPABASE_ANON_KEY ||\n  envVar('SUPABASE_SERVICE_ROLE_KEY');",
  ];
  for(const source of cases) assert.equal(hasAnonymousServiceRoleFallback(source),true,source);
});

test("the credential fallback detector does not match separate credentials or negated presence guards",()=>{
  const safe=[
    "const service = process.env.SUPABASE_SERVICE_ROLE_KEY;",
    "const anon = process.env.SUPABASE_ANON_KEY;",
    "if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;",
    "if (!SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) return;",
    "if (!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;",
    "const key = process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.SUPABASE_ANON_KEY;",
  ];
  for(const source of safe) assert.equal(hasAnonymousServiceRoleFallback(source),false,source);
  assert.equal(UNSAFE_AUTH_BYPASS_PATTERN.test("const flag = SKIP_AUTH;"),true);
});

test("the production source scope covers every tracked runtime root and excludes non-runtime scaffolding",()=>{
  const included=[
    "src/app/api/status/route.ts",
    "server/db.ts",
    "workers/authichain-api/index.js",
    "worker-app/index.ts",
    "apps/qron-platform/src/app/route.ts",
    "packages/runtime/src/index.ts",
    ".github/workflows/pre-migration-gates.yml",
  ];
  const excluded=[
    "scripts/ci/pre-migration-gates.mjs",
    "scripts/ci/pre-migration-gates.test.mjs",
    "docs/operations/pre-migration-gates.md",
    "src/auth.test.ts",
    "worker-app/tests/helper.ts",
    "workers/__tests__/fixture.ts",
    "apps/qron-platform/examples/demo.ts",
    "dist/worker.js",
    "node_modules/package/index.js",
    ".next/server/app.js",
  ];
  for(const path of included) assert.equal(shouldScanProductionSource(path),true,path);
  for(const path of excluded) assert.equal(shouldScanProductionSource(path),false,path);
});

test("the production source scan inventories tracked files once and inspects all runtime roots",()=>{
  const tracked=[
    "src/server.ts",
    "worker-app/index.ts",
    "workers/authichain-api/index.js",
    "apps/qron-platform/src/route.ts",
    "packages/runtime/index.ts",
    ".github/workflows/pre-migration-gates.yml",
    "docs/README.md",
    "src/example.test.ts",
  ];
  const inspected=[];
  const execImpl=(command,args,options)=>{
    assert.equal(command,"git");
    assert.deepEqual(args,["ls-files","-z"]);
    assert.equal(options.encoding,"utf8");
    return {status:0,stdout:tracked.join("\0")+"\0",stderr:""};
  };
  const readFileImpl=(path,encoding)=>{
    assert.equal(encoding,"utf8");
    inspected.push(path);
    return "export const safe = true;";
  };
  assert.equal(verifyProductionSourceHasNoKnownBypass(execImpl,readFileImpl),true);
  assert.deepEqual(inspected,tracked.filter(shouldScanProductionSource));
});

test("the production source scan rejects the reported fallback forms in previously omitted roots",()=>{
  const cases=[
    {
      path:"workers/authichain-api/index.js",
      source:'function privilegedWriteKey() { return envVar("SUPABASE_SERVICE_ROLE_KEY") || SUPABASE_ANON_KEY; }',
    },
    {
      path:"worker-app/index.ts",
      source:[
        "const supabaseKey =",
        "  c.env?.NEXT_PUBLIC_SUPABASE_ANON_KEY ||",
        "  c.env?.SUPABASE_ANON_KEY ||",
        "  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||",
        "  process.env.SUPABASE_ANON_KEY ||",
        "  c.env?.SUPABASE_SERVICE_ROLE_KEY ||",
        "  process.env.SUPABASE_SERVICE_ROLE_KEY;",
      ].join("\n"),
    },
  ];
  for(const item of cases){
    const execImpl=()=>({status:0,stdout:item.path+"\0",stderr:""});
    const readFileImpl=()=>item.source;
    assert.throws(
      ()=>verifyProductionSourceHasNoKnownBypass(execImpl,readFileImpl),
      /auth-bypass flag/,
      item.path,
    );
  }
});

test("the production source scan fails closed when inventory or file reads fail",()=>{
  assert.throws(
    ()=>verifyProductionSourceHasNoKnownBypass(()=>({status:128,stdout:"",stderr:"git failed"}),()=> ""),
    /could not be completed/,
  );
  const execImpl=()=>({status:0,stdout:"worker-app/index.ts\0",stderr:""});
  assert.throws(
    ()=>verifyProductionSourceHasNoKnownBypass(execImpl,()=>{throw new Error("read failed");}),
    /could not be completed/,
  );
});

test("accepts a project-matched direct Supabase database URL and REST URL",()=>{
  const result=assertSupabaseTarget({
    dbUrl:"postgresql://postgres:secret@db."+REF+".supabase.co:5432/postgres",
    projectRef:REF,expectedRef:REF,
    supabaseUrl:"https://"+REF+".supabase.co",
    anonKey:"public-anon-key-with-enough-characters",
  });
  assert.deepEqual(result,{projectRef:REF});
});

test("accepts the project-matched Supabase transaction pooler URL",()=>{
  assert.doesNotThrow(()=>assertSupabaseTarget({
    dbUrl:"postgresql://postgres."+REF+":secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres",
    projectRef:REF,expectedRef:REF,
    supabaseUrl:"https://"+REF+".supabase.co/",
    anonKey:"public-anon-key-with-enough-characters",
  }));
});

test("rejects wrong DB project, wrong REST project, and missing DB password",()=>{
  const base={
    dbUrl:"postgresql://postgres:secret@db."+REF+".supabase.co:5432/postgres",
    projectRef:REF,expectedRef:REF,
    supabaseUrl:"https://"+REF+".supabase.co",
    anonKey:"public-anon-key-with-enough-characters",
  };
  assert.throws(()=>assertSupabaseTarget({...base,expectedRef:"aaaaaaaaaaaaaaaaaaaa"}),/project reference/);
  assert.throws(()=>assertSupabaseTarget({...base,supabaseUrl:"https://wrong.supabase.co"}),/REST URL/);
  assert.throws(()=>assertSupabaseTarget({...base,dbUrl:"postgresql://postgres@db."+REF+".supabase.co:5432/postgres"}),/DB URL/);
  assert.throws(()=>assertSupabaseTarget({...base,dbUrl:base.dbUrl+"?sslmode=disable"}),/query parameters or fragments/);
  assert.throws(()=>assertSupabaseTarget({...base,dbUrl:base.dbUrl+"#options"}),/query parameters or fragments/);
});

test("requires main to be the only protected production deployment branch",()=>{
  assert.equal(assertOnlyMainProtected([{name:"main",protected:true}]),true);
  assert.throws(()=>assertOnlyMainProtected([
    {name:"main",protected:true},{name:"release",protected:true},
  ]),/only from protected main/);
  assert.throws(()=>assertOnlyMainProtected([{name:"main",protected:false}]),/only from protected main/);
  assert.throws(()=>assertOnlyMainProtected([{name:"release",protected:true}]),/only from protected main/);
});

test("accepts 401 or 403 for anonymous access and rejects a public 200",()=>{
  assert.equal(assertAnonymousDenied(401),true);
  assert.equal(assertAnonymousDenied(403),true);
  assert.throws(()=>assertAnonymousDenied(200),/not rejected/);
  assert.throws(()=>assertAnonymousDenied(404),/not rejected/);
});

test("requires both Worker release SHAs to equal current protected main",()=>{
  assert.equal(assertReleaseMatchesMain(SHA,SHA,"deploy-authichain-app.yml"),true);
  assert.throws(()=>assertReleaseMatchesMain("b".repeat(40),SHA,"deploy-authichain-app.yml"),/does not match current protected main/);
  assert.throws(()=>assertReleaseMatchesMain(SHA,"", "deploy-authichain-com.yml"),/does not match current protected main/);
});

test("derives the same non-secret database fingerprint format as the runtime attestation",()=>{
  const systemIdentifier="1234567890123456789";
  const databaseName="postgres";
  const expected="sha256:"+createHash("sha256")
    .update(systemIdentifier+":"+databaseName).digest("hex").slice(0,20);
  assert.equal(safeDatabaseIdentityFingerprint(systemIdentifier,databaseName),expected);
  assert.throws(()=>safeDatabaseIdentityFingerprint("bad",databaseName),/identity pins are malformed/);
});

test("requires both live runtime connections to match the independent database-gate fingerprint",()=>{
  const fingerprint="sha256:"+"b".repeat(20);
  const body={
    verified:true,
    deployedVersion:SHA,
    checkedAt:new Date().toISOString(),
    connections:{
      databaseUrl:{path:"postgres-js:getDb",identity:fingerprint,verified:true},
      webhookSupabase:{path:"stripe-webhook:supabase-js",identity:fingerprint,verified:true},
    },
  };
  assert.equal(assertAttestationResult(body,SHA,fingerprint),true);
  assert.throws(()=>assertAttestationResult(body,SHA,"sha256:"+"c".repeat(20)),/fingerprints do not match/);
  assert.throws(()=>assertAttestationResult(body,SHA),/version, identity/);
});

test("requires the dispatched SHA to equal current protected main",()=>{
  assert.equal(assertDispatchMatchesMain(SHA,SHA),true);
  assert.throws(()=>assertDispatchMatchesMain("b".repeat(40),SHA),/dispatch SHA/);
  assert.throws(()=>assertDispatchMatchesMain("",SHA),/dispatch SHA/);
});

test("requires the latest workflow run to be completed successfully",()=>{
  const success=assertLatestSuccessfulRun([
    run(13,13,"2026-12-20T09:00:00Z","success"),
    run(12,12,"2026-12-19T09:00:00Z","success"),
  ],{workflow:"deploy-authichain-app.yml"});
  assert.equal(success.runNumber,13);
  assert.throws(()=>assertLatestSuccessfulRun([
    run(13,13,"2026-12-20T09:00:00Z","failure"),
    run(12,12,"2026-12-19T09:00:00Z","success"),
  ],{workflow:"deploy-authichain-app.yml"}),/not a completed success/);
});

test("the current authichain-com dispatch is skipped but a previous failure still blocks",()=>{
  const runs=[
    run(20,20,"2026-12-20T10:00:00Z","success","in_progress"),
    run(19,19,"2026-12-20T09:00:00Z","success"),
    run(18,18,"2026-12-19T09:00:00Z","failure"),
  ];
  assert.equal(assertLatestSuccessfulRun(runs,{
    workflow:"deploy-authichain-com.yml",currentRunId:20,excludeCurrent:true,
  }).runNumber,19);
  assert.throws(()=>assertLatestSuccessfulRun([
    runs[0],runs[1],{...runs[2],created_at:"2026-12-20T09:30:00Z"},
  ],{
    workflow:"deploy-authichain-com.yml",currentRunId:20,excludeCurrent:true,
  }),/not a completed success/);
});
