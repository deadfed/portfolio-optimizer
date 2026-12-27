"""Builds tests/fixtures/reference.json: answers from SciPy for random problems.

The JavaScript solver is written from scratch, so the tests compare it with an
independent, well-known optimiser (SciPy's SLSQP). Run once:
    python scripts/make_reference.py
"""
import json
from pathlib import Path

import numpy as np
from scipy.optimize import minimize

rng = np.random.default_rng(7)


def slsqp(fun, n, lb, ub, extra=()):
    cons = [{"type": "eq", "fun": lambda w: w.sum() - 1}, *extra]
    best = None
    for _ in range(12):
        w0 = rng.dirichlet(np.ones(n))
        w0 = np.clip(w0, lb, ub)
        res = minimize(fun, w0, method="SLSQP", bounds=list(zip(lb, ub)), constraints=cons,
                       options={"ftol": 1e-14, "maxiter": 2000})
        if res.success and (best is None or res.fun < best.fun):
            best = res
    return best


def lw_constant_correlation(x):
    """Ledoit-Wolf 2004 constant-correlation shrinkage, following covCor.m."""
    t, n = x.shape
    x = x - x.mean(axis=0)
    sample = x.T @ x / t
    var = np.diag(sample).reshape(-1, 1)
    sqrtvar = np.sqrt(var)
    r_bar = (np.sum(sample / (sqrtvar @ sqrtvar.T)) - n) / (n * (n - 1))
    prior = r_bar * (sqrtvar @ sqrtvar.T)
    np.fill_diagonal(prior, var.ravel())
    y = x ** 2
    phi_mat = y.T @ y / t - sample ** 2
    phi = phi_mat.sum()
    term1 = (x ** 3).T @ x / t
    term2 = np.tile(var, (1, n)) * sample
    theta = term1 - term2
    np.fill_diagonal(theta, 0)
    rho = np.trace(phi_mat) + r_bar * np.sum(((1 / sqrtvar) @ sqrtvar.T) * theta)
    gamma = np.linalg.norm(sample - prior, "fro") ** 2
    # With two assets the target equals the sample, so there is nothing to shrink.
    shrink = max(0.0, min(1.0, (phi - rho) / gamma / t)) if gamma > 1e-20 else 0.0
    return shrink * prior + (1 - shrink) * sample, shrink


cases = []
for k in range(40):
    n = int(rng.integers(2, 13))
    t = int(rng.integers(n + 6, 140))
    factors = rng.normal(0, 0.04, (t, 2))
    load = rng.normal(0.8, 0.6, (n, 2))
    R = factors @ load.T + rng.normal(0, 0.03, (t, n)) + rng.normal(0.006, 0.004, n)
    mu = R.mean(axis=0) * 12
    S = np.cov(R, rowvar=False) * 12
    kind = k % 4
    if kind == 0:
        lb, ub = np.zeros(n), np.ones(n)
    elif kind == 1:
        cap = max(0.35, 1.5 / n)
        lb, ub = np.zeros(n), np.full(n, cap)
    elif kind == 2:
        lb, ub = np.full(n, -0.3), np.ones(n)
    else:
        lb, ub = np.full(n, 0.02), np.full(n, max(0.5, 1.5 / n))
    rf = 0.02
    lam = float(rng.choice([0.05, 0.3, 1.0, 4.0]))

    minvar = slsqp(lambda w: w @ S @ w, n, lb, ub)
    qp = slsqp(lambda w: 0.5 * w @ S @ w - lam * mu @ w, n, lb, ub)
    ms = slsqp(lambda w: -(mu @ w - rf) / np.sqrt(w @ S @ w), n, lb, ub)
    mid = 0.5 * (mu @ minvar.x + mu @ slsqp(lambda w: -mu @ w, n, lb, ub).x)
    tr = slsqp(lambda w: w @ S @ w, n, lb, ub, extra=({"type": "eq", "fun": lambda w: mu @ w - mid},))
    lw, shrink = lw_constant_correlation(R)
    cases.append({
        "R": R.tolist(), "mu": mu.tolist(), "S": S.tolist(), "lb": lb.tolist(), "ub": ub.tolist(),
        "rf": rf, "lambda": lam,
        "minVariance": float(minvar.fun),
        "qpObjective": float(qp.fun),
        "maxSharpe": float(-ms.fun),
        "targetReturn": float(mid), "targetReturnVariance": float(tr.fun),
        "lwCov": lw.tolist(), "lwShrinkage": float(shrink),
    })

out = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "reference.json"
out.write_text(json.dumps(cases))
print(f"wrote {len(cases)} cases to {out}")
