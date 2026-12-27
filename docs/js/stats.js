// Turning price history into the two inputs the optimiser needs:
// expected returns (μ) and the covariance matrix (Σ). Pure functions.

import { solveLinear, dot, matVec } from "./optimizer.js";

/** Simple period returns from a T×n table of prices (rows = dates). */
export function returnsFromPrices(prices) {
  const out = [];
  for (let t = 1; t < prices.length; t++) {
    out.push(prices[t].map((p, i) => p / prices[t - 1][i] - 1));
  }
  return out;
}

export function columnMeans(R) {
  const n = R[0].length;
  const m = new Array(n).fill(0);
  for (const row of R) for (let i = 0; i < n; i++) m[i] += row[i];
  return m.map((v) => v / R.length);
}

/** Sample covariance matrix (divides by T − 1). */
export function sampleCovariance(R) {
  const T = R.length;
  const n = R[0].length;
  const m = columnMeans(R);
  const S = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const row of R) {
    for (let i = 0; i < n; i++) {
      const di = row[i] - m[i];
      for (let j = i; j < n; j++) S[i][j] += di * (row[j] - m[j]);
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      S[i][j] /= T - 1;
      S[j][i] = S[i][j];
    }
  }
  return S;
}

export function correlationFromCovariance(S) {
  const sd = S.map((row, i) => Math.sqrt(row[i]));
  return S.map((row, i) => row.map((v, j) => (sd[i] && sd[j] ? v / (sd[i] * sd[j]) : 0)));
}

/**
 * Ledoit & Wolf (2004), "Honey, I Shrunk the Sample Covariance Matrix".
 * Pulls the noisy sample covariance towards a calmer target in which every
 * pair of assets has the same (average) correlation. The data decide how
 * hard to pull: `shrinkage` is 0 for "trust the sample" and 1 for "use the
 * target". Returns { cov, shrinkage }.
 */
export function ledoitWolfCovariance(R) {
  const T = R.length;
  const n = R[0].length;
  const m = columnMeans(R);
  const X = R.map((row) => row.map((v, i) => v - m[i]));
  const sample = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const x of X) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) sample[i][j] += (x[i] * x[j]) / T;
  if (n === 1) return { cov: sample.map((r) => r.map((v) => (v * T) / (T - 1))), shrinkage: 0 };

  const sd = sample.map((row, i) => Math.sqrt(row[i]));
  let rSum = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) rSum += sample[i][j] / (sd[i] * sd[j]);
  const rBar = rSum / (n * (n - 1));
  const prior = sample.map((row, i) => row.map((v, j) => (i === j ? v : rBar * sd[i] * sd[j])));

  // phi: how noisy each entry of the sample covariance is.
  let phi = 0;
  let phiDiag = 0;
  const theta = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let pij = 0;
      let th = 0;
      for (const x of X) {
        const d = x[i] * x[j] - sample[i][j];
        pij += d * d;
        th += (x[i] * x[i] - sample[i][i]) * d;
      }
      pij /= T;
      phi += pij;
      if (i === j) phiDiag += pij;
      else theta[i][j] = th / T;
    }
  }
  // rho: how much the errors in the target and in the sample move together.
  let rho = phiDiag;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) rho += rBar * (sd[j] / sd[i]) * theta[i][j];
  // gamma: how far the target is from the sample.
  let gamma = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) gamma += (sample[i][j] - prior[i][j]) ** 2;

  const shrinkage = gamma > 1e-20 ? Math.max(0, Math.min(1, (phi - rho) / gamma / T)) : 0;
  const cov = sample.map((row, i) => row.map((v, j) => shrinkage * prior[i][j] + (1 - shrinkage) * v));
  return { cov, shrinkage };
}

/**
 * Bayes-Stein expected returns (Jorion, 1986). Historical average returns
 * are very noisy, so each one is pulled towards a common anchor: the return
 * of the minimum-variance portfolio. Assets with similar histories end up
 * with similar forecasts. Inputs are per-period. Returns { mu, shrinkage, anchor }.
 */
export function bayesSteinReturns(mu, S, T) {
  const n = mu.length;
  const scale = T > n + 2 ? (T - 1) / (T - n - 2) : 1;
  const Sigma = S.map((row) => row.map((v) => v * scale));
  const ones = new Array(n).fill(1);
  const a = solveLinear(Sigma, ones);
  if (!a) return { mu: mu.slice(), shrinkage: 0, anchor: NaN };
  const anchor = dot(a, mu) / dot(a, ones);
  const diff = mu.map((m) => m - anchor);
  const b = solveLinear(Sigma, diff);
  const distance = b ? dot(diff, b) : 0;
  const shrinkage = distance > 0 ? (n + 2) / (n + 2 + T * distance) : 1;
  return { mu: mu.map((m) => (1 - shrinkage) * m + shrinkage * anchor), shrinkage, anchor };
}

/**
 * CAPM expected returns: risk-free rate + beta × equity risk premium, where
 * beta measures how strongly each asset has moved with the market proxy.
 * Returns { mu, betas }.
 */
export function capmReturns(R, market, riskFree, premium) {
  const T = R.length;
  const n = R[0].length;
  const mBar = market.reduce((s, v) => s + v, 0) / T;
  const means = columnMeans(R);
  let varM = 0;
  const cov = new Array(n).fill(0);
  for (let t = 0; t < T; t++) {
    const dm = market[t] - mBar;
    varM += dm * dm;
    for (let i = 0; i < n; i++) cov[i] += dm * (R[t][i] - means[i]);
  }
  const betas = cov.map((c) => (varM > 0 ? c / varM : 0));
  return { mu: betas.map((b) => riskFree + b * premium), betas };
}

/** Growth of 1 for a portfolio rebalanced back to fixed weights every period. */
export function growthPath(R, w) {
  const path = [1];
  for (const row of R) path.push(path[path.length - 1] * (1 + dot(row, w)));
  return path;
}

/** Largest peak-to-trough fall along a growth path, as a positive fraction. */
export function maxDrawdown(path) {
  let peak = path[0];
  let worst = 0;
  for (const v of path) {
    if (v > peak) peak = v;
    worst = Math.max(worst, 1 - v / peak);
  }
  return worst;
}

export { matVec };
