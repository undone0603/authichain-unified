import { createHash } from "node:crypto";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const attest = async (items,collectorId,attestEvidence) => Promise.all(items.map(async item=>{ const e={...item,collectorId}; return typeof attestEvidence==="function" ? attestEvidence(e) : e; }));
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const hex = (v,n=64) => typeof v === "string" && v.length === n && /^[0-9a-f]+$/i.test(v);
const safeUrl = (value, allowedHosts) => {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.username || u.password || !allowedHosts.includes(u.hostname.toLowerCase()))
    throw new Error("url_not_in_https_allowlist");
  return u;
};
async function readBounded(response, maxBytes) {
  if (!response.ok) throw new Error("upstream_http_" + response.status);
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new Error("upstream_body_too_large");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxBytes) throw new Error("upstream_body_too_large");
  return bytes;
}

/** Independently retrieves a pinned GitHub commit and its exact-SHA CI/check evidence. */
export async function collectGitHubEvidence({ owner, repo, commitSha, token, expectedMaintainerLogin, fetchImpl = fetch, maxBytes = 2_000_000, attestEvidence }) {
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo) || !hex(commitSha,40) && !hex(commitSha,64))
    throw new Error("invalid_github_target");
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const headers = { accept:"application/vnd.github+json", "x-github-api-version":"2022-11-28" };
  if (token) headers.authorization = "Bearer " + token;
  const get = async path => {
    const response = await fetchImpl(base + path,{headers,redirect:"error"});
    return readBounded(response,maxBytes);
  };
  const commitBytes = await get(`/commits/${commitSha}`);
  const commit = JSON.parse(commitBytes.toString("utf8"));
  if (commit.sha?.toLowerCase() !== commitSha.toLowerCase()) throw new Error("github_commit_sha_mismatch");
  const [checksBytes,statusBytes] = await Promise.all([
    get(`/commits/${commitSha}/check-runs?per_page=100`),
    get(`/commits/${commitSha}/status`)
  ]);
  const checks = JSON.parse(checksBytes.toString("utf8"));
  const status = JSON.parse(statusBytes.toString("utf8"));
  const allChecks = Array.isArray(checks.check_runs) ? checks.check_runs : [];
  const checkPass = allChecks.length > 0 && allChecks.every(x => x.head_sha?.toLowerCase() === commitSha.toLowerCase() && x.status === "completed" && x.conclusion === "success");
  const statusPass = status.state === "success" && (status.statuses ?? []).every(x => x.state === "success");
  const evidence = [
    {id:"github-commit-"+commitSha,kind:"commit_history",sourceUrl:base+"/commits/"+commitSha,content:commitBytes,mediaType:"application/json"},
    {id:"github-checks-"+commitSha,kind:"ci_run",sourceUrl:base+"/commits/"+commitSha+"/check-runs",content:checksBytes,mediaType:"application/json"},
    {id:"github-status-"+commitSha,kind:"ci_status",sourceUrl:base+"/commits/"+commitSha+"/status",content:statusBytes,mediaType:"application/json"}
  ].map(x=>({...x,sha256:sha256(x.content),byteLength:x.content.length,contentBase64:x.content.toString("base64"),observedAt:new Date().toISOString()}));
  if (expectedMaintainerLogin) {
    if (!token) throw new Error("github_maintainer_check_requires_user_token");
    const [userResponse,repositoryBytes]=await Promise.all([fetchImpl("https://api.github.com/user",{headers,redirect:"error"}),get("")]);
    const userBytes=await readBounded(userResponse,maxBytes);
    const user=JSON.parse(userBytes.toString("utf8")), repository=JSON.parse(repositoryBytes.toString("utf8"));
    if (user.login?.toLowerCase()!==expectedMaintainerLogin.toLowerCase()) throw new Error("github_maintainer_identity_mismatch");
    if (repository.owner?.login?.toLowerCase()!==owner.toLowerCase()) throw new Error("github_repository_owner_mismatch");
    if (repository.permissions?.admin===true || repository.permissions?.maintain===true) {
      const proof=Buffer.from(JSON.stringify({authenticatedLogin:user.login,repository:repository.full_name,permissions:repository.permissions,checkedCommit:commitSha}));
      evidence.push({id:"github-maintainer-"+commitSha,kind:"maintainer_authorization",sourceUrl:base,mediaType:"application/json",content:proof,sha256:sha256(proof),byteLength:proof.length,contentBase64:proof.toString("base64"),observedAt:new Date().toISOString()});
    }
  }
  if (commit.commit?.verification?.verified === true) evidence.push({...evidence[0],id:"github-signed-commit-"+commitSha,kind:"signed_commit"});
  const attested=await attest(evidence,"authichain.github.v1",attestEvidence);
  return {collector:"authichain.github.v1",independentFetch:true,commitSha:commit.sha,ciConclusion:checkPass && statusPass ? "success" : "not_verified",evidence:attested};
}

/** Fetches allowlisted HTTPS documentation without following redirects or trusting submitted snapshots. */
export async function collectDocumentationEvidence({ urls, allowedHosts, fetchImpl = fetch, maxBytes = 1_000_000, attestEvidence }) {
  if (!Array.isArray(urls) || !Array.isArray(allowedHosts) || !allowedHosts.length) throw new Error("documentation_allowlist_required");
  const evidence = [];
  for (const raw of [...new Set(urls)]) {
    const u = safeUrl(raw,allowedHosts);
    const response = await fetchImpl(u.href,{method:"GET",redirect:"error",headers:{accept:"text/html,application/json,text/plain,application/pdf"}});
    const bytes = await readBounded(response,maxBytes);
    const item = {id:"docs-"+sha256(Buffer.from(u.href)).slice(0,20),kind:"official_documentation",sourceUrl:u.href,observedAt:new Date().toISOString(),mediaType:response.headers.get("content-type") || "application/octet-stream",byteLength:bytes.length,sha256:sha256(bytes),contentBase64:bytes.toString("base64")};
    evidence.push(item);
  }
  return {collector:"authichain.docs.v1",independentFetch:true,evidence:await attest(evidence,"authichain.docs.v1",attestEvidence)};
}

/**
 * Reads chain identity, transaction receipt and canonical block from a configured RPC endpoint.
 * A protocolDecoder must independently decode x402 payment/request correlation from receipt logs;
 * generic native/token transfers are never promoted to protocol settlements.
 */
export async function collectRpcEvidence({ rpcUrl, allowedRpcOrigins, expectedChainId, transactionHash, finalityDepth = 12, protocolDecoder, fetchImpl = fetch, attestEvidence, evidenceIdPrefix = "", collectorOperator = null }) {
  const u = safeUrl(rpcUrl,allowedRpcOrigins);
  if (!Number.isSafeInteger(expectedChainId) || expectedChainId <= 0 || !Number.isSafeInteger(finalityDepth) || finalityDepth < 1 || !hex(transactionHash)) throw new Error("invalid_rpc_target");
  const call = async (method,params) => {
    const response = await fetchImpl(u.href,{method:"POST",redirect:"error",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
    const raw = await readBounded(response,1_000_000);
    const body = JSON.parse(raw.toString("utf8"));
    if (body.jsonrpc!=="2.0" || body.id!==1 || body.error || !("result" in body)) throw new Error("rpc_call_failed:"+method);
    return {value:body.result,raw};
  };
  const chain = await call("eth_chainId",[]);
  const actualChainId = Number(BigInt(chain.value));
  if (actualChainId !== expectedChainId) throw new Error("rpc_chain_id_mismatch");
  const receiptResult = await call("eth_getTransactionReceipt",[transactionHash]);
  const receipt = receiptResult.value;
  if (!receipt || receipt.transactionHash?.toLowerCase() !== transactionHash.toLowerCase()) throw new Error("rpc_receipt_missing_or_hash_mismatch");
  if (receipt.status !== "0x1") throw new Error("rpc_transaction_not_successful");
  const blockResult = await call("eth_getBlockByNumber",[receipt.blockNumber,false]);
  const block = blockResult.value;
  if (!block || block.hash?.toLowerCase() !== receipt.blockHash?.toLowerCase()) throw new Error("rpc_receipt_block_not_canonical");
  const latestResult = await call("eth_getBlockByNumber",["latest",false]);
  const latest = latestResult.value;
  const confirmations = Number(BigInt(latest.number) - BigInt(receipt.blockNumber) + 1n);
  if (!Number.isSafeInteger(confirmations) || confirmations < finalityDepth) throw new Error("rpc_finality_not_reached");
  if (typeof protocolDecoder !== "function") throw new Error("independent_x402_protocol_decoder_required");
  const protocol = await protocolDecoder({chainId:actualChainId,transactionHash:receipt.transactionHash,receipt,block,latest});
  if (!protocol || protocol.protocol !== "x402" || protocol.status !== "settled" || protocol.chainId !== actualChainId ||
      protocol.transactionHash?.toLowerCase() !== transactionHash.toLowerCase() || typeof protocol.paymentRequestId!=="string" || !protocol.paymentRequestId || typeof protocol.asset!=="string" || !protocol.asset || typeof protocol.amount!=="string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(protocol.amount) || Number(protocol.amount)<=0)
    throw new Error("x402_protocol_receipt_not_verified");
  const rpcObservation = {chainId:actualChainId,transactionHash:receipt.transactionHash,blockNumber:Number(BigInt(receipt.blockNumber)),blockHash:receipt.blockHash,confirmations,finalized:true};
  const settlementReceipt = {...protocol,finalized:true,blockNumber:rpcObservation.blockNumber,blockHash:receipt.blockHash};
  const pack = (id,kind,value) => { const bytes=jsonBytes(value); return {id:evidenceIdPrefix+id,kind,collectorOperator,sourceUrl:u.href,observedAt:new Date().toISOString(),mediaType:"application/json",byteLength:bytes.length,sha256:sha256(bytes),contentBase64:bytes.toString("base64")}; };
  const evidence=[pack("rpc-"+transactionHash,"rpc_observation",rpcObservation),pack("x402-receipt-"+transactionHash,"protocol_settlement_receipt",settlementReceipt)];
  return {collector:"authichain.rpc.v1",independentFetch:true,network:{chainId:actualChainId,transactionHash,blockNumber:rpcObservation.blockNumber},evidence:await attest(evidence,"authichain.rpc.v1",attestEvidence)};
}

/** Requires agreement from separately administered RPC operators before treating an observation as corroborated. */
export async function collectRpcQuorum({ providers, minimumIndependentProviders = 2, fetchImpl = fetch, protocolDecoder, attestEvidence }) {
  if (!Array.isArray(providers) || providers.length < minimumIndependentProviders || minimumIndependentProviders < 2)
    throw new Error("independent_rpc_quorum_not_configured");
  const operators = providers.map(p=>p.operatorId);
  if (operators.some(x=>typeof x!=="string" || !x.trim()) || new Set(operators).size !== operators.length)
    throw new Error("rpc_operator_independence_not_established");
  const origins=providers.map(p=>new URL(p.rpcUrl).origin);
  if (new Set(origins).size!==origins.length) throw new Error("rpc_provider_origins_must_be_distinct");
  const results = await Promise.all(providers.map(p=>collectRpcEvidence({...p,fetchImpl,protocolDecoder,attestEvidence,evidenceIdPrefix:p.operatorId+"-",collectorOperator:p.operatorId})));
  const canonical = results.map(r=>JSON.stringify({network:r.network,receipt:r.evidence.find(e=>e.kind==="protocol_settlement_receipt")?.sha256}));
  if (new Set(canonical).size !== 1) throw new Error("rpc_provider_disagreement");
  return {collector:"authichain.rpc-quorum.v1",independentProviderCount:results.length,operatorIds:operators,evidence:results.flatMap(r=>r.evidence)};
};
