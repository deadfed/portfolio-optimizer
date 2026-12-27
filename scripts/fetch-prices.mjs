// Downloads month-end prices and writes the data files the page reads.
// Runs on a schedule in GitHub Actions, so the hosted page has recent data
// without a server or an API key.
//
//   node scripts/fetch-prices.mjs                      refresh everything
//   node scripts/fetch-prices.mjs --discover-shanghai  also rescan Shanghai listings (slow)
//
// Inputs (data-src/):
//   core.json      hand-picked funds, bonds, commodities, crypto and indexes
//   members.json   companies in each stock index (scripts/build_members.py)
// Outputs (docs/data/):
//   universe.json  every asset: id, name, currency, where its prices are
//   prices.json    month list, exchange rates and prices of the core assets
//   chunks/N.json  prices of the index companies, loaded only when needed
//
// Source: Yahoo Finance's public chart endpoint (adjusted closes, so
// dividends and splits are included). An asset that fails keeps its
// previous history, and the run carries on.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";

const src = new URL("../data-src/", import.meta.url);
const out = new URL("../docs/data/", import.meta.url);
const START = Date.UTC(2010, 0, 1) / 1000;
const CONCURRENCY = 4;
const CHUNK_SIZE = 150;
const MIN_MONTHS = 24;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let limited = 0; // how often Yahoo asked us to slow down

// Display names and order of the index groups.
export const INDEXES = [
  ["sp500", "S&P 500 companies"], ["dow", "Dow Jones companies"], ["ndx", "Nasdaq 100 companies"],
  ["nasdaq", "Nasdaq Composite companies"], ["russell", "Russell 2000 companies"],
  ["ftse100", "FTSE 100 companies"], ["ftse250", "FTSE 250 companies"], ["dax", "DAX companies"],
  ["cac40", "CAC 40 companies"], ["sx5e", "Euro Stoxx 50 companies"], ["n225", "Nikkei 225 companies"],
  ["hsi", "Hang Seng companies"], ["sse", "Shanghai Composite companies"], ["asx200", "S&P/ASX 200 companies"],
];

/** Fetches one symbol. Returns { map, name, currency }, or null if Yahoo does not know it. */
async function fetchMonthly(symbol) {
  const now = Math.floor(Date.now() / 1000);
  const query = `period1=${START}&period2=${now}&interval=1mo&events=div%2Csplit`;
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    const host = attempt % 2 ? "query2" : "query1";
    try {
      const res = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; portfolio-optimizer data refresh)" },
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 404) return null;
      if (res.status === 429) { limited++; await sleep(20000 * (attempt + 1)); throw new Error("rate limited"); }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = (await res.json()).chart?.result?.[0];
      if (!result?.timestamp) return null;
      const currency = result.meta.currency === "GBp" ? "GBP" : result.meta.currency;
      return { map: toMonthMap(result), name: result.meta.longName || result.meta.shortName || symbol, currency };
    } catch (err) {
      lastError = err;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

/** Month key → price in the asset's main currency unit. */
export function toMonthMap(result, today = new Date()) {
  const offset = result.meta.gmtoffset ?? 0;
  const adj = result.indicators.adjclose?.[0]?.adjclose ?? result.indicators.quote[0].close;
  // London prices come in pence; store pounds.
  const scale = result.meta.currency === "GBp" ? 0.01 : 1;
  const current = today.toISOString().slice(0, 7);
  const map = new Map();
  result.timestamp.forEach((ts, i) => {
    const price = adj[i];
    if (price == null || !(price > 0)) return;
    // Monthly bars are stamped at local midnight on the 1st. Shifting by the
    // exchange's offset plus half a day lands safely inside that day all year
    // round, whatever daylight saving is doing.
    const key = new Date((ts + offset + 12 * 3600) * 1000).toISOString().slice(0, 7);
    if (key >= current) return; // the current month is not finished yet
    map.set(key, price * scale);
  });
  return map;
}

/** Runs jobs a few at a time. */
async function pool(items, worker) {
  let next = 0;
  let done = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
      if (++done % 250 === 0) console.log(`  ${done}/${items.length}`);
      await sleep(120);
    }
  }));
}

const round = (v) => Number(v.toPrecision(6));
const readJson = async (url, fallback) => {
  try { return JSON.parse(await readFile(url)); } catch { return fallback; }
};

/** Tidies the names Yahoo returns: collapses spaces and drops share-class boilerplate. */
export function cleanName(name) {
  return name.replace(/\s+/g, " ").replace(/,? (Common Stock|Ordinary Shares?|Class [A-C] (Common Stock|Ordinary Shares?))$/i, "").trim();
}

/** Shanghai listings are not published as a list we can read, so ask Yahoo about each possible code. */
async function discoverShanghai() {
  const ranges = [[600000, 601999], [603000, 603999], [605000, 605599], [688000, 689009], [900901, 900957]];
  const codes = ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => `${a + i}.SS`));
  const found = [];
  let errors = [];
  const check = async (code) => {
    try {
      const r = await fetchMonthly(code);
      if (r && r.map.size >= MIN_MONTHS) { found.push(code); cache.set(code, r); }
    } catch { errors.push(code); }
  };
  console.log(`Scanning ${codes.length} possible Shanghai codes`);
  await pool(codes, check);
  // A code that errored is not the same as a code that does not exist: try those again.
  for (let round = 0; round < 3 && errors.length; round++) {
    const again = errors;
    errors = [];
    console.log(`  retrying ${again.length} codes that errored`);
    await sleep(30000);
    await pool(again, check);
  }
  if (errors.length) console.warn(`  ${errors.length} codes still failing; they are left out this time`);
  return found.sort();
}

const cache = new Map(); // symbol → fetched result, so nothing is downloaded twice in one run

async function main() {
  const core = await readJson(new URL("core.json", src), []);
  const members = await readJson(new URL("members.json", src), {});
  const previousUniverse = await readJson(new URL("universe.json", out), {});
  const previousBundle = await readJson(new URL("prices.json", out), null);

  if (process.argv.includes("--discover-shanghai")) {
    members.sse = await discoverShanghai();
    await writeFile(new URL("members.json", src), JSON.stringify(members, null, 0));
    console.log(`Shanghai: ${members.sse.length} listings with enough history`);
  }

  // Which index groups each company belongs to.
  const groupsOf = new Map();
  for (const [key] of INDEXES) for (const id of members[key] ?? []) {
    if (!groupsOf.has(id)) groupsOf.set(id, []);
    groupsOf.get(id).push(key);
  }
  const coreIds = new Set(core.map((u) => u.id));
  const companyIds = [...groupsOf.keys()].filter((id) => !coreIds.has(id));

  const failed = [];
  const fetched = new Map();
  const grab = async (symbol) => {
    try {
      const r = cache.get(symbol) ?? await fetchMonthly(symbol);
      if (r) fetched.set(symbol, r);
    } catch (err) {
      failed.push(symbol);
    }
  };
  console.log(`Fetching ${core.length} core assets and ${companyIds.length} companies`);
  await pool([...core.map((u) => u.id), ...companyIds], grab);

  // Exchange rates for every currency that turned up.
  const currencies = new Set(core.map((u) => u.currency));
  for (const r of fetched.values()) currencies.add(r.currency);
  currencies.delete("USD");
  const fxMaps = {};
  for (const cur of [...currencies].filter(Boolean).sort()) {
    try {
      const r = await fetchMonthly(`${cur}USD=X`);
      if (r) fxMaps[cur] = r.map;
    } catch { failed.push(`${cur}USD=X`); }
  }

  if (failed.length > (core.length + companyIds.length) / 4) {
    console.error(`Too many failures (${failed.length}); keeping the existing files.`);
    process.exit(1);
  }

  const months = [...new Set([...fetched.values()].flatMap((r) => [...r.map.keys()]))].sort();
  const latest = months.at(-1);
  const column = (m) => months.map((k) => (m.has(k) ? round(m.get(k)) : null));

  // Core file: loaded by the page straight away.
  const coreSeries = {};
  for (const u of core) {
    const r = fetched.get(u.id);
    if (r) coreSeries[u.id] = column(r.map);
    else if (previousBundle?.series?.[u.id]) coreSeries[u.id] = months.map((k) => previousBundle.series[u.id][previousBundle.months.indexOf(k)] ?? null);
  }
  const fx = Object.fromEntries(Object.entries(fxMaps).map(([k, m]) => [k, column(m)]));
  for (const [k, v] of Object.entries(previousBundle?.fx ?? {})) {
    if (!fx[k]) fx[k] = months.map((m) => v[previousBundle.months.indexOf(m)] ?? null);
  }

  // Companies: keep those with enough history, still trading, in a currency we can convert.
  const companies = [];
  for (const id of companyIds) {
    const r = fetched.get(id);
    if (!r || r.map.size < MIN_MONTHS || !r.map.has(latest)) continue;
    if (r.currency !== "USD" && !fx[r.currency]) continue;
    companies.push({ id, name: cleanName(r.name), currency: r.currency, groups: groupsOf.get(id), map: r.map });
  }
  const order = new Map(INDEXES.map(([key], i) => [key, i]));
  companies.sort((a, b) => order.get(a.groups[0]) - order.get(b.groups[0]) || a.id.localeCompare(b.id));

  await rm(new URL("chunks/", out), { recursive: true, force: true });
  await mkdir(new URL("chunks/", out), { recursive: true });
  const universe = core.filter((u) => coreSeries[u.id]).map((u) => ({ ...u, groups: [u.group] }));
  for (let c = 0; c * CHUNK_SIZE < companies.length; c++) {
    const chunk = {};
    for (const a of companies.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE)) {
      const start = months.indexOf([...a.map.keys()].sort()[0]);
      chunk[a.id] = { s: start, p: column(a.map).slice(start) };
      universe.push({ id: a.id, name: a.name, currency: a.currency, groups: a.groups, chunk: c });
    }
    await writeFile(new URL(`chunks/${c}.json`, out), JSON.stringify(chunk));
  }

  await writeFile(new URL("prices.json", out), JSON.stringify({
    updated: new Date().toISOString().slice(0, 10),
    source: "Yahoo Finance, month-end adjusted close",
    months, series: coreSeries, fx,
  }));
  await writeFile(new URL("universe.json", out), JSON.stringify({
    groups: Object.fromEntries(INDEXES),
    assets: universe,
  }).replace(/\},\{"id"/g, '},\n{"id"'));

  const lost = previousUniverse.assets?.filter((u) => !universe.some((v) => v.id === u.id)).length ?? 0;
  console.log(`\nWrote ${universe.length} assets (${companies.length} companies in ${Math.ceil(companies.length / CHUNK_SIZE)} chunks), ${months.length} months through ${latest}.`);
  console.log(`Skipped ${companyIds.length - companies.length} companies (unknown to Yahoo, under ${MIN_MONTHS} months, or no longer trading).`);
  if (limited) console.log(`Yahoo asked to slow down ${limited} times.`);
  if (failed.length) console.log(`Failed downloads: ${failed.length}, e.g. ${failed.slice(0, 10).join(", ")}`);
  if (lost) console.log(`${lost} assets from the previous run are no longer included.`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
