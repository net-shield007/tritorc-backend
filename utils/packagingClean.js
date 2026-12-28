// Checks what the packaging pages send. A quote request comes from the public website and the catalogue is shown on it,
// so only known fields of the right kind are kept; everything else is dropped.
const TYPES = ['pelican', 'mailer', 'carton', 'flight', 'crate', 'metal', 'carry'];
const FILLS = ['cut_foam', 'expanding_foam', 'dividers', 'cradle', 'compartments'];
const FAMILIES = ['wrench', 'tensioner', 'socket', 'cutter', 'spreader', 'splitter', 'manual', 'multiplier', 'pump'];
const LOOKS = ['tsl3', 'thl4', 'mst', 'btl', 'slt', 'socket16', 'tcsl24'];
const CADS = ['c382719', 'c433016'];
const TAPES = ['tritorc', 'white', 'clear', 'custom'];
const FACES = ['top', 'front', 'side'];
const PICTURE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

const text = (v, max) => (typeof v === 'string' || typeof v === 'number'
  ? String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const multiline = (v, max) => (typeof v === 'string'
  ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const number = (v, min, max) => {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const whole = (v, min, max) => { const n = number(v, min, max); return n === null ? null : Math.round(n); };
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const rows = (v, max) => (Array.isArray(v) ? v.slice(0, max).map(obj) : []);
const sizes = (v) => {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const out = v.map((n) => number(n, 1, 10000));
  return out.includes(null) ? null : out;
};
// Drops empty values, so the stored record stays small.
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));

const MAX_PACKAGES = 40;

// Returns { details, error }: details is what is stored and shown to the team.
function cleanRequest(raw) {
  const r = obj(raw);
  const c = obj(r.customer);
  const d = obj(r.delivery);
  const packages = rows(obj(r.selection).packages, MAX_PACKAGES).filter((p) => TYPES.includes(p.type)).map((p) => {
    const item = obj(p.item);
    const model = text(item.model, 60);
    return compact({
      code: text(p.code, 40), type: p.type, name: text(p.name, 160),
      L: number(p.L, 1, 6000), W: number(p.W, 1, 6000), H: number(p.H, 1, 6000),
      cad: CADS.includes(p.cad) ? p.cad : null, for: text(p.for, 200), custom: p.custom === true ? true : null,
      qty: whole(p.qty, 1, 999) || 1, n: whole(p.n, 1, 12) || 1,
      item: model ? compact({ model, af: number(item.af, 1, 500), drive: text(item.drive, 20), motor: text(item.motor, 40) }) : null,
    });
  });
  if (!packages.length) return { error: 'Choose at least one package before you send the request.' };
  return {
    details: {
      type: 'packaging',
      customer: {
        name: text(c.name, 200), company: text(c.company, 200), email: text(c.email, 254).toLowerCase(),
        phone: text(c.phone, 40), phone_full: text(c.phone_full, 40), country: text(c.country, 100),
        country_code: /^[A-Z]{2}$/.test(c.country_code) ? c.country_code : '', title: text(c.title, 120),
      },
      delivery: {
        city: text(d.city, 120), country: text(d.country, 100),
        date: /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : '',
      },
      notes: multiline(r.notes, 4000),
      selection: { packages },
      lines: rows(r.lines, MAX_PACKAGES * 2).map((l) => ({
        qty: whole(l.qty, 1, 99999) || 1, name: text(l.name, 200), kind: l.kind === 'tool' ? 'tool' : 'packaging',
      })),
      shipment: rows(r.shipment, MAX_PACKAGES).filter((p) => TYPES.includes(p.kind)).map((p) => ({
        title: text(p.title, 160), sub: text(p.sub, 200), size: sizes(p.size), inner: sizes(p.inner),
        contents: (Array.isArray(p.contents) ? p.contents : []).slice(0, 10).map((x) => text(x, 200)),
        kind: p.kind, code: text(p.code, 40), custom: p.custom === true, qty: whole(p.qty, 1, 999) || 1,
      })),
    },
  };
}

// The picture is only a help for the team: a bad one is left out, the request still counts.
const MAX_SNAPSHOT = 2 * 1024 * 1024;
function readSnapshot(raw) {
  const m = typeof raw === 'string' && /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
  if (!m) return null;
  const data = Buffer.from(m[1], 'base64');
  return data.length <= MAX_SNAPSHOT && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff ? data : null;
}

// Returns { catalog, error }. A bad row stops the save, so staff never lose rows without being told.
function cleanCatalog(raw) {
  const src = obj(raw);
  const bad = (msg) => { const e = new Error(msg); e.invalid = true; throw e; };
  const list = (part, max, fn) => {
    if (src[part] === null || src[part] === undefined) return null; // null: the page's built-in list
    if (!Array.isArray(src[part])) bad(`The ${part} list is not valid.`);
    if (src[part].length > max) bad(`The ${part} list is too long (${max} rows at most).`);
    return src[part].map((row, i) => fn(obj(row), (what) => bad(`${part}, row ${i + 1}: ${what}.`)));
  };
  const size = (row, k, fail) => number(row[k], 0.1, 6000) ?? fail(`${k} must be a size in mm, up to 6000`);
  const picture = (v, fail) => (typeof v === 'string' && PICTURE.test(v) ? v : fail('the image is not a PNG, JPEG or WebP picture'));
  try {
    const packages = list('packages', 2000, (p, fail) => compact({
      code: text(p.code, 40) || fail('the code is empty'),
      type: TYPES.includes(p.type) ? p.type : fail('unknown package type'),
      name: text(p.name, 160), L: size(p, 'L', fail), W: size(p, 'W', fail), H: size(p, 'H', fail),
      for: text(p.for, 300), max_kg: number(p.max_kg, 0, 100000), cost: number(p.cost, 0, 1e9), supplier: text(p.supplier, 200),
      cad: CADS.includes(p.cad) ? p.cad : null,
    }));
    const tools = list('tools', 2000, (t, fail) => ({
      model: /^(__PROTO__|CONSTRUCTOR|PROTOTYPE)$/i.test(text(t.model, 60)) ? fail('this model name cannot be used') : text(t.model, 60) || fail('the model is empty'),
      family: FAMILIES.includes(t.family) ? t.family : fail('unknown tool family'),
      series: text(t.series, 60), name: text(t.name, 160), L: size(t, 'L', fail), W: size(t, 'W', fail), H: size(t, 'H', fail),
      kg: number(t.kg, 0, 100000) ?? '', look: LOOKS.includes(t.look) ? t.look : '',
      used_with: ['wrench', 'tensioner'].includes(t.used_with) ? t.used_with : '',
    }));
    const rules = list('rules', 1000, (r, fail) => ({
      family: [...FAMILIES, 'accessories'].includes(r.family) ? r.family : fail('unknown tool family'),
      series: text(r.series, 60), min_qty: whole(r.min_qty, 1, 999) || 1,
      pack: TYPES.includes(r.pack) ? r.pack : fail('unknown package type'),
      fill: FILLS.includes(r.fill) ? r.fill : fail('unknown fill'),
      together: r.together === 'yes' ? 'yes' : 'no', inside: r.inside === 'handles' ? 'handles' : 'none', note: text(r.note, 600),
    }));
    const given = obj(src.stickers);
    const stickers = {};
    const fail = (what) => bad(`Stickers: ${what}.`);
    for (const type of TYPES) {
      for (const face of FACES) {
        const items = obj(given[type])[face];
        if (!Array.isArray(items)) continue;
        if (items.length > 30) fail('30 stickers at most on one face');
        (stickers[type] ??= {})[face] = items.map(obj).map((s) => ({
          id: /^[\w-]{1,40}$/.test(s.id) ? s.id : fail('a sticker has no valid id'),
          src: picture(s.src, fail), ar: number(s.ar, 0.001, 1000) ?? 1, x: number(s.x, -5, 5) ?? 0.5, y: number(s.y, -5, 5) ?? 0.5,
          w: number(s.w, 0.1, 10000) ?? 100, rot: number(s.rot, -100000, 100000) ?? 0, ...(s.name ? { name: text(s.name, 200) } : {}),
        }));
      }
    }
    const tape = obj(given._tape);
    if (TAPES.includes(tape.style)) {
      stickers._tape = { style: tape.style, ...(tape.src ? { src: picture(tape.src, fail), ar: number(tape.ar, 0.001, 1000) ?? 0.2, name: text(tape.name, 200) } : {}) };
    }
    return { catalog: { packages, tools, rules, stickers } };
  } catch (err) {
    if (err.invalid) return { error: err.message };
    throw err;
  }
}

// What the website may see: procurement's cost, supplier and weight limits stay with the team.
const publicCatalog = (c) => ({
  packages: c.packages ? c.packages.map(({ cost, supplier, max_kg, ...p }) => p) : null,
  tools: c.tools || null, rules: c.rules || null, stickers: c.stickers || {},
});

module.exports = { cleanRequest, readSnapshot, cleanCatalog, publicCatalog, text };
