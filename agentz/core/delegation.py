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
from urllib.parse import urlparse
from typing import Any

from eth_abi import encode
from web3 import Web3

ROOT = Path("/run/agentz/authority")
CONFIG = ROOT / "authority.json"
DELEGATION = ROOT / "delegation.json"
MAX_BYTES = 65536
EXPECTED_OWNER_WALLET = "0xC0D26735fd9e868eacc60400ef3171Fa4161177f"
EXPECTED_CHAIN_ID = 8453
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
    if not re.fullmatch(r"0x[0-9a-f]{64}", d["delegation_id"]):
        raise ValueError("delegation id must be canonical bytes32")
    if not re.fullmatch(r"0x[0-9a-f]{64}", d["nonce"]):
        raise ValueError("nonce must be canonical bytes32")
    did = bytes.fromhex(d["delegation_id"][2:])
    nonce = bytes.fromhex(d["nonce"][2:])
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
                   digest: bytes, signature_wrapper: bytes) -> bool:
    w3 = Web3(Web3.HTTPProvider(rpc_url, request_kwargs={"timeout": 4}))
    if w3.eth.chain_id != chain_id or not w3.eth.get_code(Web3.to_checksum_address(wallet)):
        return False
    contract = w3.eth.contract(address=Web3.to_checksum_address(wallet), abi=ABI)
    result = contract.functions.isValidSignature(digest, signature_wrapper).call()
    return bytes(result)[:4] == MAGIC


def verify_owner_delegation(d: dict[str, Any], config: dict[str, Any],
                            workflow_id: str, now: int) -> str | None:
    required = {"delegation_id","subject_did","audience","scopes","not_before",
                "expires_at","nonce","owner_index","signature_data"}
    if set(d) != required:
        return "delegation schema invalid"
    try:
        if (Web3.to_checksum_address(config["owner_wallet"]) != EXPECTED_OWNER_WALLET or
                int(config["chain_id"]) != EXPECTED_CHAIN_ID):
            return "owner wallet or chain does not match the reviewed trust root"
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
        if type(d["owner_index"]) is not int or d["owner_index"] < 0:
            return "Coinbase Smart Wallet owner index invalid"
        signature_data = bytes.fromhex(d["signature_data"].removeprefix("0x"))
        if not signature_data:
            return "owner signature data missing"
        # Coinbase Smart Wallet expects ABI-encoded SignatureWrapper(ownerIndex, signatureData).
        # Its ERC-1271 implementation applies its own replaySafeHash to digest.
        signature_wrapper = encode(["uint256", "bytes"], [d["owner_index"], signature_data])
        digest = delegation_digest(d, int(config["chain_id"]), config["owner_wallet"])
        urls = config["rpc_urls"]
        if not isinstance(urls, list) or len(urls) != 2:
            return "exactly two independent Base RPC endpoints are required"
        hosts = {urlparse(u).hostname.lower() for u in urls if isinstance(u, str) and urlparse(u).scheme == "https" and urlparse(u).hostname}
        if len(hosts) != len(urls):
            return "RPC endpoints must use distinct hosts"
        results = [_erc1271_valid(u, int(config["chain_id"]), config["owner_wallet"], digest, signature_wrapper) for u in urls]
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
        timestamp = now if now is not None else int(time.time())
        reason = verify_owner_delegation(delegation, config, workflow_id, timestamp)
        if reason:
            return reason
        from agentz.core.revocation import verify_revocation_state
        return verify_revocation_state(config, delegation["delegation_id"], timestamp)
    except Exception:
        return "owner delegation or revocation state unavailable"
