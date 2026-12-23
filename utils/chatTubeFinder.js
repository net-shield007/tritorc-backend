'use strict';

// Tube size and gauge finder: for a tube outside diameter (inch fraction, decimal inch or mm) and, optionally, a wall
// gauge (BWG), lists the Tritorc tube tools the catalogue prints for that tube, one group per tool family. It reads the
// exact per-model records built from the Tube Tool Catalogue (scripts/data/catalogue-tube-tools.json), so the figures are
// the catalogue's, never estimated. It does not approve a tool for a job: the engineers confirm the choice.
const path = require('path');

const FAMILIES = {
  'T-800/1200': 'Tube expanders T-800 and T-1200 (rolling expanders)',
  'T-8012': 'Tube expanders T-8012',
  'T-1000': 'Boiler tube expanders T-1000', 'T-3000': 'Boiler tube expanders T-3000', 'T-114': 'Boiler tube expanders T-114',
  TA: 'Boiler tube expanders TA', TAF3: 'Boiler tube expanders TAF3',
  TPM: 'Mandrels (TPM series)', TTK: 'Tube seals (TTK)', TTG: 'Tube guides (TTG)', TFT: 'Flaring tools (TFT)', TTF: 'Tube flaring and testing tools (TTF)',
  TOTC: 'One-turn tube cutters (TOTC)', TMTP: 'Tube pullers (TMTP)', TATP: 'Tube cutters (TATP)', TREAMER: 'Tube sheet hole reamers (TR/TM)',
  TCUTTERHEAD: 'Cutter heads (TH/THZ)', TBRUSH: 'Tube cleaning brushes', TSB: 'Tube sheet hole brushes (TSB)', TWR: 'Tube removal tools', TST: 'Grooving tools (TST)',
};
const ORDER = Object.keys(FAMILIES);

// The website page for each tool family (all exist on the site; families without their own page link to the nearest category).
const PAGES = {
  'T-800/1200': ['/tube-expanders/heat-exchanger-tube-expanders-t-800-1200-series-3-rollers', 'T-800/1200 Series Tube Expanders'],
  'T-8012': ['/tube-expanders/heat-exchanger-tube-expanders-t-8012-series', 'T-8012 Series Tube Expanders'],
  'T-1000': ['/tube-expanders/boiler-tube-expanders-t-1000-series', 'T-1000 Series Boiler Tube Expanders'],
  'T-3000': ['/tube-expanders/boiler-tube-expanders-t-3000-series', 'T-3000 Series Boiler Tube Expanders'],
  'T-114': ['/tube-expanders/boiler-tube-expanders-t-114-series', 'T-114 Series Boiler Tube Expanders'],
  TA: ['/tube-expanders/boiler-tube-expanders-ta-series', 'TA Series Boiler Tube Expanders'],
  TAF3: ['/tube-expanders/boiler-tube-expanders-taf3-series', 'TAF3 Series Boiler Tube Expanders'],
  TPM: ['/tube-installation-tools', 'Tube Installation Tools'],
  TTK: ['/tube-installation-tools/tube-to-tubesheet-joint-testing-kit', 'Tube To Sheet Joint Testing Kits'],
  TTG: ['/tube-installation-tools/tube-guide', 'Tube Guides'],
  TFT: ['/tube-installation-tools/flaring-tool', 'Tube Installation Flaring Tools'],
  TTF: ['/tube-installation-tools', 'Tube Installation Tools'],
  TOTC: ['/tube-removal-tools/internal-tube-cutter-totc-series', 'One Turn Internal Tube Cutter'],
  TMTP: ['/tube-removal-tools/manual-tube-puller', 'Manual Tube Puller'],
  TATP: ['/tube-removal-tools/internal-tube-cutter-tatp-series', 'Push Type Internal Tube Cutter, TATP Series'],
  TREAMER: ['/tube-installation-tools/tubesheet-hole-reamer', 'Tube Sheet Hole Reamers'],
  TCUTTERHEAD: ['/tube-cleaners', 'Tube Cleaners'],
  TBRUSH: ['/tube-cleaners', 'Tube Cleaners'],
  TSB: ['/tube-installation-tools/tubesheet-hole-brush', 'Tube Sheet Hole Brushes'],
  TWR: ['/tube-removal-tools', 'Tube Removal Tools'],
  TST: ['/tube-installation-tools/tubesheet-grooving-tool', 'Tube Sheet Grooving Tools, TST Series'],
};

const FRACTION = '\\d+(?:[- ]\\d+\\/\\d+|\\/\\d+|\\.\\d+)?';
const SIZE_RES = [new RegExp(`\\bfor an? (${FRACTION})(?:"|\\s*in\\b|\\s*inch)?\\s*(?:\\([^)]*\\)\\s*)?tube`, 'i'), new RegExp(`\\btube (${FRACTION})"`, 'i'), new RegExp(`(${FRACTION})"\\s*(?:\\([^)]*\\)\\s*)?tube`, 'i')];
const GAUGE_RE = /\bBWG\s*(\d+)(?:\s*-\s*(\d+))?/i;

// "1-1/4", "1 1/4", "3/4", "1.25" -> inches as a number.
function toInch(raw) {
  const s = String(raw).trim().replace(/-/g, ' ');
  let m = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s); if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
  m = /^(\d+)\/(\d+)$/.exec(s); if (m) return Number(m[1]) / Number(m[2]);
  m = /^\d+(?:\.\d+)?$/.exec(s); return m ? Number(s) : null;
}

let cache = null;
function records() {
  if (cache) return cache;
  const data = require(path.join(__dirname, '..', 'scripts', 'data', 'catalogue-tube-tools.json'));
  cache = [];
  for (const r of data.models) {
    if (!FAMILIES[r.series]) continue;
    const t = `${r.heading} ${r.text}`;
    let inch = null;
    for (const re of SIZE_RES) { const m = re.exec(t); if (m) { inch = toInch(m[1]); if (inch) break; } }
    if (!inch) continue;
    const g = GAUGE_RE.exec(t);
    cache.push({ series: r.series, model: r.model, page: r.page, inch, gauge: g ? [Number(g[1]), Number(g[2] || g[1])] : null, text: r.text });
  }
  return cache;
}

// What the visitor typed -> { inch, label } or null. Accepts 1-1/4", 1.25 in, 31.75 mm (matched to the nearest listed tube within 0.3 mm).
function parseSize(input, sizes) {
  const t = String(input || '');
  const mm = /(\d+(?:\.\d+)?)\s*mm\b/i.exec(t);
  if (mm) {
    const want = Number(mm[1]) / 25.4;
    const best = sizes.map((s) => [s, Math.abs(s - want)]).sort((a, b) => a[1] - b[1])[0];
    return best && best[1] * 25.4 <= 0.3 ? { inch: best[0], from: `${mm[1]} mm` } : null;
  }
  const m = new RegExp(`(${FRACTION})\\s*(?:"|”|''|in\\b|inch(?:es)?\\b)?`).exec(t.replace(/\bBWG\b.*$/i, ''));
  const v = m ? toInch(m[1]) : null;
  return v ? { inch: v } : null;
}

const show = (inch) => {
  const whole = Math.floor(inch + 1e-6); const frac = inch - whole;
  const f = [[1 / 8, '1/8'], [1 / 4, '1/4'], [3 / 8, '3/8'], [1 / 2, '1/2'], [5 / 8, '5/8'], [3 / 4, '3/4'], [7 / 8, '7/8']].find(([v]) => Math.abs(v - frac) < 0.004);
  if (frac < 0.004) return `${whole}"`;
  return f ? `${whole ? `${whole}-` : ''}${f[1]}"` : `${inch}"`;
};

// find({ size: '1-1/4 inch' | '31.75 mm', gauge: 'BWG 14' | 14 }) -> { tube, gauge, groups: [{ family, tools: [{ model, page, gauge, text }] }], text }
function find({ size, gauge } = {}) {
  const recs = records();
  const sizes = [...new Set(recs.map((r) => r.inch))].sort((a, b) => a - b);
  const parsed = parseSize(size, sizes);
  if (!parsed) return { groups: [], text: `Give the tube outside diameter, for example 1-1/4 inch or 31.75 mm. Sizes in the catalogue run from ${show(sizes[0])} to ${show(sizes[sizes.length - 1])}.` };
  const tubeRecs = recs.filter((r) => Math.abs(r.inch - parsed.inch) < 0.004);
  if (!tubeRecs.length) return { tube: show(parsed.inch), groups: [], text: `${show(parsed.inch)} is not a tube size printed in the Tritorc tube tool catalogue. Sizes run from ${show(sizes[0])} to ${show(sizes[sizes.length - 1])}; other sizes are made on request.` };
  const gm = /\d+/.exec(String(gauge == null ? '' : gauge));
  const g = gm ? Number(gm[0]) : null;
  const groups = [];
  for (const series of ORDER) {
    let rows = tubeRecs.filter((r) => r.series === series);
    if (!rows.length) continue;
    if (g != null) {
      const fit = rows.filter((r) => !r.gauge || (g >= Math.min(...r.gauge) && g <= Math.max(...r.gauge)));
      if (fit.length) rows = fit; else continue; // a tool printed only for other gauges does not fit this one
    }
    groups.push({ family: FAMILIES[series], url: PAGES[series][0], page_title: PAGES[series][1], tools: rows.slice(0, 4).map((r) => ({ model: r.model, page: r.page, gauge: r.gauge ? `BWG ${r.gauge[0] === r.gauge[1] ? r.gauge[0] : `${r.gauge[0]}-${r.gauge[1]}`}` : null, text: r.text.slice(0, 380) })), more: Math.max(0, rows.length - 4) });
  }
  const tube = show(parsed.inch);
  const text = groups.length
    ? `Tritorc catalogue tools printed for a ${tube} tube${g != null ? ` at BWG ${g}` : ''}: ${groups.map((x) => x.family).join('; ')}.`
    : `The catalogue prints no tool for a ${tube} tube at BWG ${g}. The wall gauge may be outside the printed range; the team can check.`;
  return { tube, gauge: g != null ? `BWG ${g}` : null, gaugeGiven: g != null, groups, text };
}

module.exports = { PAGES, find, records, parseSize, toInch, FAMILIES };
