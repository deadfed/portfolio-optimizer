import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  solveQP, minVariance, maxReturn, maxSharpe, targetReturn, targetVolatility, efficientFrontier,
  riskParity, riskContributions, riskyShare, portfolioReturn, portfolioVariance, portfolioVolatility,
  sharpe, solveLinear, boundsFeasible,
} from "../docs/js/optimizer.js";

const cases = JSON.parse(readFileSync(new URL("./fixtures/reference.json", import.meta.url)));
const sum = (a) => a.reduce((s, v) => s + v, 0);
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b}`);

function assertFeasible(w, lb, ub) {
  close(sum(w), 1, 1e-9, "weights sum to 1");
  w.forEach((v, i) => assert.ok(v >= lb[i] - 1e-9 && v <= ub[i] + 1e-9, `weight ${i} = ${v} within limits`));
}

test("solveLinear solves a small system", () => {
  const x = solveLinear([[2, 1], [1, 3]], [3, 5]);
  close(x[0], 0.8, 1e-12, "x0");
  close(x[1], 1.4, 1e-12, "x1");
  assert.equal(solveLinear([[1, 2], [2, 4]], [1, 2]), null);
});

test("two uncorrelated assets: minimum variance has the textbook answer", () => {
  // w1 = σ2² / (σ1² + σ2²)
  const S = [[0.04, 0], [0, 0.09]];
  const w = minVariance(S, [0, 0], [1, 1]);
  close(w[0], 0.09 / 0.13, 1e-8, "w1");
});

test("unconstrained tangency portfolio matches the closed form Σ⁻¹(μ − rf)", () => {
  const mu = [0.08, 0.05, 0.11];
  const S = [[0.04, 0.006, 0.012], [0.006, 0.01, 0.004], [0.012, 0.004, 0.09]];
  const rf = 0.02;
  const z = solveLinear(S, mu.map((m) => m - rf));
  const expected = z.map((v) => v / sum(z));
  const got = maxSharpe(mu, S, rf, [-5, -5, -5], [5, 5, 5]);
  got.weights.forEach((v, i) => close(v, expected[i], 1e-5, `w${i}`));
});

test("minimum variance matches SciPy on 40 random problems", () => {
  for (const c of cases) {
    const w = minVariance(c.S, c.lb, c.ub);
    assertFeasible(w, c.lb, c.ub);
    close(portfolioVariance(c.S, w), c.minVariance, 1e-7, "variance");
  }
});

test("the core quadratic programme matches SciPy on 40 random problems", () => {
  for (const c of cases) {
    const w = solveQP(c.S, c.mu.map((m) => m * c.lambda), c.lb, c.ub);
    assertFeasible(w, c.lb, c.ub);
    const objective = 0.5 * portfolioVariance(c.S, w) - c.lambda * portfolioReturn(c.mu, w);
    assert.ok(objective <= c.qpObjective + 1e-7, `objective ${objective} no worse than SciPy ${c.qpObjective}`);
  }
});

test("maximum Sharpe ratio matches SciPy on 40 random problems", () => {
  // Skip the few cases where nothing beats cash: a negative Sharpe ratio has no
  // meaningful maximum, and the app tells the user so instead.
  const usable = cases.filter((c) => c.maxSharpe > 0);
  assert.ok(usable.length >= 30);
  for (const c of usable) {
    const p = maxSharpe(c.mu, c.S, c.rf, c.lb, c.ub);
    assertFeasible(p.weights, c.lb, c.ub);
    const s = sharpe(c.mu, c.S, c.rf, p.weights);
    assert.ok(s >= c.maxSharpe - 1e-5, `Sharpe ${s} at least SciPy's ${c.maxSharpe}`);
  }
});

test("target return hits the target with SciPy's variance", () => {
  for (const c of cases) {
    const p = targetReturn(c.mu, c.S, c.lb, c.ub, c.targetReturn);
    assertFeasible(p.weights, c.lb, c.ub);
    assert.equal(p.status, "ok");
    close(p.ret, c.targetReturn, 1e-7, "return");
    close(p.vol ** 2, c.targetReturnVariance, 1e-6, "variance");
  }
});

test("target return and volatility report targets outside the reachable range", () => {
  const c = cases[0];
  assert.equal(targetReturn(c.mu, c.S, c.lb, c.ub, 10).status, "above");
  assert.equal(targetReturn(c.mu, c.S, c.lb, c.ub, -10).status, "below");
  assert.equal(targetVolatility(c.mu, c.S, c.lb, c.ub, 0.0001).status, "below");
  assert.equal(targetVolatility(c.mu, c.S, c.lb, c.ub, 10).status, "above");
});

test("target volatility lands on the target and beats lower-risk frontier points", () => {
  for (const c of cases.slice(0, 12)) {
    const frontier = efficientFrontier(c.mu, c.S, c.lb, c.ub, 20);
    const lo = frontier[0].vol;
    const hi = frontier[frontier.length - 1].vol;
    if (hi - lo < 1e-4) continue;
    const target = 0.5 * (lo + hi);
    const p = targetVolatility(c.mu, c.S, c.lb, c.ub, target);
    close(p.vol, target, 1e-6, "volatility");
    for (const f of frontier) if (f.vol <= target) assert.ok(p.ret >= f.ret - 1e-8);
  }
});

test("efficient frontier rises in both risk and return", () => {
  for (const c of cases) {
    const f = efficientFrontier(c.mu, c.S, c.lb, c.ub, 25);
    for (let i = 1; i < f.length; i++) {
      assert.ok(f[i].ret >= f[i - 1].ret - 1e-8, "return never falls");
      assert.ok(f[i].vol >= f[i - 1].vol - 1e-8, "risk never falls");
    }
    const top = portfolioReturn(c.mu, maxReturn(c.mu, c.lb, c.ub));
    close(f[f.length - 1].ret, top, 1e-6, "frontier ends at the maximum return");
  }
});

test("risk parity gives every asset the same share of risk", () => {
  for (const c of cases) {
    const w = riskParity(c.S);
    close(sum(w), 1, 1e-9, "sum");
    assert.ok(w.every((v) => v > 0));
    const rc = riskContributions(c.S, w);
    rc.forEach((v) => close(v, 1 / w.length, 1e-6, "risk share"));
  }
});

test("risk contributions add up to 100%", () => {
  const c = cases[3];
  const w = minVariance(c.S, c.lb, c.ub);
  close(sum(riskContributions(c.S, w)), 1, 1e-10, "sum");
});

test("cash split follows (μ − rf) / (A σ²) and respects the cap", () => {
  close(riskyShare(0.08, 0.2, 0.02, 3), 0.5, 1e-12, "share");
  assert.equal(riskyShare(0.08, 0.1, 0.02, 2), 1);
  assert.equal(riskyShare(0.01, 0.1, 0.02, 2), 0);
  close(riskyShare(0.08, 0.1, 0.02, 4, 2), 1.5, 1e-12, "with borrowing");
});

test("awkward inputs: identical assets, a single asset, tight limits", () => {
  const S = [[0.04, 0.04], [0.04, 0.04]];
  const w = minVariance(S, [0, 0], [1, 1]);
  close(sum(w), 1, 1e-9, "sum");
  assert.deepEqual(minVariance([[0.04]], [0], [1]), [1]);
  const eq = minVariance([[0.04, 0], [0, 0.09]], [0, 0], [0.5, 0.5]);
  close(eq[0], 0.5, 1e-9, "forced to equal weights");
  assert.equal(boundsFeasible([0, 0], [0.4, 0.4]), false);
  assert.throws(() => minVariance(S, [0, 0], [0.4, 0.4]));
  assert.ok(portfolioVolatility(S, [0.5, 0.5]) > 0);
});
