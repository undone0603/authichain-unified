#!/usr/bin/env python3
"""Self-contained computational implementation and metamorphic verifier for the
Riemann zeta functional equation and completed zeta function xi(s).

Uses only the Python standard library (zero external dependencies).

Formulas:
    zeta(s) = 2^s * pi^(s-1) * sin(pi*s/2) * Gamma(1-s) * zeta(1-s)
    xi(s)   = (1/2) * s * (s - 1) * pi^(-s/2) * Gamma(s/2) * zeta(s) = xi(1 - s)

Methods implemented:
    1. Complex Gamma function via Lanczos approximation (g=7, n=9) + Euler reflection.
    2. Dirichlet eta series accelerated via Borwein's Algorithm 2 (exact int weights).
    3. Euler-Maclaurin summation (exact rational Bernoulli numbers up to B_28).
    4. Analytic continuation into Re(s) < 0 via the functional equation.
    5. Completed zeta function xi(s) with removable-singularity handling at s = 0, 1, -2n.
    6. Three metamorphic self-checking invariants:
       - Cross-region s <-> 1-s residual: |zeta_eta(s) - FE_EM(s)|
       - Completed symmetry residual:     |xi(s) - xi(1 - s)|
       - Critical-line reality invariant: |Im(xi(1/2 + it))|
"""

from __future__ import annotations

import cmath
from fractions import Fraction
import math
from typing import Dict, List, Tuple


# ---------------------------------------------------------------------------
# Complex Gamma function (Lanczos approximation, g=7, 9 coefficients)
# ---------------------------------------------------------------------------
_LANCZOS_G = 7
_LANCZOS_P = (
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
)


def cgamma(z: complex) -> complex:
    """Evaluate the complex Gamma function Gamma(z) to ~15 significant digits."""
    z = complex(z)
    if z.imag == 0.0 and z.real <= 0.0 and z.real == math.floor(z.real):
        raise ValueError(f"Pole of Gamma(z) at non-positive integer z={z}")

    if z.real < 0.5:
        # Euler's reflection formula: Gamma(z) * Gamma(1-z) = pi / sin(pi*z)
        return math.pi / (cmath.sin(math.pi * z) * cgamma(1.0 - z))

    z_shifted = z - 1.0
    x = _LANCZOS_P[0]
    for i in range(1, len(_LANCZOS_P)):
        x += _LANCZOS_P[i] / (z_shifted + i)
    t = z_shifted + _LANCZOS_G + 0.5
    return math.sqrt(2.0 * math.pi) * (t ** (z_shifted + 0.5)) * cmath.exp(-t) * x


# ---------------------------------------------------------------------------
# Exact rational Bernoulli numbers (for Euler-Maclaurin summation)
# ---------------------------------------------------------------------------
def _bernoulli_numbers(max_even_order: int) -> Dict[int, float]:
    """Compute even Bernoulli numbers B_0, B_2, ..., B_{max_even_order}."""
    b: List[Fraction] = [Fraction(0)] * (max_even_order + 1)
    b[0] = Fraction(1)
    for m in range(1, max_even_order + 1):
        if m > 1 and m % 2 == 1:
            b[m] = Fraction(0)
            continue
        s = Fraction(0)
        for k in range(m):
            s += Fraction(math.comb(m + 1, k)) * b[k]
        b[m] = -s / Fraction(m + 1)
    return {k: float(b[k]) for k in range(0, max_even_order + 1, 2)}


_BERNOULLI_EVEN = _bernoulli_numbers(28)


# ---------------------------------------------------------------------------
# Borwein's Algorithm 2 for the Dirichlet eta function
# ---------------------------------------------------------------------------
_BORWEIN_CACHE: Dict[int, Tuple[float, ...]] = {}


def _borwein_weights(n: int) -> Tuple[float, ...]:
    """Precompute exact normalized weights (-1)^k * (d_k - d_n) / d_n.

    Computing d_k - d_n with Python's arbitrary-precision integers prevents
    catastrophic cancellation in IEEE-754 double precision.
    """
    if n in _BORWEIN_CACHE:
        return _BORWEIN_CACHE[n]

    d: List[int] = []
    running = 0
    for k in range(n + 1):
        num = math.factorial(n + k - 1) * (4 ** k)
        den = math.factorial(n - k) * math.factorial(2 * k)
        term = (n * num) // den
        running += term
        d.append(running)

    d_n = d[n]
    weights = tuple(((-1) ** k) * (d[k] - d_n) / d_n for k in range(n))
    _BORWEIN_CACHE[n] = weights
    return weights


def eta_borwein(s: complex, n: int = 40) -> complex:
    """Evaluate Dirichlet eta(s) = sum_{k=1}^inf (-1)^(k-1) k^(-s)
    using Borwein's Chebyshev-accelerated Algorithm 2.
    """
    s = complex(s)
    weights = _borwein_weights(n)
    total = 0.0 + 0.0j
    for k, w in enumerate(weights):
        total += w * ((k + 1) ** (-s))
    return -total


def zeta_eta(s: complex, n: int = 40) -> complex:
    """Evaluate zeta(s) = eta(s) / (1 - 2^(1-s)) using Borwein-accelerated eta."""
    s = complex(s)
    if s == 1.0:
        raise ValueError("Pole of zeta(s) at s = 1")
    denom = 1.0 - (2.0 ** (1.0 - s))
    if abs(denom) < 1e-13:
        return zeta_euler_maclaurin(s)
    return eta_borwein(s, n=n) / denom


# ---------------------------------------------------------------------------
# Euler-Maclaurin summation for zeta(s)
# ---------------------------------------------------------------------------
def zeta_euler_maclaurin(s: complex, N: int = 24, M: int = 12) -> complex:
    """Evaluate zeta(s) via Euler-Maclaurin summation for Re(s) > 1 - 2*M."""
    s = complex(s)
    if s == 1.0:
        raise ValueError("Pole of zeta(s) at s = 1")

    total = sum(k ** (-s) for k in range(1, N))
    total += (N ** (1.0 - s)) / (s - 1.0)
    total += 0.5 * (N ** (-s))

    pochhammer = s
    for k in range(1, M + 1):
        order = 2 * k
        coeff = _BERNOULLI_EVEN[order] / math.factorial(order)
        total += coeff * pochhammer * (N ** (-s - order + 1))
        pochhammer *= (s + order - 1) * (s + order)

    return total


# ---------------------------------------------------------------------------
# Exact sin(pi * s / 2) helper to avoid floating-point drift at even integers
# ---------------------------------------------------------------------------
def _sin_pi_over_2(s: complex) -> complex:
    """Compute sin(pi*s/2) cleanly, returning exact 0 at even integers."""
    if s.imag == 0.0 and s.real == math.floor(s.real):
        n = int(s.real)
        mod = n % 4
        if mod == 0 or mod == 2:
            return 0.0 + 0.0j
        if mod == 1:
            return 1.0 + 0.0j
        return -1.0 + 0.0j
    return cmath.sin(0.5 * math.pi * s)


# ---------------------------------------------------------------------------
# Riemann zeta function with functional equation continuation
# ---------------------------------------------------------------------------
def zeta_functional_rhs(s: complex, rhs_method: str = "eta") -> complex:
    """Evaluate the RHS of the Riemann zeta functional equation:

        2^s * pi^(s-1) * sin(pi*s/2) * Gamma(1-s) * zeta(1-s)
    """
    s = complex(s)
    if s == 1.0:
        raise ValueError("Pole of zeta(s) at s = 1")
    if s.imag == 0.0 and s.real < 0.0 and s.real == math.floor(s.real):
        if int(s.real) % 2 == 0:
            return 0.0 + 0.0j

    prefactor = (2.0 ** s) * (math.pi ** (s - 1.0)) * _sin_pi_over_2(s) * cgamma(1.0 - s)
    if rhs_method == "em":
        z_refl = zeta_euler_maclaurin(1.0 - s)
    else:
        z_refl = zeta_eta(1.0 - s)
    return prefactor * z_refl


def zeta(s: complex, method: str = "auto") -> complex:
    """Evaluate the Riemann zeta function zeta(s) over the complex plane.

    Args:
        s: Complex argument (s != 1).
        method:
            - "auto": Functional equation for Re(s) < 0; Borwein eta for Re(s) >= 0.
            - "eta":  Direct Borwein-accelerated Dirichlet eta series.
            - "em":   Direct Euler-Maclaurin summation.
            - "fe":   Always evaluate via the functional equation RHS.
    """
    s = complex(s)
    if s == 1.0:
        raise ValueError("Pole of zeta(s) at s = 1")

    if method == "eta":
        return zeta_eta(s)
    if method == "em":
        return zeta_euler_maclaurin(s)
    if method == "fe":
        return zeta_functional_rhs(s)
    if method == "auto":
        if s.real < 0.0:
            return zeta_functional_rhs(s, rhs_method="eta")
        return zeta_eta(s)
    raise ValueError(f"Unknown method: {method!r}")


# ---------------------------------------------------------------------------
# Completed zeta function xi(s) and 3 metamorphic self-checking invariants
# ---------------------------------------------------------------------------
def xi(s: complex, method: str = "auto") -> complex:
    """Evaluate the completed Riemann zeta function:

        xi(s) = (1/2) * s * (s - 1) * pi^(-s/2) * Gamma(s/2) * zeta(s)

    Handles removable singularities at s = 0, s = 1 (where xi = 1/2), and
    negative even integers s = -2n (via functional symmetry xi(s) = xi(1-s)).
    """
    s = complex(s)
    if s == 0.0 or s == 1.0:
        return 0.5 + 0.0j
    if s.imag == 0.0 and s.real < 0.0 and s.real == math.floor(s.real):
        if int(s.real) % 2 == 0:
            return xi(1.0 - s, method=method)

    return 0.5 * s * (s - 1.0) * (math.pi ** (-0.5 * s)) * cgamma(0.5 * s) * zeta(s, method=method)


def fe_invariant_residual(s: complex) -> float:
    """Invariant 1: Cross-region s <-> 1-s residual |zeta_eta(s) - FE_EM(s)|.

    Compares direct analytic continuation against the functional equation RHS
    using an independent Euler-Maclaurin solver without any ground-truth table.
    """
    s = complex(s)
    direct = zeta_eta(s)
    reflected = zeta_functional_rhs(s, rhs_method="em")
    return abs(direct - reflected)


def xi_symmetry_residual(s: complex) -> float:
    """Invariant 2: Parameter-free symmetry residual |xi(s) - xi(1 - s)|."""
    return abs(xi(s) - xi(1.0 - s))


def critical_line_imag_residual(t: float) -> float:
    """Invariant 3: Critical-line reality check |Im(xi(1/2 + i*t))|."""
    return abs(xi(0.5 + 1j * t).imag)


def run_verification_report() -> Tuple[float, float, float, float]:
    """Print computed values and metamorphic invariant residual summaries."""
    print("=== Riemann Zeta Functional Equation Verification ===\n")

    known = [
        ("zeta(0)", 0.0 + 0.0j, -0.5 + 0.0j),
        ("zeta(-1)", -1.0 + 0.0j, -1.0 / 12.0 + 0.0j),
        ("zeta(-3)", -3.0 + 0.0j, 1.0 / 120.0 + 0.0j),
        ("zeta(2)", 2.0 + 0.0j, math.pi ** 2 / 6.0 + 0.0j),
    ]
    print("Known Values:")
    max_known_err = 0.0
    for label, s, expected in known:
        val = zeta(s)
        err = abs(val - expected)
        max_known_err = max(max_known_err, err)
        print(f"  {label:10s} = {val.real:+.15f} {val.imag:+.2e}i  |err| = {err:.3e}")

    print("\nTrivial Zeros zeta(-2n), n = 1..5:")
    max_zero_err = 0.0
    for n in range(1, 6):
        s = -2.0 * n
        val_fe = zeta(s, method="fe")
        raw_fe = (
            (2.0 ** s)
            * (math.pi ** (s - 1.0))
            * cmath.sin(0.5 * math.pi * s)
            * cgamma(1.0 - s)
            * zeta_eta(1.0 - s)
        )
        max_zero_err = max(max_zero_err, abs(raw_fe))
        print(f"  zeta({int(s):3d})   FE(exact) = {val_fe.real:+.1e}   FE(raw cmath.sin) = {raw_fe.real:+.3e}")

    s0_exact = 0.5 + 14.134725141734693j
    print("\nFirst Non-Trivial Zero (Critical Line Re(s) = 1/2):")
    print(f"  s = 1/2 + 14.134725141734693i")
    print(
        f"    |zeta(s)| = {abs(zeta(s0_exact)):.3e}   "
        f"|xi(s)| = {abs(xi(s0_exact)):.3e}   "
        f"|xi(s)-xi(1-s)| = {xi_symmetry_residual(s0_exact):.3e}"
    )

    print("\nMetamorphic Invariant Residuals:")
    probe_points = [
        -3.0 + 0.0j,
        -2.5 + 1.0j,
        -1.0 + 0.0j,
        0.0 + 2.0j,
        0.3 + 4.0j,
        0.5 + 14.13472514j,
        2.0 + 1.0j,
    ]
    max_xi_res = 0.0
    max_fe_res = 0.0
    for s in probe_points:
        xr = xi_symmetry_residual(s)
        fr = fe_invariant_residual(s)
        max_xi_res = max(max_xi_res, xr)
        max_fe_res = max(max_fe_res, fr)
        print(f"  s = {s.real:+.1f}{s.imag:+.8g}i  |xi(s)-xi(1-s)| = {xr:.3e}  |eta-FE_EM| = {fr:.3e}")

    print("\nSummary Metrics:")
    print(f"  Max known-value error           : {max_known_err:.3e}")
    print(f"  Max trivial-zero error (raw FE) : {max_zero_err:.3e}")
    print(f"  Max |xi(s) - xi(1-s)|           : {max_xi_res:.3e}")
    print(f"  Max |eta(s) - FE_EM(s)|         : {max_fe_res:.3e}")

    return max_known_err, max_zero_err, max_xi_res, max_fe_res


if __name__ == "__main__":
    run_verification_report()
