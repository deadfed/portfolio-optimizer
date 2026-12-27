// Page logic: reads the inputs, runs the maths, draws the results.

import {
  maxSharpe, minVariance, targetReturn, targetVolatility, efficientFrontier, riskParity, riskContributions,
  riskyShare, portfolioReturn, portfolioVolatility, boundsFeasible, sharpe,
} from "./optimizer.js";
import {
  columnMeans, sampleCovariance, correlationFromCovariance, ledoitWolfCovariance, bayesSteinReturns,
  capmReturns, growthPath, maxDrawdown,
} from "./stats.js";
import { buildAssets, attachChunk, alignReturns, parsePriceTable } from "./data.js";
import { weightBars, frontierChart, growthChart, correlationGrid } from "./charts.js";

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const DEFAULTS = {
  selected: ["SPY", "VGK", "EEM", "IEF", "LQD", "GLD", "VNQ"],
  base: "USD",
  lookback: "120",
  rf: 3,
  amount: 10000,
  returnModel: "shrunk",
  market: "ACWI",
  premium: 5,
  covModel: "lw",
  objective: "sharpe",
  targetReturn: 7,
  targetRisk: 10,
  minWeight: 0,
  maxWeight: 40,
  aversion: 4,
  views: {}, // asset id → the user's own expected return, % a year
  own: [], // assets from the user's own data: { id, name, prices: [[month, price], ...] }
};

const PRESETS = [
  { name: "Shares, bonds, gold", ids: ["SPY", "VGK", "EEM", "IEF", "LQD", "GLD", "VNQ"] },
  { name: "Classic 60/40 parts", ids: ["SPY", "AGG"] },
  { name: "Big US tech", ids: ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META"] },
  { name: "European blue chips", ids: ["SAP.DE", "SIE.DE", "ALV.DE", "ASML.AS", "MC.PA", "TTE.PA", "SHEL.L"] },
  { name: "With bitcoin", ids: ["SPY", "IEF", "GLD", "BTC-USD"] },
  { name: "World indexes", ids: ["^GSPC", "^FTSE", "^GDAXI", "^STOXX50E", "^N225", "^HSI", "^AXJO"] },
  { name: "German blue chips", ids: ["SAP.DE", "SIE.DE", "ALV.DE", "DTE.DE", "MUV2.DE", "BMW.DE", "BAS.DE"] },
];

const STORE_KEY = "portfolio-calculator-v1";
let state = structuredClone(DEFAULTS);
let bundle = null;
let assets = []; // bundled + own
let byId = new Map();
let lastResult = null;
let groupList = []; // [{ key, name, items }]
const openGroups = new Set();
const chunkLoads = new Map(); // chunk number → promise

/** Loads the price files for any chosen index companies that are not in memory yet. */
async function ensurePrices(ids) {
  const need = new Set();
  for (const id of ids) {
    const a = byId.get(id);
    if (a && a.chunk != null && !a.prices) need.add(a.chunk);
  }
  await Promise.all([...need].map((c) => {
    if (!chunkLoads.has(c)) {
      chunkLoads.set(c, fetch(`data/chunks/${c}.json`).then((r) => {
        if (!r.ok) throw new Error(`chunk ${c}`);
        return r.json();
      }).then((chunk) => attachChunk(byId, chunk, bundle.months)).catch((err) => {
        chunkLoads.delete(c);
        throw err;
      }));
    }
    return chunkLoads.get(c);
  }));
}

const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`;
const money = (v) => {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency: state.base, currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }).format(v);
  } catch {
    return `${state.base} ${Math.round(v).toLocaleString("en-GB")}`;
  }
};
const shortLabel = (a) => {
  if (a.label) return a.label;
  if (a.id.startsWith("own:")) return a.name.slice(0, 12);
  // Asian tickers are numbers, which say nothing on a chart: use the company's first word.
  if (/^\d/.test(a.id)) return a.name.split(/[\s,]/)[0].slice(0, 10) || a.id;
  return a.id.replace(/\.[A-Z]+$/, "").replace(/-USD$/, "");
};
const monthName = (key) => {
  const [y, m] = key.split("-");
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m - 1]} ${y}`;
};

// ---------- state ----------

function saveState() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage may be unavailable */ }
}

function loadState(saved) {
  if (!saved || typeof saved !== "object") return;
  for (const key of Object.keys(DEFAULTS)) if (key in saved) state[key] = saved[key];
}

function rebuildAssets(universe) {
  const own = state.own.map((o) => ({ id: o.id, name: o.name, groups: ["Your data"], currency: null, prices: new Map(o.prices) }));
  const loaded = new Map(assets.filter((a) => a.chunk != null && a.prices).map((a) => [a.id, a.prices]));
  assets = [...own, ...buildAssets(universe, bundle)];
  for (const a of assets) {
    if (loaded.has(a.id)) a.prices = loaded.get(a.id);
    a.search = `${a.name} ${a.id} ${a.label || ""}`.toLowerCase();
  }
  byId = new Map(assets.map((a) => [a.id, a]));
  // Groups in display order: your data, the hand-picked groups, then each index.
  groupList = [];
  const seen = new Map();
  const groupName = (key) => universe.groups[key] || key;
  const indexOrder = Object.keys(universe.groups);
  const keys = [...new Set(assets.flatMap((a) => a.groups))];
  keys.sort((x, y) => (indexOrder.indexOf(x) + 1 || 0) - (indexOrder.indexOf(y) + 1 || 0));
  for (const key of keys) {
    const g = { key, name: groupName(key), items: [] };
    seen.set(key, g);
    groupList.push(g);
  }
  for (const a of assets) for (const key of a.groups) seen.get(key).items.push(a);
  for (const g of groupList) if (universe.groups[g.key]) g.items.sort((x, y) => x.name.localeCompare(y.name));
  state.selected = state.selected.filter((id) => byId.has(id));
}

// ---------- the calculation ----------

function compute() {
  const chosen = state.selected.map((id) => byId.get(id)).filter((a) => a && a.prices);
  if (chosen.length < 2) return { error: "Pick at least two assets. A portfolio needs something to spread across." };
  const lookback = state.lookback === "max" ? Infinity : Number(state.lookback);
  const aligned = alignReturns(chosen, state.base, bundle, lookback);
  if (aligned.error) return { error: aligned.error };
  const { R, months } = aligned;
  const T = R.length;
  const n = chosen.length;
  const notices = [];
  if (T < 12) {
    return { error: `These assets share only ${T} months of history, which is too little to estimate anything. ${aligned.shortest ? `${aligned.shortest.name} has the shortest record.` : ""}` };
  }
  if (Number.isFinite(lookback) && T < lookback && aligned.shortest) {
    notices.push(`Using ${T} months, from ${monthName(months[0])}: ${aligned.shortest.name} has no earlier prices.`);
  }
  if (T < 3 * n) notices.push(`${T} months is little history for ${n} assets, so the estimates are shaky. Use a longer history or fewer assets.`);
  if (chosen.some((a) => a.currency === null)) notices.push(`Your own price data is taken to be in ${state.base} already.`);

  const rf = state.rf / 100;
  const monthlyMean = columnMeans(R);
  const monthlyCov = sampleCovariance(R);

  // Expected returns, per year.
  let mu;
  let modelNote = "";
  if (state.returnModel === "capm") {
    const market = byId.get(state.market);
    const both = market ? alignReturns([...chosen, market], state.base, bundle, lookback) : { error: true };
    if (!both.error && both.months.length === T && both.months[0] === months[0]) {
      const m = capmReturns(R, both.R.map((row) => row[n]), rf, state.premium / 100);
      mu = m.mu;
      modelNote = `CAPM with ${market.name} as the market`;
    } else {
      notices.push(`${market ? market.name : "The market fund"} does not cover this whole period, so plain historical averages are used instead of CAPM.`);
    }
  } else if (state.returnModel === "shrunk") {
    const bs = bayesSteinReturns(monthlyMean, monthlyCov, T);
    mu = bs.mu.map((v) => v * 12);
    modelNote = `history pulled ${pct(bs.shrinkage, 0)} of the way to a common ${pct(bs.anchor * 12)}`;
  }
  if (!mu) {
    mu = monthlyMean.map((v) => v * 12);
    modelNote = "plain historical averages";
  }
  const estimated = mu.slice();
  chosen.forEach((a, i) => {
    const view = state.views[a.id];
    if (typeof view === "number" && Number.isFinite(view)) mu[i] = view / 100;
  });

  // Covariance, per year.
  let S;
  let covNote;
  if (state.covModel === "lw") {
    const lw = ledoitWolfCovariance(R);
    S = lw.cov.map((row) => row.map((v) => v * 12));
    covNote = `smoothed ${pct(lw.shrinkage, 0)} towards equal correlations`;
  } else {
    S = monthlyCov.map((row) => row.map((v) => v * 12));
    covNote = "raw sample covariance";
  }

  // Limits.
  const lo = state.minWeight / 100;
  const hi = state.maxWeight / 100;
  const lb = new Array(n).fill(lo);
  const ub = new Array(n).fill(hi);
  if (!(lo <= hi) || !boundsFeasible(lb, ub)) {
    const need = Math.ceil(100 / n);
    return { error: lo * n > 1
      ? `A minimum of ${state.minWeight}% in each of ${n} assets adds up to more than 100%. Lower it to ${Math.floor(100 / n)}% or less.`
      : `With ${n} assets, the most allowed in any one must be at least ${need}%, or the weights cannot reach 100%.` };
  }

  const describe = (w) => ({ weights: w, ret: portfolioReturn(mu, w), vol: portfolioVolatility(S, w) });
  const frontier = efficientFrontier(mu, S, lb, ub, 60);
  const tangent = maxSharpe(mu, S, rf, lb, ub);
  const safest = describe(minVariance(S, lb, ub));
  const equal = describe(new Array(n).fill(1 / n));
  const range = { minRet: frontier[0].ret, maxRet: frontier.at(-1).ret, minVol: frontier[0].vol, maxVol: frontier.at(-1).vol };

  let portfolio;
  let title;
  if (state.objective === "minvol") {
    portfolio = safest;
    title = "Lowest-risk weights";
  } else if (state.objective === "return") {
    const p = targetReturn(mu, S, lb, ub, state.targetReturn / 100);
    if (p.status === "above") notices.push(`${state.targetReturn}% is out of reach with these assets and limits. Showing the highest return available, ${pct(p.ret)}.`);
    if (p.status === "below") notices.push(`Every efficient portfolio returns more than ${state.targetReturn}%. Showing the lowest-risk one, which is expected to return ${pct(p.ret)}.`);
    portfolio = p;
    title = `Least risk for a ${pct(p.ret)} return`;
  } else if (state.objective === "risk") {
    const p = targetVolatility(mu, S, lb, ub, state.targetRisk / 100);
    if (p.status === "below") notices.push(`No mix of these assets gets risk down to ${state.targetRisk}%. Showing the lowest-risk portfolio, at ${pct(p.vol)}.`);
    if (p.status === "above") notices.push(`Even the highest-return portfolio stays under ${state.targetRisk}% risk, so that is the one shown.`);
    portfolio = p;
    title = `Best return within ${pct(p.vol)} risk`;
  } else if (state.objective === "parity") {
    portfolio = describe(riskParity(S));
    title = "Risk-parity weights";
    notices.push("Risk parity ignores expected returns and the weight limits: it only balances where the risk comes from.");
  } else {
    portfolio = tangent;
    title = "Best risk-adjusted weights";
    if (sharpe(mu, S, rf, tangent.weights) <= 0) {
      notices.push(`On these estimates no portfolio is expected to beat cash at ${pct(rf)}, so "best return for the risk" has no good answer. Lower the risk-free rate or revisit the expected returns.`);
    }
  }

  const w = portfolio.weights;
  const growth = growthPath(R, w).map((v) => v * 100);
  const growthEqual = growthPath(R, equal.weights).map((v) => v * 100);
  return {
    chosen, months, T, n, rf, mu, estimated, S, notices, frontier, tangent, safest, equal, portfolio, title, range,
    modelNote, covNote,
    riskShare: riskContributions(S, w),
    vols: S.map((row, i) => Math.sqrt(row[i])),
    corr: correlationFromCovariance(S),
    growth, growthEqual,
    drawdown: maxDrawdown(growth),
    sharpe: sharpe(mu, S, rf, w),
  };
}

// ---------- drawing ----------

function renderControls() {
  $("base").value = state.base;
  $("lookback").value = state.lookback;
  $("rf").value = state.rf;
  $("amount").value = state.amount;
  $("return-model").value = state.returnModel;
  $("premium").value = state.premium;
  $("cov-model").value = state.covModel;
  $("objective").value = state.objective;
  $("target-return").value = state.targetReturn;
  $("target-risk").value = state.targetRisk;
  $("min-weight").value = state.minWeight;
  $("max-weight").value = state.maxWeight;
  $("aversion").value = state.aversion;
  $("capm-fields").hidden = state.returnModel !== "capm";
  $("target-return-field").hidden = state.objective !== "return";
  $("target-risk-field").hidden = state.objective !== "risk";
  $("limit-fields").hidden = state.objective === "parity";
  $("limit-hint").hidden = state.objective === "parity";

  const market = $("market");
  market.replaceChildren(...assets.filter((a) => a.groups[0] === "Share funds").map((a) => {
    const o = el("option", "", a.name);
    o.value = a.id;
    return o;
  }));
  market.value = state.market;

  const chips = $("chips");
  chips.replaceChildren(...state.selected.map((id) => {
    const a = byId.get(id);
    const chip = el("span", "chip", shortLabel(a));
    chip.title = a.name;
    const x = el("button", "", "×");
    x.type = "button";
    x.setAttribute("aria-label", `Remove ${a.name}`);
    x.addEventListener("click", () => toggleAsset(id, false));
    chip.append(x);
    return chip;
  }));
  renderAssetList();
}

function assetRow(a) {
  const label = el("label");
  const box = el("input");
  box.type = "checkbox";
  box.checked = state.selected.includes(a.id);
  box.addEventListener("change", () => toggleAsset(a.id, box.checked));
  label.append(box, el("span", "", a.name), el("code", "", a.id.startsWith("own:") ? "yours" : a.label || a.id));
  return label;
}

const LIST_CAP = 300;

function renderAssetList() {
  const q = $("asset-filter").value.trim().toLowerCase();
  const list = $("asset-list");
  const scroll = list.scrollTop;
  list.replaceChildren();
  if (q) {
    // Searching: one flat list of matches, best ones first.
    const words = q.split(/\s+/);
    const hits = assets.filter((a) => words.every((w) => a.search.includes(w)));
    const rank = (a) => (a.id.toLowerCase() === q || (a.label || "").toLowerCase() === q ? 0 : a.id.toLowerCase().startsWith(q) ? 1 : a.name.toLowerCase().startsWith(q) ? 2 : 3);
    hits.sort((x, y) => rank(x) - rank(y) || (x.chunk != null) - (y.chunk != null) || x.name.localeCompare(y.name));
    if (hits.length === 0) {
      list.append(el("p", "none", "Nothing matches. Any other asset can be added with your own price data below."));
      return;
    }
    for (const a of hits.slice(0, 60)) list.append(assetRow(a));
    if (hits.length > 60) list.append(el("p", "none", `${hits.length - 60} more match. Keep typing to narrow it down.`));
    return;
  }
  // Browsing: one collapsible section per group, filled in when opened.
  for (const g of groupList) {
    const d = el("details");
    const sum = el("summary");
    const chosen = g.items.filter((a) => state.selected.includes(a.id)).length;
    sum.append(el("span", "", g.name), el("code", "", chosen ? `${chosen} of ${g.items.length}` : String(g.items.length)));
    d.append(sum);
    const fill = () => {
      if (d.childElementCount > 1) return;
      for (const a of g.items.slice(0, LIST_CAP)) d.append(assetRow(a));
      if (g.items.length > LIST_CAP) d.append(el("p", "none", `Showing the first ${LIST_CAP} of ${g.items.length}. Search by name or ticker to find the rest.`));
    };
    if (openGroups.has(g.key)) { d.open = true; fill(); }
    d.addEventListener("toggle", () => {
      if (d.open) { openGroups.add(g.key); fill(); } else openGroups.delete(g.key);
    });
    list.append(d);
  }
  list.scrollTop = scroll;
}

function toggleAsset(id, on) {
  const has = state.selected.includes(id);
  if (on && !has) state.selected.push(id);
  if (!on && has) state.selected = state.selected.filter((s) => s !== id);
  update();
}

function tile(k, v, n, lead) {
  const t = el("div", lead ? "tile lead" : "tile");
  t.append(el("div", "k", k), el("div", "v", v), el("div", "n", n));
  return t;
}

function legend(target, items) {
  target.replaceChildren(...items.map(([cls, color, text]) => {
    const s = el("span");
    const i = el("i", cls);
    if (color) i.style.background = color;
    s.append(i, document.createTextNode(text));
    return s;
  }));
}

function renderResults(r) {
  const notices = $("notices");
  const results = $("results");
  if (r.error) {
    notices.replaceChildren(el("div", "notice error", r.error));
    for (const node of results.children) if (node !== notices) node.hidden = true;
    return;
  }
  for (const node of results.children) node.hidden = false;
  notices.replaceChildren(...r.notices.map((t) => el("div", "notice", t)));

  const p = r.portfolio;
  const css = getComputedStyle(document.documentElement);
  const c1 = css.getPropertyValue("--series-1").trim();
  const c2 = css.getPropertyValue("--series-2").trim();

  $("tiles").replaceChildren(
    tile("Expected return", pct(p.ret), "per year", true),
    tile("Risk (volatility)", pct(p.vol), "per year"),
    tile("Sharpe ratio", r.sharpe.toFixed(2), `return above ${pct(r.rf)} cash, per unit of risk`),
    tile("A bad year", pct(p.ret - 1.645 * p.vol), "about 1 year in 20 is worse"),
    tile("Deepest fall", `−${pct(r.drawdown)}`, `peak to trough, ${r.months[0].slice(0, 4)}–${r.months.at(-1).slice(0, 4)}`),
  );

  $("weights-title").textContent = r.title;
  $("weights-sub").textContent = `Based on ${r.T} months of returns, ${monthName(r.months[0])} to ${monthName(r.months.at(-1))}, in ${state.base}. Expected returns: ${r.modelNote}. Covariance: ${r.covNote}.`;

  const order = r.chosen.map((_, i) => i).sort((a, b) => p.weights[b] - p.weights[a]);
  weightBars($("weights-chart"), order.map((i) => ({ label: shortLabel(r.chosen[i]), sub: r.chosen[i].name, value: Math.abs(p.weights[i]) < 5e-5 ? 0 : p.weights[i] })), "Portfolio weights by asset");

  // The table carries every number the charts show.
  const table = $("weights-table");
  table.replaceChildren();
  const head = el("tr");
  ["Asset", "Weight", "Amount", "Share of risk", "Expected return, %", "Volatility"].forEach((h) => head.append(el("th", "", h)));
  const thead = el("thead");
  thead.append(head);
  const tbody = el("tbody");
  for (const i of order) {
    const a = r.chosen[i];
    const tr = el("tr");
    const name = el("td");
    name.append(el("code", "", shortLabel(a)), document.createTextNode(a.name));
    const w = Math.abs(p.weights[i]) < 5e-5 ? 0 : p.weights[i];
    const view = el("td");
    const input = el("input");
    input.type = "number";
    input.step = "0.1";
    input.id = `view-${a.id}`;
    input.setAttribute("aria-label", `Expected return for ${a.name}, % a year`);
    input.placeholder = (r.estimated[i] * 100).toFixed(1);
    if (typeof state.views[a.id] === "number") {
      input.value = state.views[a.id];
      input.className = "own-view";
    }
    input.addEventListener("change", () => {
      if (input.value === "" || !Number.isFinite(Number(input.value))) delete state.views[a.id];
      else state.views[a.id] = Number(input.value);
      update();
    });
    view.append(input);
    tr.append(name, el("td", "", pct(w)), el("td", "", money(w * state.amount)), el("td", "", pct(r.riskShare[i])), view, el("td", "", pct(r.vols[i])));
    tbody.append(tr);
  }
  const foot = el("tr");
  [["Portfolio"], [pct(1, 0)], [money(state.amount)], [pct(1, 0)], [(p.ret * 100).toFixed(1)], [pct(p.vol)]].forEach(([t]) => foot.append(el("td", "", t)));
  const tfoot = el("tfoot");
  tfoot.append(foot);
  table.append(thead, tbody, tfoot);

  // Risk and return picture.
  const marks = [{ label: "Your portfolio", name: r.title, vol: p.vol, ret: p.ret, kind: "chosen" }];
  const far = (a, b) => Math.hypot((a.vol - b.vol) * 100, (a.ret - b.ret) * 100) > 0.15;
  if (far(r.tangent, p)) marks.push({ label: "Best Sharpe", name: "Best risk-adjusted portfolio (maximum Sharpe ratio)", vol: r.tangent.vol, ret: r.tangent.ret, kind: "landmark" });
  if (far(r.safest, p)) marks.push({ label: "Lowest risk", name: "Lowest-risk portfolio (minimum variance)", vol: r.safest.vol, ret: r.safest.ret, kind: "landmark" });
  marks.push({ label: "Equal weights", name: "Same amount in every asset", vol: r.equal.vol, ret: r.equal.ret, kind: "equal" });
  frontierChart($("frontier-chart"), {
    frontier: r.frontier,
    assets: r.chosen.map((a, i) => ({ label: shortLabel(a), name: a.name, vol: r.vols[i], ret: r.mu[i] })),
    marks,
    riskFree: r.rf,
    tangent: sharpe(r.mu, r.S, r.rf, r.tangent.weights) > 0 ? r.tangent : null,
  });
  legend($("frontier-legend"), [
    ["", c1, "Your portfolio"], ["", c2, "Equal weights"], ["hollow", "", "Other portfolios on the frontier"],
    ["", css.getPropertyValue("--ink-2").trim(), "Single assets"], ["line-key", css.getPropertyValue("--ink").trim(), "Efficient frontier"], ["dash-key", "", `Capital market line: cash at ${pct(r.rf)} mixed with the best Sharpe portfolio`],
  ]);

  // Cash split.
  $("aversion-out").textContent = Number(state.aversion).toFixed(1);
  const share = riskyShare(p.ret, p.vol, r.rf, state.aversion, 1);
  const split = el("div", "split");
  const bar = el("div", "split-bar");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", `${pct(share, 0)} in the portfolio, ${pct(1 - share, 0)} in cash`);
  if (share > 0.001) {
    const a = el("div", "risky", share > 0.12 ? `${pct(share, 0)} portfolio` : "");
    a.style.flex = `${share} 0 0`;
    bar.append(a);
  }
  if (share < 0.999) {
    const b = el("div", "cash", 1 - share > 0.12 ? `${pct(1 - share, 0)} cash` : "");
    b.style.flex = `${1 - share} 0 0`;
    bar.append(b);
  }
  const mixRet = r.rf + share * (p.ret - r.rf);
  const sentence = share >= 0.999
    ? `Put all ${money(state.amount)} into the portfolio. At this risk aversion the formula would even borrow to invest more, which this calculator does not do.`
    : share <= 0.001
      ? `Keep everything in cash: the portfolio is not expected to beat the ${pct(r.rf)} risk-free rate.`
      : `Put ${money(share * state.amount)} into the portfolio and keep ${money((1 - share) * state.amount)} in cash.`;
  split.append(bar, el("p", "", sentence), el("p", "figures", `Together: expected return ${pct(mixRet)} a year, risk ${pct(share * p.vol)}. The split is (expected return − risk-free rate) ÷ (risk aversion × variance).`));
  $("cash-split").replaceChildren(split);

  // History.
  $("growth-sub").textContent = `100 invested in ${monthName(r.months[0])} and rebalanced to the same weights every month, against simply holding equal amounts of each asset.`;
  growthChart($("growth-chart"), r.months, [
    { name: "Your portfolio", color: c1, values: r.growth },
    { name: "Equal weights", color: c2, values: r.growthEqual },
  ]);
  legend($("growth-legend"), [
    ["line-key", c1, `Your portfolio, ended at ${r.growth.at(-1).toFixed(0)}`],
    ["line-key", c2, `Equal weights, ended at ${r.growthEqual.at(-1).toFixed(0)}`],
  ]);

  const root = document.documentElement;
  const dark = root.dataset.theme === "dark" || (root.dataset.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  correlationGrid($("corr-grid"), r.chosen.map(shortLabel), r.chosen.map((a) => a.name), r.corr, dark);

  $("target-return-hint").textContent = `Reachable with these assets and limits: ${pct(r.range.minRet)} to ${pct(r.range.maxRet)}.`;
  $("target-risk-hint").textContent = `Reachable with these assets and limits: ${pct(r.range.minVol)} to ${pct(r.range.maxVol)}.`;
}

let updateRun = 0;

async function update() {
  const run = ++updateRun;
  saveState();
  renderControls();
  try {
    await ensurePrices(state.selected);
  } catch {
    if (run !== updateRun) return;
    lastResult = { error: "Prices for one of the chosen companies could not be loaded. Check your connection and try again." };
    renderResults(lastResult);
    return;
  }
  if (run !== updateRun) return; // a newer change is already on its way
  lastResult = compute();
  renderResults(lastResult);
}

// ---------- wiring ----------

function bind(id, key, parse = (v) => v) {
  $(id).addEventListener("change", () => {
    const v = parse($(id).value);
    if (typeof v === "number" && !Number.isFinite(v)) { $(id).value = state[key]; return; }
    state[key] = v;
    update();
  });
}

function addOwnData(text) {
  const msg = $("own-msg");
  try {
    const parsed = parsePriceTable(text);
    for (const a of parsed.assets) {
      state.own = state.own.filter((o) => o.id !== a.id);
      state.own.push({ id: a.id, name: a.name, prices: [...a.prices] });
      if (!state.selected.includes(a.id)) state.selected.push(a.id);
    }
    rebuildAssets(universeCache);
    msg.className = "msg";
    msg.textContent = `Added ${parsed.assets.map((a) => a.name).join(", ")} from ${parsed.rows} rows.`;
    update();
  } catch (err) {
    msg.className = "msg bad";
    msg.textContent = err.message;
  }
}

let universeCache = [];

async function start(hotState) {
  try {
    const [universe, prices] = await Promise.all([
      fetch("data/universe.json").then((r) => r.json()),
      fetch("data/prices.json").then((r) => r.json()),
    ]);
    universeCache = universe;
    bundle = prices;
  } catch {
    $("notices").replaceChildren(el("div", "notice error", "The price data could not be loaded. If you opened this file directly, run it through a local web server instead (see the README)."));
    return;
  }
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY)); } catch { /* ignore */ }
  loadState(hotState && Object.keys(hotState).length ? hotState : saved);
  rebuildAssets(universeCache);
  if (state.selected.length === 0) state.selected = DEFAULTS.selected.filter((id) => byId.has(id));
  openGroups.add(groupList.find((g) => g.items.some((a) => state.selected.includes(a.id)))?.key);

  $("asset-count").textContent = `(${assets.length.toLocaleString("en-GB")} to choose from)`;
  $("data-stamp").textContent = `Prices through ${monthName(bundle.months.at(-1))}`;
  $("foot-source").textContent = `Price data: ${bundle.source}, last refreshed ${bundle.updated}. Everything is calculated in your browser; nothing you enter leaves this page.`;

  $("presets").replaceChildren(...PRESETS.map((p) => {
    const b = el("button", "preset", p.name);
    b.type = "button";
    b.addEventListener("click", () => {
      state.selected = p.ids.filter((id) => byId.has(id));
      state.views = {};
      update();
    });
    return b;
  }));

  const num = (v) => (v === "" ? NaN : Number(v));
  bind("base", "base");
  bind("lookback", "lookback");
  bind("rf", "rf", num);
  bind("amount", "amount", (v) => Math.max(0, num(v)));
  bind("return-model", "returnModel");
  bind("market", "market");
  bind("premium", "premium", num);
  bind("cov-model", "covModel");
  bind("objective", "objective");
  bind("target-return", "targetReturn", num);
  bind("target-risk", "targetRisk", num);
  bind("min-weight", "minWeight", num);
  bind("max-weight", "maxWeight", num);
  $("aversion").addEventListener("input", () => {
    state.aversion = Number($("aversion").value);
    saveState();
    if (lastResult && !lastResult.error) renderResults(lastResult);
  });
  $("asset-filter").addEventListener("input", renderAssetList);
  $("controls").addEventListener("submit", (e) => e.preventDefault());
  $("own-add").addEventListener("click", () => addOwnData($("own-text").value));
  $("own-file").addEventListener("change", async () => {
    const file = $("own-file").files[0];
    if (!file) return;
    $("own-text").value = await file.text();
    addOwnData($("own-text").value);
  });
  $("reset").addEventListener("click", () => {
    state = structuredClone(DEFAULTS);
    rebuildAssets(universeCache);
    $("asset-filter").value = "";
    $("own-text").value = "";
    $("own-msg").textContent = "";
    update();
  });

  let timer;
  let lastWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => lastResult && renderResults(lastResult), 150);
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => lastResult && renderResults(lastResult));
  new MutationObserver(() => lastResult && renderResults(lastResult)).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  update();
}

// Keeps what the visitor entered if the page is republished while open.
const hot = window.claude?.hot;
hot?.snapshot?.(() => state);
if (hot?.ready) hot.ready((data) => start(data ?? {}));
else start(hot?.data ?? {});
