import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  returnsFromPrices, columnMeans, sampleCovariance, correlationFromCovariance, ledoitWolfCovariance,
  bayesSteinReturns, capmReturns, growthPath, maxDrawdown,
} from "../docs/js/stats.js";

const cases = JSON.parse(readFileSync(new URL("./fixtures/reference.json", import.meta.url)));
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b}`);

test("returns from prices", () => {
  const r = returnsFromPrices([[100, 50], [110, 45], [99, 54]]);
  close(r[0][0], 0.1, 1e-12, "up 10%");
  close(r[0][1], -0.1, 1e-12, "down 10%");
  close(r[1][1], 0.2, 1e-12, "up 20%");
});

test("sample mean and covariance match NumPy", () => {
  for (const c of cases.slice(0, 10)) {
    const mu = columnMeans(c.R).map((v) => v * 12);
    const S = sampleCovariance(c.R).map((row) => row.map((v) => v * 12));
    mu.forEach((v, i) => close(v, c.mu[i], 1e-10, "mean"));
    S.forEach((row, i) => row.forEach((v, j) => close(v, c.S[i][j], 1e-10, "covariance")));
  }
});

test("correlation matrix has ones on the diagonal and stays within ±1", () => {
  const C = correlationFromCovariance(cases[5].S);
  C.forEach((row, i) => {
    close(row[i], 1, 1e-12, "diagonal");
    row.forEach((v) => assert.ok(v <= 1 + 1e-12 && v >= -1 - 1e-12));
  });
});

test("Ledoit-Wolf shrinkage matches the reference implementation", () => {
  for (const c of cases) {
    const { cov, shrinkage } = ledoitWolfCovariance(c.R);
    close(shrinkage, c.lwShrinkage, 1e-9, "shrinkage intensity");
    cov.forEach((row, i) => row.forEach((v, j) => close(v, c.lwCov[i][j], 1e-12, "covariance")));
    assert.ok(shrinkage >= 0 && shrinkage <= 1);
  }
});

test("Bayes-Stein pulls every return towards the anchor without reordering", () => {
  for (const c of cases.slice(0, 15)) {
    const T = c.R.length;
    const mu = columnMeans(c.R);
    const { mu: shrunk, shrinkage, anchor } = bayesSteinReturns(mu, sampleCovariance(c.R), T);
    assert.ok(shrinkage >= 0 && shrinkage <= 1);
    mu.forEach((m, i) => {
      assert.ok(Math.abs(shrunk[i] - anchor) <= Math.abs(m - anchor) + 1e-12);
      close(shrunk[i], (1 - shrinkage) * m + shrinkage * anchor, 1e-12, "formula");
    });
  }
});

test("CAPM: the market itself has beta 1, a double-geared copy has beta 2", () => {
  const market = cases[0].R.map((row) => row[0]);
  const R = market.map((m) => [m, 2 * m + 0.001, 0.003]);
  const { mu, betas } = capmReturns(R, market, 0.02, 0.05);
  close(betas[0], 1, 1e-12, "beta of market");
  close(betas[1], 2, 1e-12, "beta of geared copy");
  close(betas[2], 0, 1e-12, "beta of a constant");
  close(mu[1], 0.12, 1e-12, "expected return");
});

test("growth path and drawdown", () => {
  const path = growthPath([[0.1, 0.1], [-0.5, -0.5], [0.2, 0.2]], [0.5, 0.5]);
  close(path[1], 1.1, 1e-12, "after +10%");
  close(path[3], 0.66, 1e-12, "end");
  close(maxDrawdown(path), 0.5, 1e-12, "drawdown");
});
