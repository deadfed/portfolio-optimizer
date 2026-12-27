// Small hand-written SVG charts. No chart library: four chart types do not
// need one, and the page stays a few kilobytes of readable code.

const NS = "http://www.w3.org/2000/svg";

function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}

function html(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** Round tick values that cover [min, max]. */
export function niceTicks(min, max, count = 5) {
  if (!(max > min)) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return ticks;
}

const pct = (v, digits = 1) => `${(v * 100).toFixed(digits)}%`;
const pctTick = (v, step) => `${(v * 100).toFixed(step < 0.01 ? 1 : 0)}%`;

/** One tooltip per chart container, filled with DOM nodes (never innerHTML). */
function tooltipFor(container) {
  const tip = html("div", "tip");
  tip.hidden = true;
  container.append(tip);
  return {
    show(x, y, title, rows) {
      tip.replaceChildren();
      if (title) tip.append(html("div", "tip-title", title));
      for (const [label, value, key] of rows) {
        const row = html("div", "tip-row");
        if (key) {
          const sw = html("span", "tip-key");
          sw.style.background = key;
          row.append(sw);
        }
        row.append(html("strong", "", value), html("span", "", label));
        tip.append(row);
      }
      tip.hidden = false;
      const box = container.getBoundingClientRect();
      const w = tip.offsetWidth;
      const left = x + 14 + w > box.width ? x - w - 14 : x + 14;
      tip.style.left = `${Math.max(0, left)}px`;
      tip.style.top = `${Math.max(0, y - tip.offsetHeight / 2)}px`;
    },
    hide() { tip.hidden = true; },
  };
}

function frame(container, height) {
  container.replaceChildren();
  container.classList.add("chart");
  const width = Math.max(300, Math.floor(container.clientWidth || 640));
  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img" });
  container.append(root);
  return { root, width, height, tip: tooltipFor(container) };
}

const pointerPos = (event, node) => {
  const box = node.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
};

/**
 * Horizontal bars for portfolio weights. `items`: [{ label, sub, value }].
 * Negative values (short positions) extend left of the zero line.
 */
export function weightBars(container, items, label) {
  const rowH = 30;
  const height = items.length * rowH + 12;
  const { root, width, tip } = frame(container, height);
  root.setAttribute("aria-label", label);
  const longest = Math.max(...items.map((d) => d.label.length));
  const left = Math.min(width * 0.36, 16 + longest * 7.4);
  const right = 58;
  const lo = Math.min(0, ...items.map((d) => d.value));
  const hi = Math.max(0.0001, ...items.map((d) => d.value));
  const x = (v) => left + ((v - lo) / (hi - lo)) * (width - left - right);
  root.append(svg("line", { x1: x(0), x2: x(0), y1: 2, y2: height - 6, class: "axis" }));
  items.forEach((d, i) => {
    const y = i * rowH + 8;
    const g = svg("g", { class: "bar-row", tabindex: 0 });
    g.append(svg("rect", { x: 0, y: y - 4, width, height: rowH, fill: "transparent" }));
    g.append(svg("text", { x: left - 10, y: y + 13, "text-anchor": "end", class: "label" }, d.label));
    const x0 = Math.min(x(0), x(d.value));
    const w = Math.abs(x(d.value) - x(0));
    if (w > 0.5) {
      // Rounded at the data end, square at the zero line.
      const r = Math.min(4, w);
      const h = 18;
      const path = d.value >= 0
        ? `M${x0},${y} h${w - r} a${r},${r} 0 0 1 ${r},${r} v${h - 2 * r} a${r},${r} 0 0 1 ${-r},${r} h${-(w - r)} z`
        : `M${x0 + w},${y} h${-(w - r)} a${r},${r} 0 0 0 ${-r},${r} v${h - 2 * r} a${r},${r} 0 0 0 ${r},${r} h${w - r} z`;
      g.append(svg("path", { d: path, class: "bar" }));
    }
    const tx = d.value >= 0 ? x(d.value) + 6 : x(0) + 6;
    g.append(svg("text", { x: tx, y: y + 13, class: "value" }, pct(d.value)));
    const show = () => tip.show(x(Math.max(d.value, 0)), y + 9, d.sub || d.label, [["weight", pct(d.value, 2)]]);
    g.addEventListener("pointermove", show);
    g.addEventListener("focus", show);
    g.addEventListener("pointerleave", tip.hide);
    g.addEventListener("blur", tip.hide);
    root.append(g);
  });
}

/**
 * Risk/return picture: the efficient frontier, each asset, and marked portfolios.
 * opts: { frontier: [{vol, ret}], assets: [{label, name, vol, ret}],
 *         marks: [{label, vol, ret, kind}], riskFree, tangent: {vol, ret} | null }
 * kind: "chosen" | "equal" | "landmark"
 */
export function frontierChart(container, opts) {
  const height = 380;
  const { root, width, tip } = frame(container, height);
  root.setAttribute("aria-label", "Expected return against risk for the efficient frontier, each asset and the marked portfolios");
  const m = { top: 16, right: 20, bottom: 44, left: 52 };
  const pts = [...opts.frontier, ...opts.assets, ...opts.marks];
  const maxVol = Math.max(...pts.map((p) => p.vol)) * 1.08;
  let minRet = Math.min(0, opts.riskFree, ...pts.map((p) => p.ret));
  let maxRet = Math.max(...pts.map((p) => p.ret), opts.riskFree);
  const pad = (maxRet - minRet) * 0.08 || 0.01;
  maxRet += pad;
  if (minRet < 0) minRet -= pad;
  const xt = niceTicks(0, maxVol, 6);
  const yt = niceTicks(minRet, maxRet, 6);
  const x = (v) => m.left + (v / maxVol) * (width - m.left - m.right);
  const y = (v) => height - m.bottom - ((v - minRet) / (maxRet - minRet)) * (height - m.top - m.bottom);

  for (const t of yt) {
    root.append(svg("line", { x1: m.left, x2: width - m.right, y1: y(t), y2: y(t), class: t === 0 ? "axis" : "grid" }));
    root.append(svg("text", { x: m.left - 8, y: y(t) + 4, "text-anchor": "end", class: "tick" }, pctTick(t, yt[1] - yt[0])));
  }
  for (const t of xt) {
    root.append(svg("text", { x: x(t), y: height - m.bottom + 18, "text-anchor": "middle", class: "tick" }, pctTick(t, xt[1] - xt[0])));
  }
  root.append(svg("line", { x1: m.left, x2: width - m.right, y1: height - m.bottom, y2: height - m.bottom, class: "axis" }));
  root.append(svg("text", { x: (m.left + width - m.right) / 2, y: height - 6, "text-anchor": "middle", class: "axis-title" }, "Risk (volatility per year)"));
  const yTitle = svg("text", { x: 14, y: (m.top + height - m.bottom) / 2, "text-anchor": "middle", class: "axis-title", transform: `rotate(-90 14 ${(m.top + height - m.bottom) / 2})` }, "Expected return per year");
  root.append(yTitle);

  // Capital market line: cash blended with the best risk-adjusted portfolio.
  if (opts.tangent && opts.tangent.vol > 0 && opts.tangent.ret > opts.riskFree) {
    const slope = (opts.tangent.ret - opts.riskFree) / opts.tangent.vol;
    const endVol = Math.min(maxVol, (maxRet - opts.riskFree) / slope);
    root.append(svg("line", { x1: x(0), y1: y(opts.riskFree), x2: x(endVol), y2: y(opts.riskFree + slope * endVol), class: "reference" }));
  }

  if (opts.frontier.length > 1) {
    root.append(svg("path", { d: opts.frontier.map((p, i) => `${i ? "L" : "M"}${x(p.vol).toFixed(1)},${y(p.ret).toFixed(1)}`).join(""), class: "frontier" }));
  }

  // Labels: place each only where it does not sit on top of one already placed.
  const placed = [];
  const placeLabel = (px, py, text, cls) => {
    const w = text.length * 6.6 + 4;
    const spots = [[px + 9, py + 4, "start"], [px - 9, py + 4, "end"], [px, py - 10, "middle"], [px, py + 19, "middle"]];
    for (const [lx, ly, anchor] of spots) {
      const x0 = anchor === "start" ? lx : anchor === "end" ? lx - w : lx - w / 2;
      const box = { x0, x1: x0 + w, y0: ly - 11, y1: ly + 3 };
      if (box.x0 < m.left || box.x1 > width - 2 || box.y0 < 2 || box.y1 > height - m.bottom) continue;
      if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
      placed.push(box);
      root.append(svg("text", { x: lx, y: ly, "text-anchor": anchor, class: cls }, text));
      return;
    }
  };
  const hits = [];
  const dot = (p, cls, r) => {
    const px = x(p.vol);
    const py = y(p.ret);
    placed.push({ x0: px - r - 2, x1: px + r + 2, y0: py - r - 2, y1: py + r + 2 });
    return [px, py];
  };
  // Reserve space for every dot first, then draw and label in priority order.
  const order = [
    ...opts.marks.filter((k) => k.kind === "chosen").map((p) => ({ p, cls: "dot-chosen", r: 7, lab: "label strong" })),
    ...opts.marks.filter((k) => k.kind === "equal").map((p) => ({ p, cls: "dot-equal", r: 5.5, lab: "label" })),
    ...opts.marks.filter((k) => k.kind === "landmark").map((p) => ({ p, cls: "dot-landmark", r: 5, lab: "label" })),
    ...opts.assets.map((p) => ({ p, cls: "dot-asset", r: 4.5, lab: "tick" })),
  ];
  for (const o of order) [o.px, o.py] = dot(o.p, o.cls, o.r);
  for (const o of [...order].reverse()) {
    root.append(svg("circle", { cx: o.px, cy: o.py, r: o.r, class: o.cls }));
    hits.push(o);
  }
  for (const o of order) placeLabel(o.px, o.py, o.p.label, o.lab);

  // Nearest point wins, so nobody has to land exactly on a small dot.
  const overlay = svg("rect", { x: 0, y: 0, width, height, fill: "transparent" });
  const ring = svg("circle", { r: 10, class: "hover-ring", visibility: "hidden" });
  root.append(ring, overlay);
  overlay.addEventListener("pointermove", (e) => {
    const pos = pointerPos(e, root);
    const sx = width / root.getBoundingClientRect().width;
    const px = pos.x * sx;
    const py = pos.y * sx;
    let best = null;
    let bestD = 40 ** 2;
    for (const h of hits) {
      const d = (h.px - px) ** 2 + (h.py - py) ** 2;
      if (d < bestD) { bestD = d; best = h; }
    }
    if (!best) { tip.hide(); ring.setAttribute("visibility", "hidden"); return; }
    ring.setAttribute("cx", best.px);
    ring.setAttribute("cy", best.py);
    ring.setAttribute("visibility", "visible");
    tip.show(best.px / sx, best.py / sx, best.p.name || best.p.label, [["expected return", pct(best.p.ret)], ["risk", pct(best.p.vol)]]);
  });
  overlay.addEventListener("pointerleave", () => { tip.hide(); ring.setAttribute("visibility", "hidden"); });
}

/**
 * Growth of 100 over time. series: [{ name, color, values }], labels: month keys
 * (values has one more entry than labels: the starting 100).
 */
export function growthChart(container, labels, series) {
  const height = 300;
  const { root, width, tip } = frame(container, height);
  root.setAttribute("aria-label", "Growth of 100 invested at the start of the period");
  const m = { top: 14, right: 20, bottom: 30, left: 52 };
  const all = series.flatMap((s) => s.values);
  const yt = niceTicks(Math.min(100, ...all) * 0.97, Math.max(...all) * 1.03, 5);
  const lo = Math.min(yt[0], Math.min(...all));
  const hi = Math.max(yt[yt.length - 1], Math.max(...all));
  const n = series[0].values.length;
  const x = (i) => m.left + (i / (n - 1)) * (width - m.left - m.right);
  const y = (v) => height - m.bottom - ((v - lo) / (hi - lo)) * (height - m.top - m.bottom);
  for (const t of yt) {
    root.append(svg("line", { x1: m.left, x2: width - m.right, y1: y(t), y2: y(t), class: "grid" }));
    root.append(svg("text", { x: m.left - 8, y: y(t) + 4, "text-anchor": "end", class: "tick" }, t.toFixed(0)));
  }
  root.append(svg("line", { x1: m.left, x2: width - m.right, y1: y(100), y2: y(100), class: "reference" }));
  // One tick per year, thinned out when the plot is narrow.
  const years = [];
  labels.forEach((k, i) => { if (k.endsWith("-01")) years.push([i + 1, k.slice(0, 4)]); });
  const every = Math.ceil(years.length / Math.max(2, Math.floor((width - m.left - m.right) / 56)));
  years.forEach(([i, yr], k) => {
    if (k % every === 0) root.append(svg("text", { x: x(i), y: height - m.bottom + 18, "text-anchor": "middle", class: "tick" }, yr));
  });
  for (const s of series) {
    root.append(svg("path", { d: s.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(""), class: "line", stroke: s.color }));
    root.append(svg("circle", { cx: x(n - 1), cy: y(s.values[n - 1]), r: 4, fill: s.color, class: "end-dot" }));
  }
  const cross = svg("line", { y1: m.top, y2: height - m.bottom, class: "crosshair", visibility: "hidden" });
  const overlay = svg("rect", { x: m.left, y: 0, width: width - m.left - m.right, height, fill: "transparent" });
  root.append(cross, overlay);
  overlay.addEventListener("pointermove", (e) => {
    const sx = width / root.getBoundingClientRect().width;
    const px = pointerPos(e, root).x * sx;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.left) / (width - m.left - m.right)) * (n - 1))));
    cross.setAttribute("x1", x(i));
    cross.setAttribute("x2", x(i));
    cross.setAttribute("visibility", "visible");
    tip.show(x(i) / sx, 60, i === 0 ? "Start" : labels[i - 1], series.map((s) => [s.name, s.values[i].toFixed(0), s.color]));
  });
  overlay.addEventListener("pointerleave", () => { tip.hide(); cross.setAttribute("visibility", "hidden"); });
}

/** Blue (−1) → grey (0) → red (+1). */
function divergingColor(v, dark) {
  const mid = dark ? [56, 56, 56] : [239, 239, 239];
  const end = v < 0 ? (dark ? [51, 140, 237] : [37, 125, 224]) : dark ? [235, 98, 99] : [220, 60, 61];
  const t = Math.min(1, Math.abs(v));
  return `rgb(${mid.map((c, i) => Math.round(c + (end[i] - c) * t)).join(",")})`;
}

/** Correlation grid, built as a real table so it reads without colour too. */
export function correlationGrid(container, labels, names, C, dark) {
  container.replaceChildren();
  const table = html("table", "corr");
  const head = html("tr");
  head.append(html("th"));
  labels.forEach((l, j) => {
    const th = html("th", "", l);
    th.title = names[j];
    th.scope = "col";
    head.append(th);
  });
  table.append(head);
  C.forEach((row, i) => {
    const tr = html("tr");
    const th = html("th", "", labels[i]);
    th.title = names[i];
    th.scope = "row";
    tr.append(th);
    row.forEach((v, j) => {
      const td = html("td", "", i === j ? "1" : v.toFixed(2));
      td.style.background = divergingColor(i === j ? 1 : v, dark);
      const strong = Math.abs(v) > 0.55 || i === j;
      td.style.color = dark ? "#efefef" : strong ? "#ffffff" : "#191919";
      td.title = `${names[i]} and ${names[j]}: ${v.toFixed(2)}`;
      tr.append(td);
    });
    table.append(tr);
  });
  container.append(table);
}
