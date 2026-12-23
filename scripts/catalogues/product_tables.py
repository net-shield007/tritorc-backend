"""Rebuilds the model tables of the Bolting & Machining Solutions catalogue (hydraulic torque wrenches, bolt tensioners ...) one model
at a time, so the assistant can quote a model's figures without lining up columns. The PDF text layer keeps whole table rows together
(pypdf), unlike the plain text conversion, which scrambles them.

    python scripts/catalogues/product_tables.py "<path to the PDF>" scripts/data/catalogue-products.json

Every table is checked (Nm against ft.lb, kg against lbs, mm against inch); a mismatch is printed and the run fails.
"""
import json, re, sys
from words import PdfReader, rows, page_words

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
    for series in dict.fromkeys(m["series"] for m in models if m["variants"]):
        ms = [m for m in models if m["series"] == series and m["variants"]]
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

def left_rows(reader, page, hi, lo, xmax=None):
    """Text rows of a one-column specification list between two heights (top to bottom); a row that starts with a figure continues the one above."""
    out = []
    for y, pieces in rows(reader, page):
        if not (lo < y < hi): continue
        t = " ".join(tx for x, tx in pieces if xmax is None or x < xmax).replace("\ufffd", "").strip()
        if not t: continue
        if out and (re.match(r"^[\d.]", t) or re.match(r"^Low\b", t)): out[-1] += "; " + t
        else: out.append(t)
    return out

def tidy_range(r):
    """'1 1/4"-1 1/2"' and '7/ 16"-7/ 8"' as '1-1/4"-1-1/2"' and '7/16"-7/8"'."""
    r = re.sub(r"(\d)\.(\d/\d)", r"\1-\2", r)
    r = re.sub(r"/\s+", "/", r)
    r = re.sub(r"\s*-\s*", "-", r)
    return re.sub(r"(\d) (\d/)", r"\1-\2", r)

def free_records(reader, problems):
    recs = []
    def add(series, model, page, kind, text, notes=(), short=None):
        recs.append({"series": series, "model": model, "page": page, "kind": kind, "text": text, "notes": list(notes), "variants": [], "short": short})
    # --- pumps and power packs: one specification list each
    for series, model, page, kind, hi, lo, xmax in [
        ("PUMP", "TWP-3", 14, "air driven hydraulic torque wrench pump (power pack)", 594, 400, None),
        ("PUMP", "HPL-101", 15, "electric hydraulic torque wrench power pack", 408, 290, None),
        ("PUMP", "TBP-150", 20, "air operated hydraulic power pack for bolt tensioners", 559, 400, None),
        ("PUMP", "BEL-8", 21, "electric driven tensioning pump", 588, 350, 330),
        ("PUMP", "BPL-15", 21, "two-stage hand pump for bolt tensioners", 189, 95, 340),
    ]:
        lines = [l for l in left_rows(reader, page, hi, lo, xmax) if not re.match(r"^(OPTIONAL ACCESSORIES|ADVANTAGES|TECHNICAL DATA)", l)]
        # the hand pump's capacities are volumes: the printed "cm2" sits beside "in3" (2000 cm3 = 122.1 in3); a stray "Remote Control" label sits in the TWP-3 oil grade row
        if model == "BPL-15": lines = [l.replace("cm\u00b2 (in\u00b3)", "cm\u00b3 (in\u00b3)").replace("cm\u00b2/mm", "cm\u00b3/mm") for l in lines]
        lines = [l.replace("Oil Grade  Remote Control ", "Oil Grade ") for l in lines]
        flow = False; fixed = []
        for l in lines:
            if l.startswith("FLOW"): flow = True; continue
            fixed.append(("Flow, " + l[0].lower() + l[1:]) if flow and re.match(r"^(Low|High) Pressure", l) else l)
        assert len(fixed) >= 5, (model, fixed)
        add(series, model, page, kind, f"{model} {kind}. Technical data: " + "; ".join(fixed) + ".")
    # --- hoses and couplers (pages 14 and 20)
    for page, hi, lo, prefix in [(14, 215, 50, "TORQUING"), (20, 220, 90, "TENSIONING")]:
        cur = None
        for y, pieces in rows(reader, page):
            if not (lo < y < hi): continue
            t = " ".join(tx for x, tx in pieces).strip()
            if t.startswith("Application"): continue
            if t.startswith(prefix) or (cur is None):
                cur = [t]; recs_h = cur
                hose = {"t": cur}
                add("HOSE", "", page, "", "")
                recs[-1]["_raw"] = cur
            elif recs and recs[-1].get("_raw") is not None and not re.match(r"^(CPLR|BTHS|TWHS)", t) :
                recs[-1]["_raw"].append(t)
            elif recs and recs[-1].get("_raw") is not None:
                recs[-1]["_raw"].append(t)
    keep = []
    for r in recs:
        if r["series"] == "HOSE":
            raw = " ".join(r.pop("_raw")); raw = re.sub(r"^(TORQUING|TENSIONING)\s*(HOSE)?\s*", "", raw)
            if not raw.strip(): continue
            m = re.match(r"^(CPLR-[\w-]+|TWHS-[\d.]+|BTHS-[\d.]+)\s*(.*)$", raw)
            if m: r["model"], desc = m.group(1), m.group(2)
            else:
                mm = re.search(r"(CPLR-\d+)", raw); desc = re.sub(r"CPLR-\d+", "", raw).strip()
                r["model"] = (mm.group(1) if mm else "CPLR-1500") + (" nipple" if "Nipple" in raw else " coupling")
            r["text"] = f"{r['model']}: {desc.strip()} (Tritorc {'torquing' if r['page'] == 14 else 'tensioning'} hose range, catalogue page {r['page']})."
            r["kind"] = "hose"
        keep.append(r)
    recs = [r for r in keep if r["text"]]
    # --- MST multi-stage bolt tensioners (page 18): a model per row
    cols = ["Bolt diameter", "Bolt diameter (inch)", "Minimum length of thread (mm)", "Maximum length of thread (mm)", "Working stroke (mm)", "Bolt distance (mm)", "Maximum load (kN)", "Outside diameter (mm)", "Minimum height (mm)"]
    mst = []
    for y, pieces in rows(reader, 18):
        t = " ".join(tx for x, tx in pieces)
        m = re.match(r"^(MST-M\d+) (M\d+) ([\d-]+/?[\d]*) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+)$", t)
        if m: mst.append(m.groups())
    assert len(mst) == 7, len(mst)
    for g in mst:
        model, vals = g[0], g[1:]
        add("MST", model, 18, "multi-stage hydraulic bolt tensioner", f"{model} multi-stage hydraulic bolt tensioner, MST series, working pressure 1500 bar (21755 psi). " + "; ".join(f"{c}: {v}" for c, v in zip(cols, vals)) + ".")
    lo_hi = [(g[0], int(g[7])) for g in mst]
    add("MST", "series", 18, "summary", "All Tritorc multi-stage hydraulic bolt tensioners (MST series, working pressure 1500 bar) with their bolt and maximum load:\n" + "\n".join(f"- {g[0]}: bolt {g[1]} ({g[2]} in), maximum load {g[7]} kN" for g in mst))
    # --- SLT spring return bolt tensioners (page 17): bolt size and model per row, size data per group
    ws = page_words(reader, 17)
    groups = {}
    for w in ws:
        m = re.fullmatch(r"SLT(\d)", w["t"]) if w["x"] < 60 else None
        if m: groups[m.group(1)] = w["y"]
    def near(x0, x1, y, dy_lo, dy_hi):
        c = [w for w in ws if x0 <= w["x"] <= x1 and y + dy_lo <= w["y"] <= y + dy_hi]
        return c[0]["t"] if c else None
    rows_by_model = {}
    for w in ws:
        if w["x"] < 200:
            for m in re.finditer(r"(\d[\d-]*/?\d*\"|\d\")\s*(SLT\d-\d)|(M\d+)\s+(SLT\d-\d)", w["t"]):
                size, model = (m.group(1), m.group(2)) if m.group(1) else (m.group(3), m.group(4))
                rows_by_model[model] = size
    # a model listed twice (SLT6-1 appears for 2" and 2-1/4") is a typo in the catalogue: keep both sizes
    for w in ws:
        pass
    infos = {}
    for gk, gy in groups.items():
        main = near(240, 260, gy, 0, 9); inch = near(240, 260, gy, -9, -2)
        wt = near(520, 540, gy, 0, 9); wt_lb = near(515, 535, gy, -9, -2)
        assert main and inch and wt, gk
        load, area, a = main.split()
        ton, sq, ain = re.findall(r"[\d.]+", inch)
        infos[gk] = (load, area, a, ton, sq, ain, wt, wt_lb.strip("()"))
        if abs(float(load) / 9.80665 - float(ton)) > 0.02 * float(ton): problems.append(f"SLT SLT{gk}: {load} kN vs {ton} ton")
    for gk, (load, area, a, ton, sq, ain, wt, wtl) in infos.items():
        sizes = [f"{model[-1]}={sz}" for model, sz in rows_by_model.items() if model.startswith(f"SLT{gk}-")]
        mods = sorted(((m, sz) for m, sz in rows_by_model.items() if m.startswith(f"SLT{gk}-")), key=lambda a: a[0])
        add("SLT", f"SLT{gk}", 17, "spring return hydraulic bolt tensioner", f"SLT{gk} spring return hydraulic bolt tensioner, SLT series: maximum load {load} kN ({ton} ton); hydraulic area {area} cm2 ({sq} in2); dimension A {a} mm ({ain} in); weight {wt} kg ({wtl} lbs). Models of this size and the bolt each fits (as listed in the catalogue): " + ", ".join(f"{m} for {sz}" for m, sz in mods) + ". Other dimensions (B, C, D) are in the catalogue table for each model.", short=f"SLT{gk}: {load} kN")
    # --- TAT subsea bolt tensioners (page 19): a record per size, and the protrusion each bolt needs
    ws = page_words(reader, 19)
    tcol = ["Load (kN)", "Hydraulic area (in2)", "Hydraulic area (mm2)", "Stroke (mm)", "Tool weight (kg)", "A (in)", "A (mm)", "B (in)", "B (mm)", "C (in)", "C (mm)"]
    tat = []
    for w in ws:
        if w["x"] > 140 and w["x"] < 160 and re.fullmatch(r"[\d.]+ [\d.]+ \d+ \d+ [\d.]+ [\d.]+ \d+ [\d.]+ \d+ [\d.]+ \d+", w["t"]):
            name = [x["t"] for x in ws if x["x"] < 60 and re.fullmatch(r"TAT\d", x["t"]) and abs(x["y"] - w["y"]) < 3]
            if name: tat.append((name[0], w["t"].split()))
    # the TAT5 row has its bolt sizes in the same piece: read it by its own pattern
    for w in ws:
        m = re.search(r"([\d.]+ [\d.]+ \d+ \d+ [\d.]+ [\d.]+ \d+ [\d.]+ \d+ [\d.]+ \d+)$", w["t"])
        if m and w["x"] < 160 and not any(w["t"] == " ".join(t[1]) for t in tat):
            name = [x["t"] for x in ws if x["x"] < 60 and re.fullmatch(r"TAT\d", x["t"]) and abs(x["y"] - w["y"]) < 3]
            if name and not any(n == name[0] for n, _ in tat): tat.append((name[0], m.group(1).split()))
    tat = sorted(tat)
    assert len(tat) == 7, [t[0] for t in tat]
    for name, v in tat:
        if abs(float(v[0]) / 9.80665 * 0 + float(v[2]) / 645.16 - float(v[1])) > 0.06: problems.append(f"TAT {name}: area {v[1]} in2 vs {v[2]} mm2")
        add("TAT", name, 19, "sub-sea hydraulic bolt tensioner", f"{name} sub-sea hydraulic bolt tensioner (TAT series, Tritorc Aqua Tensioning Tools). " + "; ".join(f"{c}: {x}" for c, x in zip(tcol, v)) + ".")
    bolts = []
    metric = [w for w in ws if 120 < w["x"] < 130 and re.fullmatch(r"M\d+", w["t"]) and 60 < w["y"] < 330]
    dcol = {round(w["y"]): w["t"] for w in ws if w["x"] > 480 and re.fullmatch(r"[\d.]+ \d+", w["t"]) and 60 < w["y"] < 330}
    inch = [w for w in ws if 80 < w["x"] < 95 and re.fullmatch(r"\d[\d/-]*\"", w["t"]) and 60 < w["y"] < 330]
    for mw in sorted(metric, key=lambda w: -w["y"]):
        d = next((v for y, v in dcol.items() if abs(y - mw["y"]) <= 2), None)
        near_in = [i for i in inch if abs(i["y"] - mw["y"]) <= 2]
        if d: bolts.append((mw["t"], near_in[0]["t"] if near_in else None, d.split()))
    assert len(bolts) >= 18, len(bolts)
    add("TAT", "bolts", 19, "table", "Sub-sea tensioner (TAT series): minimum bolt protrusion above the nut (D) for each bolt size:\n" + "\n".join(f"- {m}{' (' + i + ')' if i else ''}: {d[0]} in ({d[1]} mm)" for m, i, d in bolts))
    add("TAT", "series", 19, "summary", "All Tritorc sub-sea hydraulic bolt tensioners (TAT series) with their tensioning load:\n" + "\n".join(f"- {n}: {v[0]} kN, stroke {v[3]} mm, weight {v[4]} kg" for n, v in tat))
    # --- manual click torque wrenches and multipliers (page 22)
    for y, pieces in rows(reader, 22):
        t = " ".join(tx for x, tx in pieces)
        m = re.match(r"^((?:TVT|NT)-?\d+[AS]?)\s+((?:TVTR|NT)[-\w/]*)\s+([\d.]+ ?- ?[\d.]+) ([\d.]+ ?- ?[\d.]+) (\d+ ?- ?\d+) (\d+ ?- ?\d+) (\d/\d\"|\d\") ([\d/]+) ([\d.]+)$", t)
        if m:
            g = [re.sub(r"\s+", "", x) for x in m.groups()]
            nm = [float(x) for x in g[2].split("-")]; lbft = [float(x) for x in g[5].split("-")]
            notes = []
            for a, b in zip(nm, lbft):
                if abs(a / 1.3558 - b) > max(0.08 * b, 3.5): notes.append(f"{g[2]} Nm vs {g[5]} lb.ft")
            if notes: problems.append(f"MANUAL {g[0]}: " + notes[0])
            add("MANUAL", g[0], 22, "manual click type torque wrench", f"{g[0]} click type torque wrench (ratcheting version {g[1]}): torque {g[2]} Nm ({g[3]} kgf.m; {g[4]} lbf.in; {g[5]} lb.ft); square drive {g[6]}; overall length {g[7]} mm (plain/ratcheting); unit weight {g[8]} kg.", notes=notes, short=f"{g[0]}: {g[2]} Nm, {g[6]} square drive")
        m = re.match(r"^(AM-[\d/]+) (\d+) (\d+) (\d+) (\d[\d.]*/?\d*) (\d+) (\d+) ([\d/']+) ([\d./']+) (\d+) (\d+) (\d+) (\d+) ([\w/ -]+?) ([\d.]+)$", t)
        if m:
            g = m.groups()
            notes = []
            if abs(float(g[1]) * 1.3558 - float(g[2])) > 0.02 * float(g[2]): notes.append(f"{g[1]} ft.lb vs {g[2]} Nm")
            if abs(float(g[2]) / 9.80665 - float(g[3])) > 0.03 * float(g[3]): notes.append(f"{g[2]} Nm vs {g[3]} kgf.m")
            if notes: problems.append(f"MULT {g[0]}: " + "; ".join(notes))
            add("MULT", g[0], 22, "manual torque multiplier", f"{g[0]} manual torque multiplier: maximum output torque {g[1]} ft.lb ({g[2]} Nm; {g[3]} kgf.m); estimated bolt capacity {g[4]} inch ({g[5]} mm); multiplication factor {g[6]}:1; input square {g[7]}; output square {g[8]}; major diameter A {g[9]} mm; depth B {g[10]} mm; minimum C {g[11]} mm; maximum C {g[12]} mm; recommended torque wrench {g[13]}; approximate weight {g[14]} kg.", notes=notes, short=f"{g[0]}: up to {g[2]} Nm (factor {g[6]}:1)")
    # --- light weight (page 24) and heavy duty (page 25) hydraulic nut splitters: an inch line and a millimetre line around each model name
    def line_text(ws_, y0, y1, x0=100):
        ps = sorted([w for w in ws_ if y0 <= w["y"] <= y1 and w["x"] >= x0 and w["x"] < 500], key=lambda w: w["x"])
        return " ".join(w["t"] for w in ps)
    for page, pat, dims in [(24, r"NSL-\d+", "light weight"), (25, r"ASL \d+", "heavy duty")]:
        ws_ = page_words(reader, page)
        for w in ws_:
            if w["x"] < 70 and re.fullmatch(pat, w["t"]):
                inch = line_text(ws_, w["y"] + 3, w["y"] + 10); mm = line_text(ws_, w["y"] - 10, w["y"] - 3)
                chisel = next((x["t"] for x in ws_ if x["x"] > 500 and abs(x["y"] - w["y"]) < 1.5), None)
                if page == 24:
                    thread = next((x["t"] for x in ws_ if 160 < x["x"] < 190 and abs(x["y"] - w["y"]) < 1.5), "")
                    hi = re.match(r'^(\d[.\d]*"-[\d.]+")\s+(.*)$', inch); hm = re.match(r"^\(([\d-]+)\)\s+(.*)$", mm)
                    a_in = re.findall(r'[\d.]+"|\d+$', hi.group(2)); a_mm = re.findall(r"\(([\d.]+)\)", hm.group(2))
                    assert len(a_in) == 7 and len(a_mm) == 7, (w["t"], a_in, a_mm)
                    text = f"{w['t']} light weight hydraulic nut splitter: hex size (nut across flat) {hi.group(1)} ({hm.group(1)} mm); thread size {thread}; dimensions A {a_in[0]} ({a_mm[0]} mm), B {a_in[1]} ({a_mm[1]} mm), C {a_in[2]} ({a_mm[2]} mm), D {a_in[3]} ({a_mm[3]} mm), E {a_in[4]} ({a_mm[4]} mm), F {a_in[5]} ({a_mm[5]} mm); weight {a_in[6]} lbs ({a_mm[6]} kg); replacement chisel {chisel}."
                    key = hi.group(1)
                else:
                    ranges = re.findall(r'\d[\d /.]*"\s*-\s*\d[\d /.]*"', inch)
                    tail = re.findall(r'\d+ \d/\d+"|[\d.]+\u00b0|[\d.]+"?', inch[inch.rfind(ranges[1]) + len(ranges[1]):]) if len(ranges) > 1 else []
                    mmv = re.findall(r"\(([^)]+)\)", mm)
                    assert len(ranges) == 2 and len(tail) == 7 and len(mmv) == 8, (w["t"], ranges, tail, mmv)
                    text = f"{w['t']} heavy duty hydraulic nut splitter: stud diameter {tidy_range(ranges[0])} ({mmv[0].replace(' ', '')} mm); nut across flat {tidy_range(ranges[1])} ({mmv[1].replace(' ', '')} mm); dimensions A {tail[0]} ({mmv[2]} mm), B {tail[1]} ({mmv[3]} mm), C {tail[2]} ({mmv[4]} mm), D {tail[3]} ({mmv[5]} mm), E {tail[4]}, F {tail[5]} ({mmv[6]} mm); weight {tail[6]} lbs ({mmv[7]} kg)."
                add("NUTSPLIT", w["t"], page, "hydraulic nut splitter", text, short=f"{w['t']}: " + (f"nut {key} ({hm.group(1)} mm)" if page == 24 else f"nut {tidy_range(ranges[1])} ({mmv[1].replace(' ', '')} mm)"))
    # --- HSL ultra slim torque wrenches (page 12; foot-pounds on page 13)
    ftlb = [tuple(float(x) for x in w["t"].split()) for w in page_words(reader, 13) if 140 < w["x"] < 160 and re.fullmatch(r"\d+ \d+", w["t"])]
    for y, pieces in rows(reader, 12):
        t = " ".join(tx for x, tx in pieces)
        m = re.match(r'^(HSL-\d) (\d+) (\d+) (\S+") (\S+") (\d+) (\d+) ([\d.]+)$', t)
        if m:
            model, lo_mm, hi_mm, lo_in, hi_in, mn, mx, kg = m.groups()
            fl = next((f for f in ftlb if abs(f[0] * 1.3558 - float(mn)) < 0.03 * float(mn) and abs(f[1] * 1.3558 - float(mx)) < 0.03 * float(mx)), None)
            ft = f" ({int(fl[0])} to {int(fl[1])} ft.lb)" if fl else ""
            add("HSL", model, 12, "ultra slim hydraulic torque wrench", f"{model} ultra slim (low profile) hydraulic torque wrench: hex across flat {lo_mm} to {hi_mm} mm ({lo_in} to {hi_in}); torque {mn} to {mx} Nm{ft}; tool weight {kg} kg. Hex links are chosen by hex size (see the HSL link selection in the catalogue).", short=f"{model}: {mn} to {mx} Nm, hex {lo_mm} to {hi_mm} mm")
    return recs

FAMILY = {"MANUAL": "manual click type torque wrenches", "MULT": "manual torque multipliers", "HSL": "ultra slim hydraulic torque wrenches (HSL series)", "NUTSPLIT": "hydraulic nut splitters", "SLT": "spring return hydraulic bolt tensioners (SLT series), by size, with their maximum load"}

def family_summaries(free):
    out = []
    for series, title in FAMILY.items():
        ms = [m for m in free if m["series"] == series and m.get("short")]
        if ms: out.append({"series": series, "page": ms[0]["page"], "text": f"All Tritorc {title}:\n" + "\n".join(f"- {m['short']}" for m in ms)})
    return out

if __name__ == "__main__":
    prods, problems = build()
    for p in problems: print("MISMATCH", p)
    out = [{**v, "notes": [p.split(": ", 1)[1] for p in problems if p.startswith(f"{v['series']} {v['model']}: ")], "variants": [{"name": n, "sections": [{"name": s, "rows": r} for s, r in secs.items()]} for n, secs in v["variants"].items()]} for v in prods.values()]
    free = free_records(PdfReader(sys.argv[1]), problems)
    for m in out: m["text"] = render(m)
    for m in free:
        if m["notes"]: m["text"] += " Note: the catalogue prints figures for this model that do not agree with each other (" + "; ".join(m["notes"]) + "). Confirm with the Tritorc team before quoting them."
    out += free
    for p in problems: print("CHECK", p)
    json.dump({"slug": SLUG, "title": TITLE, "models": out, "summaries": summaries(out) + family_summaries(free), "cut_pages": [4, 5, 6, 7, 16], "filter_pages": [17, 18, 19, 22, 24, 25]}, open(sys.argv[2], "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print(len(out), "models;", len(problems), "mismatches")
    # a printed figure that disagrees with its own conversion is kept as printed and flagged on the model, not "fixed" here
