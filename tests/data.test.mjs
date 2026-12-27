import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAssets, attachChunk, pricesInBase, alignReturns, parsePriceTable } from "../docs/js/data.js";
import { toMonthMap, cleanName } from "../scripts/fetch-prices.mjs";

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b}`);

const bundle = {
  months: ["2024-01", "2024-02", "2024-03", "2024-04"],
  series: { A: [100, 110, 121, 133.1], B: [null, 50, 55, 44], E: [10, 10, 10, 10] },
  fx: { EUR: [1.0, 1.1, 1.21, 1.21] },
};
const universe = { groups: { idx: "Some index" }, assets: [
  { id: "A", name: "Asset A", groups: ["g"], currency: "USD" },
  { id: "B", name: "Asset B", groups: ["g"], currency: "USD" },
  { id: "E", name: "Euro asset", groups: ["g"], currency: "EUR" },
  { id: "missing", name: "Not in the data", groups: ["g"], currency: "USD" },
  { id: "C", name: "Index company", groups: ["idx"], currency: "USD", chunk: 0 },
] };
const assets = buildAssets(universe, bundle);
const get = (id) => assets.find((a) => a.id === id);

test("assets without data are left out; index companies wait for their chunk", () => {
  assert.deepEqual(assets.map((a) => a.id), ["A", "B", "E", "C"]);
  assert.equal(get("C").prices, null);
  attachChunk(new Map(assets.map((a) => [a.id, a])), { C: { s: 1, p: [7, null, 9] }, unknown: { s: 0, p: [1] } }, bundle.months);
  assert.deepEqual([...get("C").prices], [["2024-02", 7], ["2024-04", 9]]);
  assert.equal(get("B").prices.has("2024-01"), false);
});

test("returns use only the months every asset shares", () => {
  const r = alignReturns([get("A"), get("B")], "USD", bundle);
  assert.deepEqual(r.months, ["2024-03", "2024-04"]);
  close(r.R[0][0], 0.1, 1e-12, "A");
  close(r.R[0][1], 0.1, 1e-12, "B");
  close(r.R[1][1], -0.2, 1e-12, "B falls");
  assert.equal(r.shortest.id, "B");
});

test("lookback keeps the most recent months", () => {
  const r = alignReturns([get("A"), get("E")], "USD", bundle, 2);
  assert.deepEqual(r.months, ["2024-03", "2024-04"]);
  assert.equal(r.available, 3);
});

test("currency conversion: a flat euro asset gains in dollars when the euro rises", () => {
  const usd = pricesInBase(get("E"), "USD", bundle);
  close(usd.get("2024-02"), 11, 1e-12, "in dollars");
  const r = alignReturns([get("E"), get("A")], "USD", bundle);
  close(r.R[0][0], 0.1, 1e-12, "euro up 10%");
  // And a dollar asset seen from the euro side loses what the euro gained.
  const eur = alignReturns([get("A"), get("E")], "EUR", bundle);
  close(eur.R[0][0], 0, 1e-12, "A in euros");
  close(eur.R[0][1], 0, 1e-12, "euro asset in euros");
});

test("a gap in the history starts the window after the gap", () => {
  const gappy = { ...get("A"), prices: new Map([["2023-10", 1], ["2023-11", 2], ["2024-02", 3], ["2024-03", 4], ["2024-04", 5]]) };
  const r = alignReturns([gappy, get("A")], "USD", bundle);
  assert.deepEqual(r.months, ["2024-03", "2024-04"]);
});

test("price table: daily rows collapse to the last price of each month", () => {
  const { assets: own, rows } = parsePriceTable("Date,Fund,Flat\n2024-01-15,99,200\n2024-01-31,100,201\n2024-02-10,104,\n2024-02-29,105,203\n");
  assert.equal(rows, 4);
  assert.equal(own[0].id, "own:Fund");
  assert.equal(own[0].prices.get("2024-01"), 100);
  assert.equal(own[0].prices.get("2024-02"), 105);
  assert.equal(own[1].prices.get("2024-02"), 203);
});

test("price table: semicolons, decimal commas and German dates", () => {
  const { assets: own } = parsePriceTable("Datum;Fonds\n31.01.2024;1.234,50\n29.02.2024;1.300,25\n");
  assert.equal(own[0].prices.get("2024-01"), 1234.5);
  assert.equal(own[0].prices.get("2024-02"), 1300.25);
});

test("price table: US and UK slash dates, thousands separators, tabs", () => {
  const us = parsePriceTable("Date\tX\n01/31/2024\t1,000\n02/29/2024\t1,100\n").assets[0];
  assert.equal(us.prices.get("2024-02"), 1100);
  const uk = parsePriceTable("Date,X\n31/01/2024,5\n29/02/2024,6\n").assets[0];
  assert.equal(uk.prices.get("2024-01"), 5);
});

test("price table: unusable input gets a readable error", () => {
  assert.throws(() => parsePriceTable("just one line"), /header row/);
  assert.throws(() => parsePriceTable("Date,A\nfoo,1\nbar,2\n"), /No dates/);
  assert.throws(() => parsePriceTable("Date,A,A\n2024-01-01,1,2\n2024-02-01,1,2\n"), /same name/);
  assert.throws(() => parsePriceTable("Date,A\n2024-01-01,1\n2024-01-02,x\n"), /fewer than two/);
});

test("Yahoo months are labelled correctly in summer and winter time", () => {
  // New York midnight on 1 Jan (EST) and 1 Jul (EDT), with the exchange's current winter offset.
  const result = {
    meta: { gmtoffset: -18000, currency: "USD" },
    timestamp: [Date.UTC(2024, 0, 1, 5) / 1000, Date.UTC(2024, 6, 1, 4) / 1000, Date.UTC(2024, 7, 1, 4) / 1000],
    indicators: { adjclose: [{ adjclose: [10, 20, null] }] },
  };
  const m = toMonthMap(result, new Date("2025-01-15"));
  assert.deepEqual([...m], [["2024-01", 10], ["2024-07", 20]]);
});

test("Yahoo: pence become pounds and the unfinished month is dropped", () => {
  const result = {
    meta: { gmtoffset: 0, currency: "GBp" },
    timestamp: [Date.UTC(2024, 10, 1) / 1000, Date.UTC(2024, 11, 1) / 1000],
    indicators: { adjclose: [{ adjclose: [2500, 2600] }] },
  };
  const m = toMonthMap(result, new Date("2024-12-20"));
  assert.deepEqual([...m], [["2024-11", 25]]);
});

test("company names are tidied", () => {
  assert.equal(cleanName("Apple  Inc. Common Stock"), "Apple Inc.");
  assert.equal(cleanName("Alphabet Inc. Class A Common Stock"), "Alphabet Inc.");
  assert.equal(cleanName("Siemens Aktiengesellschaft"), "Siemens Aktiengesellschaft");
});

test("the bundled data is complete and sane", () => {
  const dir = new URL("../docs/data/", import.meta.url);
  const real = JSON.parse(readFileSync(new URL("prices.json", dir)));
  const uni = JSON.parse(readFileSync(new URL("universe.json", dir)));
  const latest = real.months.at(-1);
  const ids = new Set();
  const chunks = new Map();
  assert.ok(uni.assets.length > 1000, "the index companies are there");
  for (const u of uni.assets) {
    assert.ok(!ids.has(u.id), `${u.id} appears once`);
    ids.add(u.id);
    assert.ok(u.name && u.groups.length > 0, `${u.id} has a name and a group`);
    if (u.currency !== "USD") assert.ok(real.fx[u.currency], `exchange rate for ${u.currency} (${u.id})`);
    let series;
    if (u.chunk == null) {
      series = real.series[u.id];
      assert.ok(series, `${u.id} has data`);
      assert.equal(series.length, real.months.length);
    } else {
      if (!chunks.has(u.chunk)) chunks.set(u.chunk, JSON.parse(readFileSync(new URL(`chunks/${u.chunk}.json`, dir))));
      const c = chunks.get(u.chunk)[u.id];
      assert.ok(c, `${u.id} is in chunk ${u.chunk}`);
      assert.equal(c.s + c.p.length, real.months.length, `${u.id} runs to ${latest}`);
      series = c.p;
    }
    const prices = series.filter((v) => v != null);
    assert.ok(prices.length >= 24, `${u.id} has at least two years`);
    assert.ok(prices.every((v) => v > 0), `${u.id} has only positive prices`);
    assert.ok(series.at(-1) != null, `${u.id} has a price for ${latest}`);
  }
});
