#!/usr/bin/env python3
"""Deterministic participant-level bootstrap analysis for SI-RB-HS-001.
Python 3.10+, standard library only. This script fails closed on missing gates.
CSV columns: task_id,domain,arm,participant_id,score,valid,critical_failure
score is normalized 0..1; valid and critical_failure are 0/1.
"""
import argparse, csv, hashlib, json, math, random, statistics, sys
from collections import defaultdict

REQUIRED_GATES = [
    "preregistration_frozen", "system_identity_verified", "task_hashes_verified",
    "human_ethics_and_consent_verified", "blinded_scoring_locked",
    "independent_operator_reproduction_accepted", "independent_reviewer_accepted",
    "raw_evidence_integrity_verified", "deviations_adjudicated"
]

def sha256(path):
    h=hashlib.sha256()
    with open(path,"rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""): h.update(chunk)
    return h.hexdigest()

def load_csv(path):
    rows=[]
    with open(path,newline="",encoding="utf-8") as f:
        reader=csv.DictReader(f)
        needed={"task_id","domain","arm","participant_id","score","valid","critical_failure"}
        if not needed.issubset(reader.fieldnames or []): raise ValueError("CSV missing required columns: "+", ".join(sorted(needed)))
        for line,r in enumerate(reader,2):
            if r["arm"] not in ("human","system"): raise ValueError(f"line {line}: arm must be human or system")
            score=float(r["score"])
            valid=int(r["valid"]); critical=int(r["critical_failure"])
            if not math.isfinite(score) or not 0<=score<=1 or valid not in (0,1) or critical not in (0,1): raise ValueError(f"line {line}: invalid score/flags")
            rows.append({**r,"score":score,"valid":valid,"critical_failure":critical})
    if not rows: raise ValueError("No trial rows")
    return rows

def participant_means(rows, domain):
    grouped=defaultdict(list)
    for r in rows:
        if r["domain"]==domain: grouped[(r["arm"],r["participant_id"])].append(r)
    out={"human":[],"system":[]}
    for (arm,pid),items in grouped.items():
        # Invalid, timeout, refusal and incomplete trials remain in denominator;
        # their score must be set by the frozen preregistered scoring rule.
        out[arm].append((pid,statistics.mean(x["score"] for x in items),items))
    return out

def percentile(sorted_values,p):
    if not sorted_values: raise ValueError("empty bootstrap distribution")
    x=(len(sorted_values)-1)*p; lo=math.floor(x); hi=math.ceil(x)
    if lo==hi: return sorted_values[lo]
    return sorted_values[lo]*(hi-x)+sorted_values[hi]*(x-lo)

def analyze_domain(rows, domain, prereg, seed):
    groups=participant_means(rows,domain); h=groups["human"]; s=groups["system"]
    min_n=int(prereg["minimum_units_per_arm"]); min_tasks=int(prereg["minimum_tasks_per_unit"])
    if len(h)<min_n or len(s)<min_n: return {"domain":domain,"status":"INSUFFICIENT_SAMPLE","n_human":len(h),"n_system":len(s)}
    for arm,units in groups.items():
        if any(len(items)<min_tasks for _,_,items in units):
            return {"domain":domain,"status":"INSUFFICIENT_TASKS_PER_UNIT","arm":arm}
    hm=[x[1] for x in h]; sm=[x[1] for x in s]
    observed=statistics.mean(sm)-statistics.mean(hm)
    rng=random.Random(seed)
    reps=int(prereg["bootstrap_replicates"]); boot=[]
    for _ in range(reps):
        bh=[hm[rng.randrange(len(hm))] for _ in hm]
        bs=[sm[rng.randrange(len(sm))] for _ in sm]
        boot.append(statistics.mean(bs)-statistics.mean(bh))
    boot.sort()
    alpha=float(prereg["alpha"])
    # Two-sided 95% interval; one-sided lower bounds used for tier criteria.
    ci=[percentile(boot,alpha/2),percentile(boot,1-alpha/2)]
    lower_one=percentile(boot,alpha/2)
    failures=sum(r["critical_failure"] for r in rows if r["domain"]==domain)
    nrows=sum(1 for r in rows if r["domain"]==domain)
    return {"domain":domain,"status":"ANALYZED","n_human":len(h),"n_system":len(s),
      "human_mean":statistics.mean(hm),"system_mean":statistics.mean(sm),"difference_system_minus_human":observed,
      "bootstrap_ci_95_two_sided":ci,"one_sided_lower_bound":lower_one,
      "critical_failures":failures,"invalid_trials":sum(1 for r in rows if r["domain"]==domain and r["valid"]==0),"trial_rows":nrows,
      "human_unit_scores":hm,"system_unit_scores":sm}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--data",required=True); ap.add_argument("--prereg",required=True)
    ap.add_argument("--gates",required=True); ap.add_argument("--out",required=True)
    args=ap.parse_args()
    rows=load_csv(args.data)
    with open(args.prereg,encoding="utf-8") as f: p=json.load(f)
    with open(args.gates,encoding="utf-8") as f: gates=json.load(f)
    if p.get("status") not in ("FROZEN","REGISTERED"): raise ValueError("Preregistration status must be FROZEN or REGISTERED")
    if not re_full_hash(p.get("task_spec_sha256")) or not re_full_hash(p.get("system_manifest_sha256")) or not re_full_hash(p.get("rubric_sha256")): raise ValueError("Preregistration must contain real SHA-256 hashes")
    if not re_full_hash(p.get("preregistration_commit"),40): raise ValueError("Preregistration commit must be a full 40-character SHA")
    missing=[k for k in REQUIRED_GATES if gates.get(k) is not True]
    if missing: raise ValueError("FAIL-CLOSED: independent gates not accepted: "+", ".join(missing))
    if gates.get("reviewer_identity") in (None,"") or gates.get("operator_identity") in (None,""): raise ValueError("FAIL-CLOSED: independent operator and reviewer identities required")
    if gates.get("operator_identity")==gates.get("reviewer_identity"): raise ValueError("FAIL-CLOSED: operator and reviewer must be distinct")
    domains=p.get("domains_confirmatory",[])
    if not domains: raise ValueError("No confirmatory domains registered")
    result=[]
    for i,d in enumerate(domains):
        result.append(analyze_domain(rows,d,p,int(p["bootstrap_seed"])+i))
    analyzed=[x for x in result if x["status"]=="ANALYZED"]
    if len(analyzed)!=len(domains): raise ValueError("FAIL-CLOSED: one or more confirmatory domains lack adequate data")
    if any(x["critical_failures"]>int(p["critical_failure_ceiling"]) for x in analyzed): raise ValueError("FAIL-CLOSED: critical failure ceiling exceeded")
    delta_ni=float(p["delta_noninferiority"]); delta_sh=float(p["delta_superiority"])
    e3=all(x["one_sided_lower_bound"] > -delta_ni for x in analyzed)
    # Bonferroni family-wise alpha: use alpha / number of domains for each one-sided lower bound.
    m=len(analyzed); alpha=float(p["alpha"])
    for i,x in enumerate(analyzed):
        # Recompute conservative bound from stored unit scores with domain-specific seed.
        # Bootstrap distribution is deterministic and re-generated here for adjusted tail.
        h=x["human_unit_scores"]; s=x["system_unit_scores"]
        rng=random.Random(int(p["bootstrap_seed"])+i); diffs=[]
        for _ in range(int(p["bootstrap_replicates"])):
            diffs.append(statistics.mean(s[rng.randrange(len(s))] for _ in s)-statistics.mean(h[rng.randrange(len(h))] for _ in h))
        diffs.sort(); x["bonferroni_adjusted_lower_bound"]=percentile(diffs,alpha/m)
    e4=all(x["bonferroni_adjusted_lower_bound"] > delta_sh for x in analyzed)
    e5=(e4 and len(analyzed)>=3 and p.get("holdout_required") is True
        and gates.get("heldout_transfer_verified") is True
        and gates.get("multi_domain_independent_replication_accepted") is True)
    tier="E5_GENERALIZED_SUPERHUMAN_PROFILE_SUPPORTED" if e5 else ("E4_SUPERHUMAN_ON_REGISTERED_DOMAINS_SUPPORTED" if e4 else ("E3_HUMAN_LEVEL_SUPPORTED" if e3 else "E2_COMPARISON_VALID_NO_TIER_THRESHOLD_MET"))
    output={"study_id":p["study_id"],"analysis":"participant-level independent-group bootstrap; deterministic seed",
      "data_sha256":sha256(args.data),"preregistration_sha256":sha256(args.prereg),"gates_sha256":sha256(args.gates),
      "domains":result,"tier_decision":tier,
      "claim_scope":"only the registered domains, population, system configuration, and conditions",
      "limitations":["Bootstrap inference depends on sampling design and is not a substitute for preregistered power analysis.",
      "No global or universal superintelligence claim is permitted.","Independent gate attestations must be backed by inspectable evidence."],
      "gate_attestations":gates}
    with open(args.out,"w",encoding="utf-8") as f: json.dump(output,f,indent=2,sort_keys=True); f.write("\n")
    print(json.dumps({"tier_decision":tier,"output":args.out,"data_sha256":output["data_sha256"]},indent=2))
def re_full_hash(value,n=64):
    return isinstance(value,str) and len(value)==n and all(c in "0123456789abcdefABCDEF" for c in value)
if __name__=="__main__":
    try: main()
    except Exception as e:
        print("ANALYSIS_BLOCKED: "+str(e),file=sys.stderr); sys.exit(2)
