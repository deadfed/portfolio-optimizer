// Price data: the bundled history, currency conversion, lining up dates
// across assets, and reading a user's own CSV. Pure functions.

export const BASE_CURRENCIES = ["USD", "EUR", "GBP"];

const monthIndex = (key) => {
  const [y, m] = key.split("-").map(Number);
  return y * 12 + (m - 1);
};

/**
 * Turns the data files into a list of assets.
 * Each asset: { id, name, groups, currency, prices } where prices is a
 * Map("YYYY-MM" → price). Core assets get their prices straight away.
 * Index companies have `chunk` set and `prices: null` until their chunk
 * file is loaded with attachChunk().
 */
export function buildAssets(universe, bundle) {
  const out = [];
  for (const u of universe.assets) {
    if (u.chunk != null) {
      out.push({ ...u, prices: null });
      continue;
    }
    const series = bundle.series[u.id];
    if (!series) continue;
    const prices = new Map();
    series.forEach((p, i) => {
      if (p != null) prices.set(bundle.months[i], p);
    });
    out.push({ ...u, prices });
  }
  return out;
}

/** Fills in prices for the assets stored in one chunk file: { id: { s: firstMonthIndex, p: [prices] } }. */
export function attachChunk(byId, chunk, months) {
  for (const [id, { s, p }] of Object.entries(chunk)) {
    const asset = byId.get(id);
    if (!asset) continue;
    const prices = new Map();
    p.forEach((v, i) => {
      if (v != null) prices.set(months[s + i], v);
    });
    asset.prices = prices;
  }
}

/** US dollars per one unit of `currency` in a given month. */
function usdPer(currency, month, bundle) {
  if (currency === "USD") return 1;
  const series = bundle.fx?.[currency];
  if (!series) return null;
  const i = bundle.months.indexOf(month);
  return i === -1 ? null : series[i];
}

/** Monthly prices of one asset in the chosen base currency. */
export function pricesInBase(asset, base, bundle) {
  if (!asset.currency || asset.currency === base) return asset.prices;
  const out = new Map();
  for (const [month, price] of asset.prices) {
    const from = usdPer(asset.currency, month, bundle);
    const to = usdPer(base, month, bundle);
    if (from != null && to != null) out.set(month, (price * from) / to);
  }
  return out;
}

/**
 * Lines the chosen assets up on the months they all share and returns
 * monthly returns. Uses the latest unbroken run of months, trimmed to
 * `lookback` months when given.
 * Returns { months, R, shortest } or { error }.
 */
export function alignReturns(assets, base, bundle, lookback = Infinity) {
  if (assets.length === 0) return { error: "Pick at least two assets." };
  const maps = assets.map((a) => pricesInBase(a, base, bundle));
  let common = [...maps[0].keys()].filter((m) => maps.every((mp) => mp.has(m)));
  common.sort();
  if (common.length < 2) return { error: "These assets have no price history in common." };

  // Keep the latest run without gaps.
  let start = common.length - 1;
  while (start > 0 && monthIndex(common[start]) - monthIndex(common[start - 1]) === 1) start--;
  common = common.slice(start);
  const available = common.length - 1;

  // Which asset is the one cutting the history short?
  let shortest = null;
  let latestStart = "";
  assets.forEach((a, i) => {
    const first = [...maps[i].keys()].sort()[0];
    if (first > latestStart) { latestStart = first; shortest = a; }
  });

  if (Number.isFinite(lookback) && common.length > lookback + 1) common = common.slice(-(lookback + 1));
  const R = [];
  for (let t = 1; t < common.length; t++) {
    R.push(maps.map((mp) => mp.get(common[t]) / mp.get(common[t - 1]) - 1));
  }
  return { months: common.slice(1), R, available, shortest };
}

function parseDate(text) {
  const s = text.trim().replace(/^"|"$/g, "");
  let m = s.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?/);
  if (m) return { y: +m[1], mo: +m[2], d: +(m[3] || 1) };
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/); // 31.12.2024
  if (m) return { y: +m[3], mo: +m[2], d: +m[1] };
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); // 12/31/2024 or 31/12/2024
  if (m) return +m[1] > 12 ? { y: +m[3], mo: +m[2], d: +m[1] } : { y: +m[3], mo: +m[1], d: +m[2] };
  return null;
}

function parseNumber(text, decimalComma) {
  let s = text.trim().replace(/^"|"$/g, "").replace(/[\s$€£%]/g, "");
  if (s === "") return null;
  s = decimalComma ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Reads a price table: first column dates, one column per asset, a header
 * row with the names. Daily or monthly rows both work; the last price in
 * each month is used. Accepts comma, semicolon or tab separated text.
 * Returns { assets, rows } or throws an Error with a readable message.
 */
export function parsePriceTable(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 3) throw new Error("Add a header row and at least two rows of prices.");
  const sep = lines[0].includes("\t") ? "\t" : lines[0].includes(";") ? ";" : ",";
  const decimalComma = sep === ";" && /\d,\d/.test(lines[1]);
  const header = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, ""));
  const names = header.slice(1).filter((h) => h !== "");
  if (names.length === 0) throw new Error("The header row needs a name for each price column.");
  if (new Set(names).size !== names.length) throw new Error("Two columns share the same name.");

  const byMonth = names.map(() => new Map());
  let rows = 0;
  for (const line of lines.slice(1)) {
    const cells = line.split(sep);
    const date = parseDate(cells[0]);
    if (!date) continue;
    rows++;
    const key = `${date.y}-${String(date.mo).padStart(2, "0")}`;
    names.forEach((_, i) => {
      const v = parseNumber(cells[i + 1] ?? "", decimalComma);
      if (v == null) return;
      const seen = byMonth[i].get(key);
      if (!seen || date.d >= seen.d) byMonth[i].set(key, { d: date.d, v });
    });
  }
  if (rows < 2) throw new Error("No dates found. Use dates like 2024-12-31 in the first column.");
  const assets = names.map((name, i) => ({
    id: `own:${name}`,
    name,
    groups: ["Your data"],
    currency: null, // taken as already being in the chosen currency
    prices: new Map([...byMonth[i]].map(([k, o]) => [k, o.v])),
  }));
  const empty = assets.find((a) => a.prices.size < 2);
  if (empty) throw new Error(`"${empty.name}" has fewer than two usable prices.`);
  return { assets, rows };
}
