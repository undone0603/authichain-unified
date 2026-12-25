//! EXPERIMENTAL post-quantum receipt co-signatures for AuthiChain.
//!
//! A raw C-ABI WebAssembly module (no wasm-bindgen, no imports) wrapping
//! Temper's CPU crypto provider (temper-rs 0.7.0, Apache-2.0, Sing-Security):
//!
//! * ML-DSA-65        (FIPS 204, pure, empty context, deterministic signing)
//! * SLH-DSA-SHA2-128f (FIPS 205, pure, empty context, deterministic signing)
//!
//! The Ed25519 JWS stays the authoritative receipt signature. These
//! signatures are additive and labelled experimental by the TypeScript layer.
//!
//! Secret layout (97 bytes, never committed; a Worker secret later):
//!   [0]      = 0x01 (layout version)
//!   [1..33]  = ML-DSA-65 seed (Temper stores the FIPS 204 xi seed as the sk)
//!   [33..97] = SLH-DSA-SHA2-128f secret key (sk_seed||sk_prf||pk_seed||pk_root)
//!
//! Randomness: wasm32-unknown-unknown has no OS RNG, and Temper's alloc-only
//! `TemperEntropy::new()` falls back to a zero-fill getrandom there. This
//! module never calls it. Key generation seeds Temper's BLAKE3 pool + ChaCha20
//! DRBG through `TemperEntropy::from_sources` with 64 bytes the host supplies
//! from `crypto.getRandomValues`.

use std::sync::Mutex;

use temper::entropy_source::{EntropyError, EntropySource};
use temper::{TemperEntropy, generate_keypair, get_crypto_provider};

pub const SECRET_VERSION: u8 = 0x01;
pub const SECRET_LEN: usize = 97;
pub const MLDSA_SEED_LEN: usize = 32;
pub const SLHDSA_SK_LEN: usize = 64;
pub const MLDSA_PK_LEN: usize = 1952;
pub const SLHDSA_PK_LEN: usize = 32;
pub const MLDSA_SIG_LEN: usize = 3309;
pub const SLHDSA_SIG_LEN: usize = 17088;
pub const HOST_ENTROPY_LEN: usize = 64;

pub const ALG_MLDSA65: u32 = 1;
pub const ALG_SLHDSA_SHA2_128F: u32 = 2;

// Error codes returned as negative i32.
pub const ERR_BAD_INPUT: i32 = -1;
pub const ERR_BAD_SECRET: i32 = -2;
pub const ERR_BAD_ALG: i32 = -3;
pub const ERR_CRYPTO: i32 = -4;

/// Host-supplied entropy, consumed once by Temper's pool.
struct HostEntropy<'a> {
	bytes: &'a [u8],
	used: bool,
}

impl EntropySource for HostEntropy<'_> {
	fn name(&self) -> &str {
		"host-crypto-getRandomValues"
	}
	fn fill_entropy(&mut self, buf: &mut [u8]) -> Result<usize, EntropyError> {
		if self.used {
			return Ok(0);
		}
		let n = core::cmp::min(buf.len(), self.bytes.len());
		buf[..n].copy_from_slice(&self.bytes[..n]);
		self.used = true;
		Ok(n)
	}
	fn is_available(&self) -> bool {
		!self.used
	}
}

fn rng_from_host(entropy: &[u8]) -> Result<TemperEntropy, i32> {
	if entropy.len() < 32 {
		return Err(ERR_BAD_INPUT);
	}
	let mut src = HostEntropy { bytes: entropy, used: false };
	let mut sources: [&mut dyn EntropySource; 1] = [&mut src];
	TemperEntropy::from_sources(&mut sources).map_err(|_| ERR_CRYPTO)
}

// ------------------------------------------------------------ pure Rust API

/// Fresh keypair. Returns (secret[97], mldsa_pk[1952], slhdsa_pk[32]).
pub fn keygen(host_entropy: &[u8]) -> Result<(Vec<u8>, Vec<u8>, Vec<u8>), i32> {
	let mut rng = rng_from_host(host_entropy)?;
	let kp = generate_keypair(&mut rng, "authichain-receipts-pq").map_err(|_| ERR_CRYPTO)?;
	if kp.mldsa_secret_key.len() != MLDSA_SEED_LEN || kp.slhdsa_secret_key.len() != SLHDSA_SK_LEN {
		return Err(ERR_CRYPTO);
	}
	let mut secret = Vec::with_capacity(SECRET_LEN);
	secret.push(SECRET_VERSION);
	secret.extend_from_slice(&kp.mldsa_secret_key);
	secret.extend_from_slice(&kp.slhdsa_secret_key);
	Ok((secret, kp.mldsa_public_key.clone(), kp.slhdsa_public_key.clone()))
}

fn split_secret(secret: &[u8]) -> Result<(&[u8], &[u8]), i32> {
	if secret.len() != SECRET_LEN || secret[0] != SECRET_VERSION {
		return Err(ERR_BAD_SECRET);
	}
	Ok((&secret[1..1 + MLDSA_SEED_LEN], &secret[1 + MLDSA_SEED_LEN..]))
}

/// Public keys derived from the secret: (mldsa_pk[1952], slhdsa_pk[32]).
pub fn public_keys(secret: &[u8]) -> Result<(Vec<u8>, Vec<u8>), i32> {
	use ml_dsa::{KeyGen, MlDsa65};
	let (mldsa_seed, slhdsa_sk) = split_secret(secret)?;
	let seed = ml_dsa::Seed::try_from(mldsa_seed).map_err(|_| ERR_BAD_SECRET)?;
	let kp = MlDsa65::from_seed(&seed);
	let mldsa_pk = kp.verifying_key().encode().as_slice().to_vec();
	// FIPS 205 sk = sk_seed || sk_prf || pk_seed || pk_root; pk = pk_seed || pk_root.
	let slhdsa_pk = slhdsa_sk[SLHDSA_SK_LEN - SLHDSA_PK_LEN..].to_vec();
	Ok((mldsa_pk, slhdsa_pk))
}

/// Sign `msg` with one algorithm. `host_entropy` (>= 32 bytes) seeds the RNG
/// Temper's provider API takes; the CPU provider's signers are deterministic
/// and ignore it today.
pub fn sign(alg: u32, secret: &[u8], msg: &[u8], host_entropy: &[u8]) -> Result<Vec<u8>, i32> {
	let (mldsa_seed, slhdsa_sk) = split_secret(secret)?;
	let mut rng = rng_from_host(host_entropy)?;
	let provider = get_crypto_provider();
	let sig = match alg {
		ALG_MLDSA65 => provider.mldsa_sign(mldsa_seed, msg, &mut rng),
		ALG_SLHDSA_SHA2_128F => provider.slhdsa_sign(slhdsa_sk, msg, &mut rng),
		_ => return Err(ERR_BAD_ALG),
	};
	sig.map_err(|_| ERR_CRYPTO)
}

pub fn verify(alg: u32, pk: &[u8], msg: &[u8], sig: &[u8]) -> Result<bool, i32> {
	let provider = get_crypto_provider();
	match alg {
		ALG_MLDSA65 => Ok(pk.len() == MLDSA_PK_LEN && sig.len() == MLDSA_SIG_LEN && provider.mldsa_verify(pk, msg, sig)),
		ALG_SLHDSA_SHA2_128F => {
			Ok(pk.len() == SLHDSA_PK_LEN && sig.len() == SLHDSA_SIG_LEN && provider.slhdsa_verify(pk, msg, sig))
		}
		_ => Err(ERR_BAD_ALG),
	}
}

// ------------------------------------------------------------- C-ABI glue
//
// Calling convention: inputs are copied into buffers from pq_alloc; every
// call that produces bytes stores them in one result buffer and returns its
// length (>= 0) or a negative error code. Read it with pq_result_ptr.

static RESULT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

fn set_result(bytes: Vec<u8>) -> i32 {
	let len = bytes.len() as i32;
	let mut r = RESULT.lock().unwrap_or_else(|e| e.into_inner());
	zero(&mut r);
	*r = bytes;
	len
}

fn zero(v: &mut Vec<u8>) {
	for b in v.iter_mut() {
		// Volatile so the compiler keeps the wipe.
		unsafe { core::ptr::write_volatile(b, 0) };
	}
}

/// # Safety
/// Caller passes a pointer/length pair from `pq_alloc` (or len 0).
unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
	if len == 0 || ptr.is_null() {
		&[]
	} else {
		unsafe { core::slice::from_raw_parts(ptr, len) }
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn pq_alloc(len: usize) -> *mut u8 {
	let mut v: Vec<u8> = Vec::with_capacity(len.max(1));
	let p = v.as_mut_ptr();
	core::mem::forget(v);
	p
}

/// # Safety
/// `ptr`/`cap` must come from `pq_alloc(cap)`. The buffer is wiped first.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pq_free(ptr: *mut u8, cap: usize) {
	if ptr.is_null() {
		return;
	}
	let cap = cap.max(1);
	unsafe {
		for i in 0..cap {
			core::ptr::write_volatile(ptr.add(i), 0);
		}
		drop(Vec::from_raw_parts(ptr, 0, cap));
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn pq_result_ptr() -> *const u8 {
	RESULT.lock().unwrap_or_else(|e| e.into_inner()).as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn pq_result_clear() {
	let mut r = RESULT.lock().unwrap_or_else(|e| e.into_inner());
	zero(&mut r);
	r.clear();
}

/// Result: secret[97] || mldsa_pk[1952] || slhdsa_pk[32].
///
/// # Safety
/// See `input`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pq_keygen(ent_ptr: *const u8, ent_len: usize) -> i32 {
	let ent = unsafe { input(ent_ptr, ent_len) };
	match keygen(ent) {
		Ok((mut s, m, h)) => {
			let mut out = Vec::with_capacity(s.len() + m.len() + h.len());
			out.extend_from_slice(&s);
			out.extend_from_slice(&m);
			out.extend_from_slice(&h);
			zero(&mut s);
			set_result(out)
		}
		Err(e) => e,
	}
}

/// Result: mldsa_pk[1952] || slhdsa_pk[32].
///
/// # Safety
/// See `input`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pq_public_keys(sk_ptr: *const u8, sk_len: usize) -> i32 {
	let sk = unsafe { input(sk_ptr, sk_len) };
	match public_keys(sk) {
		Ok((m, h)) => {
			let mut out = m;
			out.extend_from_slice(&h);
			set_result(out)
		}
		Err(e) => e,
	}
}

/// # Safety
/// See `input`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pq_sign(
	alg: u32,
	sk_ptr: *const u8,
	sk_len: usize,
	msg_ptr: *const u8,
	msg_len: usize,
	ent_ptr: *const u8,
	ent_len: usize,
) -> i32 {
	let (sk, msg, ent) = unsafe { (input(sk_ptr, sk_len), input(msg_ptr, msg_len), input(ent_ptr, ent_len)) };
	match sign(alg, sk, msg, ent) {
		Ok(sig) => set_result(sig),
		Err(e) => e,
	}
}

/// Returns 1 valid, 0 invalid, negative on bad algorithm.
///
/// # Safety
/// See `input`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pq_verify(
	alg: u32,
	pk_ptr: *const u8,
	pk_len: usize,
	msg_ptr: *const u8,
	msg_len: usize,
	sig_ptr: *const u8,
	sig_len: usize,
) -> i32 {
	let (pk, msg, sig) = unsafe { (input(pk_ptr, pk_len), input(msg_ptr, msg_len), input(sig_ptr, sig_len)) };
	match verify(alg, pk, msg, sig) {
		Ok(true) => 1,
		Ok(false) => 0,
		Err(e) => e,
	}
}

/// Result: BLAKE3(data)[32] (Temper's key-id hash).
///
/// # Safety
/// See `input`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pq_blake3(ptr: *const u8, len: usize) -> i32 {
	let data = unsafe { input(ptr, len) };
	set_result(blake3::hash(data).as_bytes().to_vec())
}

#[cfg(test)]
mod tests {
	use super::*;

	const ENT: [u8; 64] = [7u8; 64];

	#[test]
	fn keygen_layout_and_public_keys_match() {
		let (secret, mpk, spk) = keygen(&ENT).unwrap();
		assert_eq!(secret.len(), SECRET_LEN);
		assert_eq!(secret[0], SECRET_VERSION);
		assert_eq!(mpk.len(), MLDSA_PK_LEN);
		assert_eq!(spk.len(), SLHDSA_PK_LEN);
		let (m2, s2) = public_keys(&secret).unwrap();
		assert_eq!(m2, mpk);
		assert_eq!(s2, spk);
	}

	#[test]
	fn different_entropy_different_keys() {
		let (a, ..) = keygen(&[1u8; 64]).unwrap();
		let (b, ..) = keygen(&[2u8; 64]).unwrap();
		assert_ne!(a, b);
	}

	#[test]
	fn round_trip_and_tamper_both_algs() {
		let (secret, mpk, spk) = keygen(&ENT).unwrap();
		let msg = b"authichain-pq-receipt/v1\nheader.payload.sig";
		for (alg, pk, len) in [(ALG_MLDSA65, &mpk, MLDSA_SIG_LEN), (ALG_SLHDSA_SHA2_128F, &spk, SLHDSA_SIG_LEN)] {
			let sig = sign(alg, &secret, msg, &[9u8; 32]).unwrap();
			assert_eq!(sig.len(), len);
			assert!(verify(alg, pk, msg, &sig).unwrap());
			let mut bad = msg.to_vec();
			bad[0] ^= 1;
			assert!(!verify(alg, pk, &bad, &sig).unwrap());
			let mut bad_sig = sig.clone();
			bad_sig[10] ^= 1;
			assert!(!verify(alg, pk, msg, &bad_sig).unwrap());
		}
	}

	#[test]
	fn rejects_bad_secret_and_alg() {
		assert_eq!(public_keys(&[0u8; 96]).unwrap_err(), ERR_BAD_SECRET);
		let mut s = vec![0u8; SECRET_LEN];
		s[0] = 2;
		assert_eq!(sign(ALG_MLDSA65, &s, b"x", &ENT).unwrap_err(), ERR_BAD_SECRET);
		let (secret, ..) = keygen(&ENT).unwrap();
		assert_eq!(sign(9, &secret, b"x", &ENT).unwrap_err(), ERR_BAD_ALG);
		assert_eq!(sign(ALG_MLDSA65, &secret, b"x", &[0u8; 8]).unwrap_err(), ERR_BAD_INPUT);
	}
}
