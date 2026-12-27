#!/usr/bin/env python3
"""Automated unit tests for the Riemann zeta functional equation metamorphic verifier."""

from __future__ import annotations

import cmath
import math
import unittest

from zeta_functional_eq import (
    cgamma,
    critical_line_imag_residual,
    fe_invariant_residual,
    xi,
    xi_symmetry_residual,
    zeta,
    zeta_eta,
    zeta_euler_maclaurin,
)


class TestRiemannZetaFunctionalEquation(unittest.TestCase):
    """Verify known values, trivial zeros, critical zero, and metamorphic invariants."""

    TOL = 1e-12

    def test_known_negative_and_zero_values(self) -> None:
        self.assertLess(abs(zeta(0.0) - (-0.5)), self.TOL)
        self.assertLess(abs(zeta(-1.0) - (-1.0 / 12.0)), self.TOL)
        self.assertLess(abs(zeta(-3.0) - (1.0 / 120.0)), self.TOL)
        self.assertLess(abs(zeta(-5.0) - (-1.0 / 252.0)), self.TOL)

    def test_trivial_zeros(self) -> None:
        for n in range(1, 6):
            s = -2.0 * n
            self.assertEqual(zeta(s), 0.0 + 0.0j, f"Expected exact 0 at s={s}")
            raw_fe = (
                (2.0 ** s)
                * (math.pi ** (s - 1.0))
                * cmath.sin(0.5 * math.pi * s)
                * cgamma(1.0 - s)
                * zeta_eta(1.0 - s)
            )
            self.assertLess(abs(raw_fe), self.TOL, f"raw FE failed trivial zero at s={s}: {raw_fe}")

    def test_known_positive_values(self) -> None:
        self.assertLess(abs(zeta(2.0) - (math.pi ** 2 / 6.0)), self.TOL)
        self.assertLess(abs(zeta(4.0) - (math.pi ** 4 / 90.0)), self.TOL)

    def test_cross_method_eta_vs_euler_maclaurin(self) -> None:
        points = [
            0.5 + 0.0j,
            0.5 + 14.13472514j,
            0.25 + 3.0j,
            2.0 + 0.0j,
            3.5 + 2.5j,
            -1.0 + 0.0j,
            -3.0 + 0.0j,
        ]
        for s in points:
            diff = abs(zeta_eta(s) - zeta_euler_maclaurin(s))
            self.assertLess(diff, self.TOL, f"eta vs EM mismatch at {s}: {diff}")

    def test_first_nontrivial_zero(self) -> None:
        s_approx = 0.5 + 14.13472514j
        self.assertLess(abs(zeta(s_approx)), 1e-8)
        self.assertLess(abs(xi(s_approx)), 1e-11)

        s_exact = 0.5 + 14.134725141734693j
        self.assertLess(abs(zeta(s_exact)), self.TOL)
        self.assertLess(abs(xi(s_exact)), self.TOL)

    def test_xi_symmetry_across_plane(self) -> None:
        test_points = [
            0.5 + 14.13472514j,
            0.5 + 21.02203964j,
            0.25 + 3.0j,
            0.75 - 5.0j,
            2.0 + 0.0j,
            3.0 + 1.5j,
            -1.0 + 0.0j,
            -3.0 + 0.0j,
            -2.5 + 4.0j,
            0.0 + 0.0j,
            1.0 + 0.0j,
        ]
        for s in test_points:
            res = xi_symmetry_residual(s)
            self.assertLess(res, self.TOL, f"|xi({s}) - xi({1-s})| = {res}")

    def test_functional_equation_self_checking_invariant(self) -> None:
        test_points = [
            -1.0 + 0.0j,
            -3.0 + 0.0j,
            -2.5 + 1.0j,
            0.0 + 2.0j,
            0.3 + 4.0j,
            0.5 + 14.13472514j,
            2.0 + 1.0j,
        ]
        for s in test_points:
            res = fe_invariant_residual(s)
            self.assertLess(res, self.TOL, f"FE invariant mismatch at {s}: {res}")

    def test_critical_line_conjugate_and_real_xi(self) -> None:
        for t in (0.0, 2.5, 10.0, 14.13472514, 21.02203964):
            s = 0.5 + 1j * t
            s_conj = 0.5 - 1j * t
            self.assertLess(abs(zeta(s) - zeta(s_conj).conjugate()), self.TOL)
            self.assertLess(xi_symmetry_residual(s), self.TOL)
            self.assertLess(critical_line_imag_residual(t), self.TOL)

    def test_pole_at_one_raises(self) -> None:
        with self.assertRaises(ValueError):
            zeta(1.0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
