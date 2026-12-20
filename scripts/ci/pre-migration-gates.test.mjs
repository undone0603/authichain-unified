import {test} from "node:test";
import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";
import {
  assertAnonymousDenied,
  assertLatestSuccessfulRun,
  assertReleaseMatchesMain,
  assertNoAuthBypassSourceMatches,
  assertOnlyMainProtected,
  assertSupabaseTarget,
  ANON_SERVICE_ROLE_FALLBACK_PATTERN,
  PRODUCTION_SOURCE_SCAN_EXCLUDES,
  verifyProductionSourceHasNoKnownBypass,
} from "./pre-migration-gates.mjs";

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

test("the source-scan regex catches service-role/anon fallbacks but not URL-presence guards",()=>{
  const matches=(source)=>spawnSync("grep",["-E","-q",ANON_SERVICE_ROLE_FALLBACK_PATTERN],{
    input:source,encoding:"utf8",
  });
  assert.equal(matches("process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY\n").status,0);
  assert.equal(matches("process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY\n").status,0);
  assert.equal(matches("process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY\n").status,0);
  assert.equal(matches("if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;\n").status,1);
  assert.equal(matches("const service = process.env.SUPABASE_SERVICE_ROLE_KEY;\n").status,1);
});

test("the production source scan includes all tracked runtime roots and excludes test/docs scaffolding",()=>{
  const calls=[];
  const execImpl=(command,args,options)=>{
    calls.push({command,args,options});
    return {status:1,stdout:"",stderr:""};
  };
  assert.equal(verifyProductionSourceHasNoKnownBypass(execImpl),true);
  assert.equal(calls.length,2);
  for (const call of calls) {
    assert.equal(call.command,"git");
    assert.ok(call.args.includes("grep"));
    const paths=call.args.slice(call.args.indexOf("--")+1);
    assert.ok(paths.includes("."));
    assert.ok(paths.includes(":(exclude)**/*.md"));
    assert.ok(paths.includes(":(exclude)**/*.test.*"));
    assert.ok(paths.includes(":(exclude)**/fixtures/**"));
    assert.deepEqual(
      paths.filter(path=>/^:\(exclude\)(src|server|workers|worker-app|worker|api|agentz|mcp|apps|packages|libs)(\/|$)/.test(path)),
      [],
    );
  }
  assert.ok(PRODUCTION_SOURCE_SCAN_EXCLUDES.includes(":(exclude)**/__tests__/**"));
});

test("accepts a project-matched direct Supabase database URL and REST URL",()=>{
  const result=assertSupabaseTarget({
    dbUrl:"postgresql://postgres:secret@db."+REF+".supabase.co:5432/postgres?sslmode=require",
    projectRef:REF,expectedRef:REF,
    supabaseUrl:"https://"+REF+".supabase.co",
    anonKey:"public-anon-key-with-enough-characters",
  });
  assert.deepEqual(result,{projectRef:REF});
});

test("accepts the project-matched Supabase transaction pooler URL",()=>{
  assert.doesNotThrow(()=>assertSupabaseTarget({
    dbUrl:"postgresql://postgres."+REF+":secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require",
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
