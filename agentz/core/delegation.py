"""Owner-authorized, scope-limited AgentZ execution delegation.

The owner is a Coinbase Smart Wallet (ERC-1271 contract), not an EOA copied
from a payment address. The owner signs EIP-712 delegation statements; AgentZ
never holds the owner's signing key. Two independently hosted Base RPC
endpoints must agree on chain, wallet contract presence, and ERC-1271 validity.
All trust configuration and artifacts are supplied through root-owned,
read-only /run/agentz/authority mounts. Missing evidence denies execution.
"""
from __future__ import annotations

import json
import os
import re
import stat
from pathlib import Path
from typing import Any

from eth_abi import encode
from web3 import Web3

ROOT = Path("/run/agentz/authority")
CONFIG = ROOT / "authority.json"
DELEGATION = ROOT / "delegation.json"
MAX_BYTES = 65536
MAGIC = bytes.fromhex("1626ba7e")
ABI = [{"type":"function","name":"isValidSignature","stateMutability":"view",
        "inputs":[{"name":"hash","type":"bytes32"},{"name":"signature","type":"bytes"}],
        "outputs":[{"name":"magicValue","type":"bytes4"}]}]

DOMAIN_TYPE = Web3.keccak(text="EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")
DELEGATION_TYPE = Web3.keccak(text="AgentZDelegation(bytes32 delegationId,string subjectDid,string audience,bytes32 scopesHash,uint64 notBefore,uint64 expiresAt,bytes32 nonce)")


def _read_trusted(path: Path) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o222:
            raise PermissionError("authority artifacts must be root-owned, regular, and non-writable")
        if not os.fstatvfs(stream.fileno()).f_flag & os.ST_RDONLY:
            raise PermissionError("authority mount must be read-only")
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("authority artifact too large")
    return raw


def _json(path: Path) -> dict[str, Any]:
    def unique(pairs):
        out = {}
        for k, v in pairs:
            if k in out:
                raise ValueError("duplicate JSON key")
            out[k] = v
        return out
    value = json.loads(_read_trusted(path), object_pairs_hook=unique)
    if not isinstance(value, dict):
        raise ValueError("authority artifact must be an object")
    return value


def delegation_digest(d: dict[str, Any], chain_id: int, wallet: str) -> bytes:
    scopes = d["scopes"]
    if (not isinstance(scopes, list) or not scopes or
            any(not isinstance(s, str) or not re.fullmatch(r"workflow:[a-zA-Z0-9_.:-]{1,160}", s) for s in scopes) or
            len(scopes) != len(set(scopes))):
        raise ValueError("invalid delegation scopes")
    did = bytes.fromhex(d["delegation_id"].removeprefix("0x"))
    nonce = bytes.fromhex(d["nonce"].removeprefix("0x"))
    if len(did) != 32 or len(nonce) != 32:
        raise ValueError("delegation id and nonce must be bytes32")
    domain = Web3.keccak(encode(
        ["bytes32","bytes32","bytes32","uint256","address"],
        [DOMAIN_TYPE, Web3.keccak(text="AuthiChain AgentZ Delegation"),
         Web3.keccak(text="1"), chain_id, Web3.to_checksum_address(wallet)]))
    struct_hash = Web3.keccak(encode(
        ["bytes32","bytes32","bytes32","bytes32","bytes32","uint64","uint64","bytes32"],
        [DELEGATION_TYPE, did, Web3.keccak(text=d["subject_did"]),
         Web3.keccak(text=d["audience"]),
         Web3.keccak(text="\n".join(sorted(scopes))),
         d["not_before"], d["expires_at"], nonce]))
    return Web3.keccak(b"\x19\x01" + domain + struct_hash)


def _erc1271_valid(rpc_url: str, chain_id: int, wallet: str,
                   digest: bytes, signature: bytes) -> bool:
    w3 = Web3(Web3.HTTPProvider(rpc_url, request_kwargs={"timeout": 4}))
    if w3.eth.chain_id != chain_id or not w3.eth.get_code(Web3.to_checksum_address(wallet)):
        return False
    contract = w3.eth.contract(address=Web3.to_checksum_address(wallet), abi=ABI)
    result = contract.functions.isValidSignature(digest, signature).call()
    return bytes(result)[:4] == MAGIC


def verify_owner_delegation(d: dict[str, Any], config: dict[str, Any],
                            workflow_id: str, now: int) -> str | None:
    required = {"delegation_id","subject_did","audience","scopes","not_before",
                "expires_at","nonce","signature"}
    if set(d) != required:
        return "delegation schema invalid"
    try:
        if d["subject_did"] != config["agent_did"] or d["audience"] != config["audience"]:
            return "delegation subject or audience mismatch"
        if type(d["not_before"]) is not int or type(d["expires_at"]) is not int:
            return "delegation time fields invalid"
        if d["not_before"] > now or d["expires_at"] <= now or d["expires_at"] <= d["not_before"]:
            return "delegation not yet valid or expired"
        if d["expires_at"] - d["not_before"] > int(config["max_ttl_seconds"]):
            return "delegation lifetime exceeds policy"
        if f"workflow:{workflow_id}" not in d["scopes"]:
            return "workflow outside delegated scope"
        sig = bytes.fromhex(d["signature"].removeprefix("0x"))
        if not sig:
            return "owner signature missing"
        digest = delegation_digest(d, int(config["chain_id"]), config["owner_wallet"])
        urls = config["rpc_urls"]
        if not isinstance(urls, list) or len(urls) < 2:
            return "two independent Base RPC endpoints are required"
        hosts = {Web3(Web3.HTTPProvider(u)).provider.endpoint_uri.split("/")[2].lower() for u in urls}
        if len(hosts) != len(urls):
            return "RPC endpoints must use distinct hosts"
        results = [_erc1271_valid(u, int(config["chain_id"]), config["owner_wallet"], digest, sig) for u in urls]
        if not all(results):
            return "owner ERC-1271 signature not independently verified"
    except Exception:
        return "owner delegation evidence unavailable or invalid"
    return None


def execution_authority_denial(workflow_id: str, now: int | None = None) -> str | None:
    """Return a fail-closed denial reason; None means all configured checks passed."""
    import time
    try:
        config = _json(CONFIG)
        delegation = _json(DELEGATION)
        reason = verify_owner_delegation(delegation, config, workflow_id, now or int(time.time()))
        if reason:
            return reason
        from agentz.core.revocation import verify_revocation_state
        return verify_revocation_state(config, delegation["delegation_id"], now or int(time.time()))
    except Exception:
        return "owner delegation or revocation state unavailable"
