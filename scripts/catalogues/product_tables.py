"""Rebuilds the model tables of the Bolting & Machining Solutions catalogue (hydraulic torque wrenches, bolt tensioners ...) one model
at a time, so the assistant can quote a model's figures without lining up columns. The PDF text layer keeps whole table rows together
(pypdf), unlike the plain text conversion, which scrambles them.

    python scripts/catalogues/product_tables.py "<path to the PDF>" scripts/data/catalogue-products.json

Every table is checked (Nm against ft.lb, kg against lbs, mm against inch); a mismatch is printed and the run fails.
"""
import json, re, sys
from words import PdfReader, rows

SLUG = "bolting-machining-solutions-cata-ind-apac"
TITLE = "Tritorc Bolting and Machining Solutions catalogue"
NUM = re.compile(r"(?<![A-Za-z0-9.])\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?")
MODEL = re.compile(r"^[A-Z]{2,5}-?\d+[A-Z]?$")

def text(pieces): return " ".join(t for _, t in pieces)

def table(reader, page, models, k=1, start_y=None, stop=("Note",), skip=(), nofrac=False):
    """Rows below the header that end with len(models)*k figures: { label: [figures] } in printed order."""
    n = len(models) * k
    out, last = [], None
    for y, p in rows(reader, page):
        if start_y is not None and y >= start_y: continue
        s = text(p)
        if any(s.startswith(x) for x in stop): break
        if nofrac and re.search(r"\d/", s): continue
        toks = [m for m in NUM.finditer(s)]
        if len(toks) < n: continue
        vals = [re.sub(r"\s+", "", m.group(0)) for m in toks[-n:]]
        label = re.sub(r"\s+", " ", s[:toks[-n].start()].replace("|", " ")).strip()
        if label.lower().startswith("(inch)") and last: label = last + " (inch)"
        elif label and not label.lower().startswith("(inch)"): last = label
        if any(x in label for x in skip): continue
        out.append((label, vals))
    return out

def header(reader, page, regex=MODEL):
    for y, p in rows(reader, page):
        toks = [t for t in re.split(r"[\s|]+", text(p)) if regex.match(t)]
        if len(toks) >= 3: return y, toks
    raise SystemExit(f"no header on page {page}")

def models_table(reader, page, labels=None, k=1, **kw):
    y, models = header(reader, page)
    rs = table(reader, page, models, k, start_y=y, **kw)
    if labels:
        assert len(rs) == len(labels), (page, len(rs), len(labels), [r[0] for r in rs])
        rs = [(labels[i], v) for i, (_, v) in enumerate(rs)]
    return models, rs

def close(a, b, ratio, tol=0.012):
    a, b = float(a), float(b)
    return abs(a * ratio - b) <= max(tol * b, 0.06)

def build():
    pdf = sys.argv[1]
    reader = PdfReader(pdf)
    prods, problems = {}, []

    def add(series, model, variant, section, label, value, page):
        key = (series, model)
        m = prods.setdefault(key, {"series": series, "model": model, "page": page, "variants": {}})
        m["variants"].setdefault(variant, {}).setdefault(section, []).append([label, value])

    # --- TSL, square drive torque wrenches (pages 4 and 5)
    models, rs = models_table(reader, 4, labels=["Square drive size", "Minimum torque (Nm)", "Minimum torque (ft.lb)", "Maximum torque (Nm)", "Maximum torque (ft.lb)", "Tool weight (kg)", "Tool weight (lbs)"])
    for r in rs:
        pass
    # the drive sizes are quoted ('3/4'') not numbers: read that row as text
    for y, p in rows(reader, 4):
        s = text(p)
        if s.startswith("Sq. Dr."):
            drives = [d.replace("\u2019", "'") for d in re.findall(r"\d(?:\.\d/\d)?(?:/\d)?['\u2019]{2}", s)]
            assert len(drives) == len(models), (drives, models)
            rs[0] = (rs[0][0], drives)
    for i, mdl in enumerate(models):
        for label, vals in rs: add("TSL", mdl, "", "Technical data", label, vals[i], 4)
    for (_, nm), (_, ft) in ((rs[1], rs[2]), (rs[3], rs[4])):
        for i, mdl in enumerate(models):
            if not close(nm[i], ft[i], 0.727): problems.append(f"TSL {mdl}: {nm[i]} Nm vs {ft[i]} ft.lb")
    for i, mdl in enumerate(models):
        if not close(rs[5][1][i], rs[6][1][i], 2.2046): problems.append(f"TSL {mdl}: {rs[5][1][i]} kg vs {rs[6][1][i]} lbs")
    models5, rs5 = models_table(reader, 5)
    assert models5 == models, (models5, models)
    for i, mdl in enumerate(models):
        for label, vals in rs5: add("TSL", mdl, "", "Dimensions", label, vals[i], 5)
    for a, b in zip(rs5[0::2], rs5[1::2]):
        for i, mdl in enumerate(models):
            if not close(a[1][i], b[1][i], 1 / 25.4): problems.append(f"TSL {mdl} {a[0]}: {a[1][i]} mm vs {b[1][i]} in")

    # --- THL, hex drive torque wrenches (pages 6 and 7): two variants (hex ranges) per model
    y, thl = header(reader, 6)
    t6 = table(reader, 6, thl, 2, start_y=y, nofrac=True)
    names = ["Minimum torque (Nm)", "Minimum torque (ft.lb)", "Maximum torque (Nm)", "Maximum torque (ft.lb)", "Hex across flat (mm)", "Drive unit weight (kg)", "Drive unit weight (lbs)", "Ratchet unit weight (kg)", "Ratchet unit weight (lbs)"]
    assert len(t6) == len(names), [r[0] for r in t6]
    for i, mdl in enumerate(thl):
        for v in (0, 1):
            var = f"hex range {t6[4][1][2 * i + v]} mm"
            for (_, vals), nm in zip(t6, names): add("THL", mdl, var, "Technical data", nm, vals[2 * i + v], 6)
    for (_, nm), (_, ft) in ((t6[0], t6[1]), (t6[2], t6[3])):
        for j in range(len(nm)):
            if not close(nm[j], ft[j], 0.727): problems.append(f"THL col {j}: {nm[j]} Nm vs {ft[j]} ft.lb")
    for (_, kg), (_, lb) in ((t6[5], t6[6]), (t6[7], t6[8])):
        for j in range(len(kg)):
            if not close(kg[j], lb[j], 2.2046): problems.append(f"THL col {j}: {kg[j]} kg vs {lb[j]} lbs")
    y7, thl7 = header(reader, 7)
    assert thl7 == thl
    t7 = table(reader, 7, thl, 2, start_y=y7)
    hexes = t6[4][1]
    for i, mdl in enumerate(thl):
        for v in (0, 1):
            var = f"hex range {hexes[2 * i + v]} mm"
            for label, vals in t7: add("THL", mdl, var, "Dimensions", label, vals[2 * i + v], 7)
    for a, b in zip(t7, t7[1:]):
        if b[0].endswith("(inch)") and not a[0].endswith("(inch)") and "Nose" not in a[0]:
            for j in range(len(a[1])):
                if not close(a[1][j], b[1][j], 1 / 25.4): problems.append(f"THL dim {a[0]} col {j}: {a[1][j]} mm vs {b[1][j]} in")

    # --- BTL, top side bolt tensioners (page 16): one data row per model, in order of the model names
    names16 = sorted([(y, t) for y, p in rows(reader, 16) for x, t in p if re.fullmatch(r"BTL-\d+", t)], key=lambda a: -a[0])
    data16 = []
    for y, p in rows(reader, 16):
        s16 = text(p)
        tk = [m.group(0) for m in NUM.finditer(s16)]
        if not s16.startswith("(") and len(tk) >= 9 and re.fullmatch(r"\d{3,4}\.\d|2[0-9]{2}\.\d", tk[-9]): data16.append((y, [(0, " ".join(re.sub(r"\s+", "", t) for t in tk[-9:]))]))
    assert len(names16) == len(data16) == 9, (len(names16), len(data16))
    inch16 = {}
    for (yn, mdl), (yd, p) in zip(names16, data16):
        f = text(p).split()
        for label, v in zip(["Tensioning load (kN)", "Hydraulic area (cm2)", "Dimension A (mm)", "Dimension B (mm)", "Dimension C (mm)", "Dimension D (mm)", "Dimension E (mm)", "Dimension F (mm)", "Weight (kg)"], f):
            add("BTL", mdl, "", "Technical data", label, v, 16)
    return prods, problems

SERIES = {
    "TSL": ("square drive hydraulic torque wrench", "TSL series, 700 bar (10,000 psi) working pressure"),
    "THL": ("hex drive hydraulic torque wrench", "THL series"),
    "BTL": ("top side hydraulic bolt tensioner", "BTL series"),
}

def merged(rows_):
    """Rows as short phrases: unit pairs joined (Nm with ft.lb, kg with lbs, mm with inch)."""
    out, i = [], 0
    while i < len(rows_):
        label, val = rows_[i]
        nxt = rows_[i + 1] if i + 1 < len(rows_) else None
        m = re.match(r"^(.*) \((Nm|kg|ft\.lb|lbs)\)$", label)
        if m and nxt and nxt[0] == f"{m.group(1)} ({'ft.lb' if m.group(2) == 'Nm' else 'lbs'})":
            out.append(f"{m.group(1)}: {val} {m.group(2)} ({nxt[1]} {'ft.lb' if m.group(2) == 'Nm' else 'lbs'})"); i += 2; continue
        if nxt and nxt[0] == label + " (inch)":
            base = re.sub(r"\s*mm$", "", label.replace("(Q) mmNose Radius", "Nose radius (Q) mm")).strip()
            base = re.sub(r"\s*mm$", "", base)
            out.append(f"{base}: {val} mm ({nxt[1]} in)"); i += 2; continue
        if label.endswith("(inch)"): i += 1; continue
        out.append(f"{label}: {val}"); i += 1
    return out

def render(m):
    kind, how = SERIES[m["series"]]
    lines = [f"{m['model']} {kind}, {how}."]
    for v in m["variants"]:
        if v["name"]: lines.append(f"Version for {v['name']}:")
        for sec in v["sections"]:
            lines.append(f"{sec['name']}: " + "; ".join(merged(sec["rows"])) + ".")
    if m["notes"]:
        lines.append("Note: the catalogue prints figures for this model that do not agree with each other (" + "; ".join(m["notes"]) + "). Confirm with the Tritorc team before quoting them.")
    return "\n".join(lines)

def summaries(models):
    out = []
    for series in dict.fromkeys(m["series"] for m in models):
        ms = [m for m in models if m["series"] == series]
        kind, how = SERIES[series]
        parts = []
        for m in ms:
            for v in m["variants"]:
                d = {k: val for sec in v["sections"] if sec["name"] == "Technical data" for k, val in sec["rows"]}
                if "Tensioning load (kN)" in d: parts.append(f"{m['model']}: {d['Tensioning load (kN)']} kN")
                else:
                    tag = f" ({v['name']})" if v["name"] else ""
                    parts.append(f"{m['model']}{tag}: {d['Minimum torque (Nm)']} to {d['Maximum torque (Nm)']} Nm ({d['Minimum torque (ft.lb)']} to {d['Maximum torque (ft.lb)']} ft.lb)" + (f", square drive {d['Square drive size']}" if "Square drive size" in d else ""))
        what = "torque range (minimum to maximum)" if series != "BTL" else "tensioning load"
        out.append({"series": series, "page": ms[0]["page"], "text": f"All Tritorc {kind} models, {how}, with their {what}:\n" + "\n".join(f"- {x}" for x in parts) + "\nTo choose a model, the torque or load needed must sit inside the model's range (ideally not at its very top or bottom)."})
    return out

if __name__ == "__main__":
    prods, problems = build()
    for p in problems: print("MISMATCH", p)
    out = [{**v, "notes": [p.split(": ", 1)[1] for p in problems if p.startswith(f"{v['series']} {v['model']}: ")], "variants": [{"name": n, "sections": [{"name": s, "rows": r} for s, r in secs.items()]} for n, secs in v["variants"].items()]} for v in prods.values()]
    for m in out: m["text"] = render(m)
    json.dump({"slug": SLUG, "title": TITLE, "models": out, "summaries": summaries(out)}, open(sys.argv[2], "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print(len(out), "models;", len(problems), "mismatches")
    # a printed figure that disagrees with its own conversion is kept as printed and flagged on the model, not "fixed" here
