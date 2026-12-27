// Mean-variance optimisation. Pure functions, no DOM, no dependencies.
//
// Everything is built on one small quadratic programme:
//
//     minimise   ½ w'Σw − c'w
//     subject to Σ wᵢ = 1  and  lbᵢ ≤ wᵢ ≤ ubᵢ
//
// With c = λμ, sweeping the risk tolerance λ from 0 upwards traces the
// efficient frontier: λ = 0 is the minimum-variance portfolio and a large λ
// is the maximum-return portfolio. Every objective in the app is a search
// along that one line.

export const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

export const matVec = (M, v) => M.map((row) => dot(row, v));

export const portfolioReturn = (mu, w) => dot(mu, w);
export const portfolioVariance = (S, w) => dot(w, matVec(S, w));
export const portfolioVolatility = (S, w) => Math.sqrt(Math.max(0, portfolioVariance(S, w)));

/** Solve Ax = b by Gaussian elimination with partial pivoting. Returns null if singular. */
export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-14) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      if (f === 0) continue;
      for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** True when the weight limits leave room for a portfolio that sums to 100%. */
export function boundsFeasible(lb, ub) {
  const lo = lb.reduce((a, b) => a + b, 0);
  const hi = ub.reduce((a, b) => a + b, 0);
  return lb.every((l, i) => l <= ub[i] + 1e-12) && lo <= 1 + 1e-9 && hi >= 1 - 1e-9;
}

/** A tiny ridge keeps the maths stable when two assets are near-duplicates. */
function regularise(S) {
  const n = S.length;
  let trace = 0;
  for (let i = 0; i < n; i++) trace += S[i][i];
  const ridge = 1e-10 * (trace / n || 1);
  return S.map((row, i) => row.map((v, j) => (i === j ? v + ridge : v)));
}

/**
 * Primal active-set solver for
 *   min ½ w'Sw − c'w   s.t.  Σw = 1,  lb ≤ w ≤ ub.
 *
 * It keeps a guess of which assets sit on a limit, solves the remaining
 * problem exactly as a linear system, and then either walks to the answer
 * (pinning any asset that hits a limit on the way) or releases an asset
 * whose limit is holding the portfolio back.
 */
export function solveQP(S, c, lb, ub) {
  const n = c.length;
  if (!boundsFeasible(lb, ub)) throw new Error("Weight limits cannot add up to 100%.");
  const Sr = regularise(S);

  // Feasible start: everything at its minimum, then top up in order.
  const w = lb.slice();
  let rest = 1 - w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < n && rest > 0; i++) {
    const add = Math.min(rest, ub[i] - lb[i]);
    w[i] += add;
    rest -= add;
  }

  const EPS = 1e-12;
  const fixed = lb.map((l, i) => ub[i] - l < EPS);
  // -1: at lower limit, +1: at upper limit, 0: free
  const state = w.map((v, i) => (v - lb[i] < EPS ? -1 : ub[i] - v < EPS ? 1 : 0));

  const maxIter = 60 * n + 200;
  for (let iter = 0; iter < maxIter; iter++) {
    const g = matVec(Sr, w).map((v, i) => v - c[i]);
    const gScale = Math.max(1e-12, ...g.map(Math.abs));
    const tol = 1e-9 * gScale;
    const F = [];
    for (let i = 0; i < n; i++) if (state[i] === 0) F.push(i);

    let p = null;
    let nu = 0;
    if (F.length > 0) {
      const k = F.length;
      const K = [];
      const rhs = [];
      for (let a = 0; a < k; a++) {
        const row = F.map((j) => Sr[F[a]][j]);
        row.push(1);
        K.push(row);
        rhs.push(-g[F[a]]);
      }
      K.push([...new Array(k).fill(1), 0]);
      rhs.push(0);
      const sol = solveLinear(K, rhs);
      if (!sol) break;
      p = sol.slice(0, k);
      nu = sol[k];
    } else {
      // Every asset sits on a limit. Let the one that most wants to grow go free.
      let best = -1;
      let lo = -Infinity;
      let hi = Infinity;
      for (let i = 0; i < n; i++) {
        if (state[i] === -1 && !fixed[i] && -g[i] > lo) { lo = -g[i]; best = i; }
        if (state[i] === 1 && !fixed[i]) hi = Math.min(hi, -g[i]);
      }
      if (best === -1 || lo <= hi + tol) break;
      state[best] = 0;
      continue;
    }

    const wScale = Math.max(1, ...w.map(Math.abs));
    const stepSize = Math.max(...p.map(Math.abs));
    if (stepSize < 1e-11 * wScale) {
      // Already optimal for this set of pinned assets: is any pin unhelpful?
      let worst = -tol;
      let release = -1;
      for (let i = 0; i < n; i++) {
        if (state[i] === 0 || fixed[i]) continue;
        const z = state[i] === -1 ? g[i] + nu : -(g[i] + nu);
        if (z < worst) { worst = z; release = i; }
      }
      if (release === -1) break;
      state[release] = 0;
      continue;
    }

    let alpha = 1;
    let block = -1;
    let blockSide = 0;
    for (let a = 0; a < F.length; a++) {
      const i = F[a];
      if (p[a] < -EPS) {
        const t = (lb[i] - w[i]) / p[a];
        if (t < alpha) { alpha = t; block = i; blockSide = -1; }
      } else if (p[a] > EPS) {
        const t = (ub[i] - w[i]) / p[a];
        if (t < alpha) { alpha = t; block = i; blockSide = 1; }
      }
    }
    alpha = Math.max(0, alpha);
    for (let a = 0; a < F.length; a++) w[F[a]] += alpha * p[a];
    if (block !== -1) {
      state[block] = blockSide;
      w[block] = blockSide === -1 ? lb[block] : ub[block];
    }
  }
  return w;
}

/** The portfolio at risk tolerance λ on the efficient frontier. */
export function frontierPortfolio(mu, S, lb, ub, lambda) {
  return solveQP(S, mu.map((m) => lambda * m), lb, ub);
}

export function minVariance(S, lb, ub) {
  return solveQP(S, new Array(S.length).fill(0), lb, ub);
}

/** Highest expected return the limits allow: fill the best assets first. */
export function maxReturn(mu, lb, ub) {
  if (!boundsFeasible(lb, ub)) throw new Error("Weight limits cannot add up to 100%.");
  const w = lb.slice();
  let rest = 1 - w.reduce((a, b) => a + b, 0);
  const order = mu.map((m, i) => i).sort((a, b) => mu[b] - mu[a]);
  for (const i of order) {
    if (rest <= 0) break;
    const add = Math.min(rest, ub[i] - lb[i]);
    w[i] += add;
    rest -= add;
  }
  return w;
}

/** Smallest λ at which the frontier reaches the maximum-return portfolio. */
export function lambdaAtMaxReturn(mu, S, lb, ub) {
  const top = portfolioReturn(mu, maxReturn(mu, lb, ub));
  const base = portfolioReturn(mu, minVariance(S, lb, ub));
  const span = top - base;
  if (span < 1e-10) return 0;
  const reached = (l) => top - portfolioReturn(mu, frontierPortfolio(mu, S, lb, ub, l)) < 1e-9 * Math.max(1, span);
  let hi = 1e-3;
  while (!reached(hi) && hi < 1e7) hi *= 4;
  let lo = hi / 4;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (reached(mid)) hi = mid; else lo = mid;
  }
  return hi;
}

const describe = (mu, S, w, lambda) => ({
  lambda,
  weights: w,
  ret: portfolioReturn(mu, w),
  vol: portfolioVolatility(S, w),
});

/** Points along the efficient frontier, from minimum variance to maximum return. */
export function efficientFrontier(mu, S, lb, ub, points = 50) {
  const lMax = lambdaAtMaxReturn(mu, S, lb, ub);
  const out = [];
  if (lMax === 0) return [describe(mu, S, minVariance(S, lb, ub), 0)];
  for (let k = 0; k <= points; k++) {
    const lambda = lMax * (k / points) ** 2; // denser near the low-risk end
    out.push(describe(mu, S, frontierPortfolio(mu, S, lb, ub, lambda), lambda));
  }
  return out;
}

function bisectLambda(mu, S, lb, ub, lMax, tooFar) {
  let lo = 0;
  let hi = lMax;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (tooFar(frontierPortfolio(mu, S, lb, ub, mid))) hi = mid; else lo = mid;
  }
  return lo;
}

/**
 * Lowest-risk portfolio that reaches a target expected return.
 * `status` says whether the target was inside the reachable range.
 */
export function targetReturn(mu, S, lb, ub, target) {
  const lMax = lambdaAtMaxReturn(mu, S, lb, ub);
  const low = describe(mu, S, minVariance(S, lb, ub), 0);
  if (target <= low.ret + 1e-12) return { ...low, status: target < low.ret - 1e-9 ? "below" : "ok" };
  const high = describe(mu, S, frontierPortfolio(mu, S, lb, ub, lMax), lMax);
  if (target >= high.ret - 1e-12) return { ...high, status: target > high.ret + 1e-9 ? "above" : "ok" };
  const lambda = bisectLambda(mu, S, lb, ub, lMax, (w) => portfolioReturn(mu, w) > target);
  return { ...describe(mu, S, frontierPortfolio(mu, S, lb, ub, lambda), lambda), status: "ok" };
}

/** Highest-return portfolio whose volatility stays at or under a target. */
export function targetVolatility(mu, S, lb, ub, target) {
  const lMax = lambdaAtMaxReturn(mu, S, lb, ub);
  const low = describe(mu, S, minVariance(S, lb, ub), 0);
  if (target <= low.vol + 1e-12) return { ...low, status: target < low.vol - 1e-9 ? "below" : "ok" };
  const high = describe(mu, S, frontierPortfolio(mu, S, lb, ub, lMax), lMax);
  if (target >= high.vol - 1e-12) return { ...high, status: target > high.vol + 1e-9 ? "above" : "ok" };
  const lambda = bisectLambda(mu, S, lb, ub, lMax, (w) => portfolioVolatility(S, w) > target);
  return { ...describe(mu, S, frontierPortfolio(mu, S, lb, ub, lambda), lambda), status: "ok" };
}

export const sharpe = (mu, S, rf, w) => {
  const vol = portfolioVolatility(S, w);
  return vol > 0 ? (portfolioReturn(mu, w) - rf) / vol : 0;
};

/**
 * Tangency portfolio: the point on the frontier with the best return per
 * unit of risk over the risk-free rate. The Sharpe ratio rises then falls
 * along the frontier, so a coarse scan plus a golden-section search finds it.
 */
export function maxSharpe(mu, S, rf, lb, ub) {
  const lMax = lambdaAtMaxReturn(mu, S, lb, ub);
  if (lMax === 0) return describe(mu, S, minVariance(S, lb, ub), 0);
  const at = (l) => sharpe(mu, S, rf, frontierPortfolio(mu, S, lb, ub, l));
  const N = 80;
  const grid = Array.from({ length: N + 1 }, (_, k) => lMax * (k / N) ** 2);
  let best = 0;
  let bestVal = -Infinity;
  grid.forEach((l, k) => {
    const v = at(l);
    if (v > bestVal) { bestVal = v; best = k; }
  });
  let a = grid[Math.max(0, best - 1)];
  let b = grid[Math.min(N, best + 1)];
  const phi = (Math.sqrt(5) - 1) / 2;
  let x1 = b - phi * (b - a);
  let x2 = a + phi * (b - a);
  let f1 = at(x1);
  let f2 = at(x2);
  for (let i = 0; i < 50; i++) {
    if (f1 < f2) { a = x1; x1 = x2; f1 = f2; x2 = a + phi * (b - a); f2 = at(x2); }
    else { b = x2; x2 = x1; f2 = f1; x1 = b - phi * (b - a); f1 = at(x1); }
  }
  let lambda = 0.5 * (a + b);
  if (at(lambda) < bestVal) lambda = grid[best];
  return describe(mu, S, frontierPortfolio(mu, S, lb, ub, lambda), lambda);
}

/** Share of total portfolio variance that comes from each asset. Sums to 1. */
export function riskContributions(S, w) {
  const Sw = matVec(S, w);
  const variance = dot(w, Sw);
  if (variance <= 0) return w.map(() => 0);
  return w.map((wi, i) => (wi * Sw[i]) / variance);
}

/**
 * Risk parity: every asset contributes the same share of risk. Long only,
 * ignores expected returns. Solved with cyclical coordinate descent on
 * Spinu's convex formulation: min ½ x'Σx − (1/n) Σ ln xᵢ, then rescaled.
 */
export function riskParity(S) {
  const n = S.length;
  const b = 1 / n;
  let x = S.map((row, i) => 1 / Math.sqrt(row[i] || 1));
  for (let sweep = 0; sweep < 5000; sweep++) {
    let change = 0;
    for (let i = 0; i < n; i++) {
      let a = 0;
      for (let j = 0; j < n; j++) if (j !== i) a += S[i][j] * x[j];
      const next = (-a + Math.sqrt(a * a + 4 * S[i][i] * b)) / (2 * S[i][i]);
      change = Math.max(change, Math.abs(next - x[i]) / next);
      x[i] = next;
    }
    if (change < 1e-12) break;
  }
  const total = x.reduce((s, v) => s + v, 0);
  return x.map((v) => v / total);
}

/**
 * Split between the risky portfolio and cash for an investor with risk
 * aversion A, maximising  E[r] − ½·A·σ².  The answer is
 * (μ − rf) / (A·σ²), capped at `maxShare` (1 = no borrowing).
 */
export function riskyShare(ret, vol, rf, riskAversion, maxShare = 1) {
  if (vol <= 0 || riskAversion <= 0) return maxShare;
  return Math.min(maxShare, Math.max(0, (ret - rf) / (riskAversion * vol * vol)));
}
