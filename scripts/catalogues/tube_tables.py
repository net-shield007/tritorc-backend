"""Rebuilds the tube tool catalogue's lookup tables row by row from the PDF text positions.

Usage: python scripts/catalogues/tube_tables.py "<Tube Tool Catalogue Final.pdf>" scripts/data/catalogue-tube-tools.json
A cell is read by the column its x position falls in; a "-" cell means the catalogue lists no model for it. Every row is checked
(tube ID in mm against inches, and the tool's entry size <= tube ID <= maximum expansion) and a row that fails is reported, not guessed.
"""
import json, re, sys
from words import PdfReader, rows, page_words

SLUG = "tube-tool-catalogue-final"
TITLE = "Tritorc Tube Tool catalogue"
# x ranges of the cells on the T-800 / T-1200 pages (all six pages share this layout to within a few points)
FIG = [("od", 0, 44), ("bwg", 44, 61), ("id_in", 61, 89), ("id_mm", 89, 114), ("min_in", 114, 139), ("min_mm", 139, 164), ("max_in", 164, 189), ("max_mm", 189, 216)]
MODELS = [("exp_a", 216, 250), ("roll_a", 250, 286), ("exp_b", 286, 321), ("roll_b", 321, 356), ("mandrel", 356, 393)]
MODELS2 = [("exp_a", 393, 428), ("roll_a", 428, 463), ("exp_b", 463, 498), ("roll_b", 498, 533), ("mandrel", 533, 600)]
PAGES = {6: "3 rollers", 7: "3 rollers", 8: "3 rollers", 9: "3 rollers", 10: "5 rollers (thin wall tubes)", 11: "5 rollers (thin wall tubes)"}

NUM = re.compile(r"^\d+(\.\d+)?$")
STARTS = [("800", "exp_a", 221), ("800", "roll_a", 255), ("800", "exp_b", 290), ("800", "roll_b", 326), ("800", "mandrel", 360),
          ("1200", "exp_a", 398), ("1200", "roll_a", 433), ("1200", "exp_b", 469), ("1200", "roll_b", 504), ("1200", "mandrel", 538)]

def cell(pieces, lo, hi):
    """Figures only: a model name can start a few points left of its column and must not be read as a figure."""
    return " ".join(t for x, t in pieces if lo <= x < hi and (NUM.match(t.strip()) or lo < 100 or t.strip().startswith("-") and lo < 61 or re.match(r"^[\d/\u201d\"]+$", t.strip()))).strip()

def model_cells(pieces, shift):
    """Each non-figure piece right of the figures belongs to the model column whose start is nearest."""
    out = {("800", k): "" for _, k, _ in STARTS}; out.update({("1200", k): "" for _, k, _ in STARTS})
    for x, t in pieces:
        t = t.strip()
        if x < 205 or NUM.match(t) or not t: continue
        series, key, _ = min(STARTS, key=lambda c: abs(c[2] + shift - x))
        out[(series, key)] = (out[(series, key)] + " " + t).strip()
    return out

def mm_ok(inch, mm): return abs(float(inch) * 25.4 - float(mm)) <= 0.25

BWG_IN = {2: .284, 3: .259, 4: .238, 5: .220, 6: .203, 7: .180, 8: .165, 9: .148, 10: .134, 11: .120, 12: .109, 13: .095, 14: .083, 15: .072, 16: .065, 17: .058, 18: .049, 19: .042, 20: .035, 21: .032, 22: .028, 23: .025, 24: .022}

def od_value(od):
    """'1-1/8"' -> 1.125"""
    total = 0.0
    for part in re.split(r"[-\s]+", od.replace('"', "")):
        if "/" in part: a, b = part.split("/"); total += float(a) / float(b)
        elif part: total += float(part)
    return total

def split_left(text):
    """'1/2" -14', '-17-18', '1"-12', '-19 -20' -> (tube OD or None, [gauges])"""
    t = text.replace("\u201d", '"').replace("\u2033", '"')
    m = re.match(r'^\s*(\d+(?:\.\d+)?(?:/\d+)?(?:\.\d+/\d+)?")\s*(.*)$', t)
    od = None
    if m: od, t = m.group(1), m.group(2)
    nums = re.findall(r"\d+", t)
    if od: od = re.sub(r"^(\d+)\.(\d+/\d+)", r"\1-\2", od)
    if od and re.fullmatch(r'\d\.\d\d"', od): od = re.sub(r'^(\d)\.(\d)(\d)"$', r'\1-\2/\3"', od)  # the slash of "1.1/2"" is lost in the PDF text
    return od, nums

def fits(od, gauges, id_in):
    thick = [BWG_IN.get(int(g)) for g in gauges]
    return all(t is not None for t in thick) and any(abs(od_value(od) - 2 * t - float(id_in)) <= 0.02 for t in thick)

def tube_rows(reader, page, problems, od=None):
    """Rows of one page. The tube size is printed once per group, sometimes beside a middle row, so a row without it takes the size before
    or after it, whichever fits its gauge and inside diameter; a row that fits neither is reported."""
    raw = []; started = False; shift = 0
    for y, pieces in rows(reader, page):
        mods = sorted(x for x, t in pieces if t.strip() == "Model" and x > 205)
        if mods and any(t.strip() == "inch" for x, t in pieces): started = True; shift = mods[0] - 221; continue
        if not started: continue
        figs = {k: cell(pieces, lo, hi) for k, lo, hi in FIG if k not in ("od", "bwg")}
        if not re.fullmatch(r"\d\.\d{2,3}", figs["id_in"]): continue
        label, gauges = split_left(" ".join(t for x, t in pieces if x < 61))
        if not gauges: problems.append(f"p{page} y{round(y)}: no gauge"); continue
        mc = model_cells(pieces, shift)
        raw.append({"page": page, "label": label, "gauges": gauges, "bwg": "-".join(gauges), **figs, **{s_: {k: mc[(s_, k)] for _, k, _ in STARTS[:5]} for s_ in ("800", "1200")}})
    prev = od
    for i, r in enumerate(raw):
        nxt = next((q["label"] for q in raw[i + 1:] if q["label"]), None)
        if r["label"]: chosen = r["label"]
        elif prev and fits(prev, r["gauges"], r["id_in"]): chosen = prev
        elif nxt and fits(nxt, r["gauges"], r["id_in"]): chosen = nxt
        else: chosen = prev or nxt
        r["od"] = chosen; prev = chosen
    out = []
    for r in raw:
        tag = f"p{page} {r['od']} -{r['bwg']}"; r["notes"] = []
        if not r["od"]: problems.append(f"{tag}: no tube size"); continue
        for a, b in (("id_in", "id_mm"), ("min_in", "min_mm"), ("max_in", "max_mm")):
            if not mm_ok(r[a], r[b]):
                problems.append(f"{tag}: {r[a]} in is not {r[b]} mm"); r["notes"].append(f"{r[a]} in is printed as {r[b]} mm")
        if not (float(r["min_in"]) <= float(r["id_in"]) + 1e-9 <= float(r["max_in"]) + 1e-9): problems.append(f"{tag}: tube ID {r['id_in']} outside {r['min_in']}-{r['max_in']}")
        if not fits(r["od"], r["gauges"], r["id_in"]): problems.append(f"{tag}: tube ID {r['id_in']} does not fit OD {r['od']} with gauge {r['bwg']}")
        out.append(r)
    return out

def render(r, how):
    def line(series):
        s = r[series]
        def pair(e, ro): 
            if e in ("", "-") : return None
            return f"expander {e}" + (f" with roll set {ro}" if ro not in ("", "-") else "")
        a = pair(s["exp_a"], s["roll_a"]); b = pair(s["exp_b"], s["roll_b"])
        parts = []
        if a: parts.append(f'1-1/2" (38 mm) rolls: {a}')
        if b: parts.append(f'2-1/4" (57.1 mm) rolls: {b}')
        if s["mandrel"] not in ("", "-"): parts.append(f"mandrel {s['mandrel']}")
        return f"T-{series} series: " + ("; ".join(parts) if parts else "no model listed")
    return (f'Tube expander for a {r["od"]} tube, gauge BWG {r["bwg"].replace("-", " or ")} ({how}). Tube inside diameter {r["id_in"]} in ({r["id_mm"]} mm); '
            f'the tool enters from {r["min_in"]} in ({r["min_mm"]} mm) and expands up to {r["max_in"]} in ({r["max_mm"]} mm). '
            + line("800") + ". " + line("1200") + ".")

STD_OD = ['1-3/4"', '2"', '2-1/4"', '2-1/2"', '2-3/4"', '3"', '3-1/2"', '4"', '4-1/2"', '5"']

def t8012_rows(reader, page, problems):
    """T-8012 expanders (pages 12-13). Each row carries its expander model ("T 8012-2.1/2-13-18") and roll set; the tube size is printed once beside
    the middle of a group of rows, so a row's tube size is the standard size that fits its gauge and inside diameter (reported when the
    expander name points at another size). A mandrel is printed once per group: it is attached only to the rows that share the expander model
    of the row it sits on, and a row without one simply has no mandrel in this record."""
    raw = []; mandrels = []
    for y, pieces in rows(reader, page):
        texts = [(x, t.strip()) for x, t in pieces]
        exp = next((t for x, t in texts if re.match(r"^T ?8012-", t)), None)
        nums = [t for x, t in texts if NUM.match(t) and x < 360]
        if exp and len(nums) >= 7 and "." in nums[1]:
            raw.append({"y": y, "page": page, "exp": exp.replace("T 8012", "T8012"), "gauge": nums[0], "vals": nums[1:7],
                        "roll": next((t for x, t in texts if t.startswith("TR-")), None), "mandrel": next((t for x, t in texts if t.startswith("TM-")), None)})
        else:
            for x, t in texts:
                if t.startswith("TM-"): mandrels.append((y, t))
    for y, t in mandrels:  # a mandrel on a row of its own sits beside the row nearest to it
        near = min(raw, key=lambda r: abs(r["y"] - y), default=None)
        if near and not near["mandrel"]: near["mandrel"] = t
    by_exp = {}
    for r in raw:
        if r["mandrel"]: by_exp.setdefault(r["exp"], r["mandrel"])
    out = []
    for r in raw:
        parts = r["exp"][len("T8012-"):]
        mm = re.match(r"^(\d+(?:\.\d+/\d+)?)-(\d+)(?:-(\d+))?$", parts)
        if not mm: problems.append(f"p{page}: cannot read expander name {r['exp']}"); continue
        named = re.sub(r"^(\d+)\.(\d+/\d+)$", r"\1-\2", mm.group(1)) + '"'
        lo, hi = int(mm.group(2)), int(mm.group(3) or mm.group(2))
        idi, idm, mni, mnm, mxi, mxm = r["vals"]
        od = named if fits(named, [r["gauge"]], idi) else next((o for o in STD_OD if fits(o, [r["gauge"]], idi)), None)
        tag = f"p{page} {od or named} -{r['gauge']}"; notes = []
        if od is None: problems.append(f"{tag}: tube ID {idi} fits no standard size with gauge {r['gauge']}"); od = named
        elif od != named: problems.append(f"{tag}: the expander name says {named} but the figures fit a {od} tube"); notes.append(f"expander {r['exp']} is listed on a row whose figures fit a {od} tube")
        for a_, b_ in ((idi, idm), (mni, mnm), (mxi, mxm)):
            if not mm_ok(a_, b_): problems.append(f"{tag}: {a_} in is not {b_} mm"); notes.append(f"{a_} in is printed as {b_} mm")
        if not (float(mni) <= float(idi) <= float(mxi)): problems.append(f"{tag}: tube ID {idi} outside {mni}-{mxi}")
        if not lo <= int(r["gauge"]) <= hi: problems.append(f"{tag}: gauge outside the {r['exp']} range")
        out.append({**r, "od": od, "notes": notes, "ids": (idi, idm), "min": (mni, mnm), "max": (mxi, mxm), "mandrel": by_exp.get(r["exp"])})
    return out

def t8012_text(r):
    s = (f'T-8012 tube expander for a {r["od"]} tube, gauge BWG {r["gauge"]}. Tube inside diameter {r["ids"][0]} in ({r["ids"][1]} mm); the tool enters from {r["min"][0]} in ({r["min"][1]} mm) '
         f'and expands up to {r["max"][0]} in ({r["max"][1]} mm). Expander model {r["exp"]}' + (f', roll set {r["roll"]}' if r["roll"] else "") + (f", mandrel {r['mandrel']}" if r["mandrel"] else "") + ".")
    if r["notes"]: s += " Note: in the catalogue " + "; ".join(r["notes"]) + ". Confirm with the Tritorc team before quoting these figures."
    return s

def bwg_range(text):
    t = text.replace(" ", "")
    m = re.fullmatch(r"(\d+)(?:-(\d+))?", t)
    return (int(m.group(1)), int(m.group(2) or m.group(1))) if m else None

def id_span(od, rng):
    """Smallest and largest tube inside diameter of a size across its gauge range."""
    ths = [BWG_IN.get(g) for g in range(rng[0], rng[1] + 1)]
    if not ths or any(t is None for t in ths): return None
    return od_value(od) - 2 * max(ths), od_value(od) - 2 * min(ths)

def sheet_header(reader, page):
    """Tube sheet thickness ranges by code from the page header: the first row of quoted sizes is where each range starts, the second where it ends."""
    ws = page_words(reader, page)
    codes_row = next((y for y, p in rows(reader, page) if "Codes" in " ".join(t for x, t in p)), None)
    if codes_row is None: return {}
    codes = [int(t) for y, t in [(w["y"], w["t"]) for w in ws if abs(w["y"] - codes_row) < 6 and re.fullmatch(r"\d{1,2}", w["t"].strip())]] or \
            [int(c) for c in re.findall(r"\d+", " ".join(w["t"] for w in ws if abs(w["y"] - codes_row) < 6 and "Codes" in w["t"]).split(">")[-1])]
    sizes = []
    for y, p in rows(reader, page):
        if codes_row + 6 < y < codes_row + 75 and "Min" not in " ".join(t for x, t in p):
            sizes.append((y, [t for x, t in sorted(p) for t in re.findall(r"\d[\d./]*\u201d", t)]))
    flat = [(y, q) for y, qs in sizes for q in qs]
    # keep the two rows closest above the codes row that hold exactly one size per code
    rowsq = [qs for y, qs in sizes if len(qs) == len(codes)]
    if len(rowsq) < 2 and len(flat) >= 2 * len(codes):
        rowsq = [[q for y, q in flat[:len(codes)]], [q for y, q in flat[len(codes):2 * len(codes)]]]
    if len(rowsq) < 2: return {}
    lo, hi = rowsq[-2], rowsq[-1]  # the upper row of sizes is where each range starts, the lower row where it ends
    clean = lambda q: re.sub(r"(\d)\.(\d/\d)", r"\1-\2", q).replace("\u201d", '"')
    return {c: (clean(a), clean(b)) for c, a, b in zip(codes, lo, hi)}

def clean_od(t):
    t = t.strip().replace("\u201d", "")
    return re.sub(r"(\d)\.(\d/\d)", r"\1-\2", t) + '"'

def boiler_rows(reader, page, problems, series, carry):
    header = sheet_header(reader, page)
    raw = []; labels = []
    for y, pieces in rows(reader, page):
        texts = [(x, t.strip()) for x, t in pieces]
        figs = [(x, t) for x, t in texts if 265 <= x < 395 and NUM.match(t)]
        models = [t for x, t in sorted(texts) if re.match(r"^T\d{3,4}/\d+$", t)]
        if len(figs) >= 4 and models:
            c = {}
            for k, lo, hi in (("emm", 265, 300), ("ein", 300, 328), ("xmm", 328, 358), ("xin", 358, 395)):
                v = [t for x, t in figs if lo <= x < hi]; c[k] = v[0] if v else None
            if None in c.values(): problems.append(f"p{page} y{round(y)}: incomplete figures"); continue
            left = [(x, t) for x, t in texts if x < 265]
            lab = next((t for x, t in left if x < 182 and re.fullmatch(r"\d(?:\.\d/\d)?", t)), None)
            b1 = next((t for x, t in left if 182 <= x < 213), None); o2 = next((t for x, t in left if 213 <= x < 243), None); b2 = next((t for x, t in left if 243 <= x < 270), None)
            raw.append({"y": y, "page": page, "label": lab, "b1": b1, "o2": o2, "b2": b2, **c, "models": models})
        else:
            for x, t in texts:
                if x < 182 and re.fullmatch(r"\d(?:\.\d/\d)?", t): labels.append(t)
    cands = sorted({clean_od(r["label"]) for r in raw if r["label"]} | {clean_od(t) for t in labels} | ({carry} if carry else set()), key=od_value)
    out = []; prev = carry
    for r in raw:
        notes = []; rng = bwg_range(r["b1"] or "")
        tag = f"p{page} y{round(r['y'])}"
        for a_, b_ in (("ein", "emm"), ("xin", "xmm")):
            if abs(float(r[a_]) * 25.4 - float(r[b_])) > 0.6: problems.append(f"{tag}: {r[a_]} in is not {r[b_]} mm"); notes.append(f"{r[a_]} in is printed as {r[b_]} mm")
        if not rng: problems.append(f"{tag}: cannot read gauge {r['b1']}"); continue
        # a printed figure that disagrees with its own millimetres is allowed for here: the check uses the wider of the two readings
        lo_id, hi_id = min(float(r["ein"]), float(r["emm"]) / 25.4) - 0.025, max(float(r["xin"]), float(r["xmm"]) / 25.4) + 0.025
        ok = lambda od, rg: (lambda sp: sp is not None and sp[0] >= lo_id and sp[1] <= hi_id)(id_span(od, rg))
        pool = [clean_od(r["label"])] if r["label"] else [o for o in cands if prev is None or od_value(o) >= od_value(prev) - 1e-9]
        fit = [o for o in pool if ok(o, rng)]
        if not fit: problems.append(f"{tag}: no tube size fits gauge {r['b1']} between {r['ein']} and {r['xin']} in"); od1 = prev
        else: od1 = fit[0]
        if len(fit) > 1 and not r["label"]: notes_amb = True
        prev = od1
        second = None
        if r["o2"] and r["b2"]:
            rg2 = bwg_range(r["b2"]); od2 = clean_od(r["o2"])
            if rg2 and ok(od2, rg2): second = (od2, r["b2"].replace(" ", ""))
            else: problems.append(f"{tag}: second size {r['o2']} gauge {r['b2']} does not fit")
        codes = sorted(header)
        by_code = {}
        for i, m in enumerate(r["models"]):
            suffix = int(m.split("/")[1])
            code = suffix if suffix in header or not codes or i >= len(codes) else codes[i]
            if code != suffix: problems.append(f"{tag}: {m} sits in the code {code} column"); notes.append(f"{m} is printed in the code {code} column")
            by_code[code] = m
        out.append({**r, "by_code": by_code, "od1": od1, "second": second, "gauge1": r["b1"].replace(" ", ""), "notes": notes, "header": header})
    return out, prev

def boiler_text(r, series):
    sheet = "; ".join(f'code {c}: {m}' + (f' (tube sheet thickness {r["header"][c][0]} to {r["header"][c][1]})' if c in r["header"] else "") for c, m in sorted(r["by_code"].items()))
    size = f'{r["od1"]} tube, gauge BWG {r["gauge1"]}' + (f' (also {r["second"][0]} tube, BWG {r["second"][1]})' if r["second"] else "")
    t = (f'{series} boiler tube expander for a {size}. The tool enters from {r["ein"]} in ({r["emm"]} mm) and expands to {r["xin"]} in ({r["xmm"]} mm). '
         f'Expander models by tube sheet thickness code: {sheet}.')
    if r["notes"]: t += " Note: in the catalogue " + "; ".join(r["notes"]) + ". Confirm with the Tritorc team before quoting these figures."
    return t

FIG4 = re.compile(r"(\d{2,3}\.\d)\s+(\d\.\d{3})\s+(\d{2,3}\.\d)\s+(\d\.\d{3})")
OD_RE = r"\d{1,2}(?:\.\d/\d)?|\d/\d"
BWG_RE = r"\d{1,2}(?:\s*-\s*\d{1,2})?"
STD_ODS = ['1/2"', '5/8"', '3/4"', '7/8"', '1"', '1-1/4"', '1-3/8"', '1-1/2"', '1-5/8"', '1-3/4"', '1-7/8"', '2"', '2-1/4"', '2-1/2"', '2-3/4"', '3"', '3-1/4"', '3-1/2"', '3-3/4"', '4"', '4-1/4"', '4-1/2"', '5"']

def header_from_text(reader, page):
    rs = rows(reader, page)
    codes_y = next((y for y, p in rs if "Codes" in " ".join(t for x, t in p)), None)
    if codes_y is None: return {}
    text_of = lambda p: " ".join(t for x, t in p)
    codes = [int(c) for c in re.findall(r"\d+", text_of(next(p for y, p in rs if y == codes_y)).split(">")[-1])]
    qs = [(y, re.findall(r"\d[\d./]*\u201d", text_of(p))) for y, p in rs if codes_y < y < codes_y + 80]
    qs = [(y, q) for y, q in qs if len(q) == len(codes)]
    if len(qs) < 2: return {}
    fix = lambda q: re.sub(r"(\d)\.(\d/\d)", r"\1-\2", q).replace("\u201d", '"')
    return {c: (fix(a), fix(b)) for c, a, b in zip(codes, qs[-2][1], qs[-1][1])}

def parse_left(left):
    """'15 1 10', '19 - 20 1.1/8 8', '1 15 - 16 1.1/8 10', '16 - -', '2 7 -8', '4 -5 1.3/4 11 - 13' -> candidate readings (od1, b1, od2, b2)."""
    t = re.sub(r"(\d)\.?\s*\u00bd", r"\1.1/2", left).strip()
    t = re.sub(r"\s+", " ", t)
    out = []
    pats = [rf"^(?:(?P<o1>{OD_RE}) )?(?P<b1>{BWG_RE})(?: (?P<o2>{OD_RE}) (?P<b2>{BWG_RE}))?(?: -)*$"]
    for pat in pats:
        for m in re.finditer(pat, t): out.append(m.groupdict())
    # the lazy optional groups can hide a second reading, so try the forms explicitly
    forms = [rf"^(?P<o1>{OD_RE}) (?P<b1>{BWG_RE}) (?P<o2>{OD_RE}) (?P<b2>{BWG_RE})$", rf"^(?P<b1>{BWG_RE}) (?P<o2>{OD_RE}) (?P<b2>{BWG_RE})$",
             rf"^(?P<o1>{OD_RE}) (?P<b1>{BWG_RE})(?: -)*$", rf"^(?P<b1>{BWG_RE})(?: -)*$"]
    out = []
    for f in forms:
        m = re.match(f, t)
        if m: out.append({"o1": m.groupdict().get("o1"), "b1": m.group("b1"), "o2": m.groupdict().get("o2"), "b2": m.groupdict().get("b2")})
    return out

def boiler_text_rows(reader, page, problems, series, stats):
    header = header_from_text(reader, page)
    codes = sorted(header)
    labels = []; raw = []
    for y, pieces in rows(reader, page):
        t = " ".join(tx.strip() for x, tx in sorted(pieces) if x >= 80)
        t = re.sub(r"(\d)\.?\s*\u00bd", r"\1.1/2", t)
        m = FIG4.search(t)
        if not m:
            if y < 480 and re.fullmatch(OD_RE, t.strip()): labels.append(t.strip())
            continue
        raw.append({"y": y, "left": t[:m.start()].strip(), "emm": m.group(1), "ein": m.group(2), "xmm": m.group(3), "xin": m.group(4), "right": t[m.end():].split()})
    cands = sorted({clean_od(l) for l in labels} | set(STD_ODS), key=od_value)
    out = []
    for r in raw:
        tag = f"p{page} y{round(r['y'])}"; notes = []
        for a_, b_ in (("ein", "emm"), ("xin", "xmm")):
            if abs(float(r[a_]) * 25.4 - float(r[b_])) > 0.6: problems.append(f"{tag}: {r[a_]} in is not {r[b_]} mm"); notes.append(f"{r[a_]} in is printed as {r[b_]} mm")
        lo_id, hi_id = min(float(r["ein"]), float(r["emm"]) / 25.4) - 0.03, max(float(r["xin"]), float(r["xmm"]) / 25.4) + 0.03
        fitsrng = lambda od, rg: (lambda sp: sp is not None and sp[0] >= lo_id and sp[1] <= hi_id)(id_span(od, rg))
        chosen = None; readings = parse_left(r["left"])
        for rd in readings:
            rg1 = bwg_range(rd["b1"]); rg2 = bwg_range(rd["b2"]) if rd["b2"] else None
            if not rg1: continue
            if rd["o1"]: opts1 = [clean_od(rd["o1"])] if fitsrng(clean_od(rd["o1"]), rg1) else []
            else: opts1 = [o for o in cands if fitsrng(o, rg1)]
            if rd["o2"]:
                o2 = clean_od(rd["o2"])
                if not (rg2 and fitsrng(o2, rg2)): continue
            else: o2 = None
            if opts1:
                chosen = {"rd": rd, "opts": opts1, "o2": o2}; break
        if not chosen: stats["skipped"] += 1; problems.append(f"{tag}: could not read the tube size cells '{r['left']}' against {r['ein']}-{r['xin']} in; row left out"); continue
        stats["ok"] += 1
        if len(chosen["opts"]) > 1 and not chosen["rd"]["o1"]: stats["ambiguous"] += 1
        by_code = {}; toks = r["right"]
        if codes and len(toks) > len(codes): problems.append(f"{tag}: more model cells than codes {toks}"); notes.append("model cells could not be matched to tube sheet codes")
        for i, m in enumerate(toks[:len(codes) or None]):
            if m != "-" and codes: by_code[codes[i]] = m
        if not codes: by_code = {i + 1: m for i, m in enumerate(toks) if m != "-"}
        out.append({"y": r["y"], "ein": r["ein"], "emm": r["emm"], "xin": r["xin"], "xmm": r["xmm"], "od1": chosen["opts"] if not chosen["rd"]["o1"] else [clean_od(chosen["rd"]["o1"])],
                    "gauge1": chosen["rd"]["b1"].replace(" ", ""), "second": (chosen["o2"], chosen["rd"]["b2"].replace(" ", "")) if chosen["o2"] else None, "by_code": by_code, "header": header, "notes": notes})
    return out

def frac_od(text):
    # '5/8", '1.1/4"', a half sign or a whole number all become inches such as 5/8" and 1-1/4"
    t = text.replace("\u201d", "").replace('"', "").replace("\u00bd", "1/2").strip()
    t = re.sub(r"^(\d+)\.(\d+/\d+)$", r"\1-\2", t)
    return t + '"'

def od_from_code(code):
    # the tool name carries the tube size in thousandths of an inch: 625 is 5/8", 1125 is 1-1/8"
    v = int(code) / 1000.0; whole = int(v); frac = round((v - whole) * 8)
    if frac == 8: whole, frac = whole + 1, 0
    f = {0: "", 1: "1/8", 2: "1/4", 3: "3/8", 4: "1/2", 5: "5/8", 6: "3/4", 7: "7/8"}[frac]
    return (f"{whole}-{f}" if whole and f else (f or str(whole))) + '"'

def misc_records(reader, problems):
    recs = []
    def add(series, model, page, heading, text, notes=()):
        if notes: text += " Note: in the catalogue " + "; ".join(notes) + ". Confirm with the Tritorc team before quoting these figures."
        recs.append({"series": series, "model": model, "page": page, "kind": "tube tool lookup", "heading": heading, "notes": list(notes), "variants": [], "text": text})
    # page 62: internal tube cutter, one row per tube size
    for y, pieces in rows(reader, 62):
        t = [(x, tx.strip()) for x, tx in pieces]
        tool = next((tx for x, tx in t if tx.startswith("TATP-") and not tx.endswith("-SB")), None); spare = next((tx for x, tx in t if tx.endswith("-SB")), None)
        od = next((tx for x, tx in t if x < 80 and re.match(r"^[\d./]+\u201d$", tx)), None); gauge = next((tx for x, tx in t if 95 <= x < 140 and re.match(r"^\d+ - \d+$", tx)), None)
        if tool and od and gauge and spare:
            if od_from_code(tool.split("-")[1]) != frac_od(od): problems.append(f"p62 {tool}: name says {od_from_code(tool.split('-')[1])}, row says {frac_od(od)}")
            add("TATP", tool, 62, f"TATP push type internal tube cutter for a {frac_od(od)} tube", f"{tool} push type internal tube cutter (TATP series) for a {frac_od(od)} tube, tube gauge BWG {gauge.replace(' ', '')}. Spare cutting bit {spare}.")
    # page 63: one turn cutter. The tube size is in the model name; the bit size is printed once per tube size and the spare bit (-TB) in the same group.
    ws = rows(reader, 63); bit_mm = {}; spare = {}
    for y, pieces in ws:
        t = [(x, tx.strip()) for x, tx in pieces]
        od = next((tx for x, tx in t if x < 80 and re.match(r"^[\d./]+\u201d$", tx)), None); mm = next((tx for x, tx in t if 110 <= x < 140 and re.match(r"^[\d.]+$", tx)), None)
        if od and mm: bit_mm[frac_od(od)] = mm
        for x, tx in t:
            m = re.match(r"^TOTC - (\d+) - TB$", tx)
            if m: spare[od_from_code(m.group(1))] = tx
    for y, pieces in ws:
        t = [(x, tx.strip()) for x, tx in pieces]
        tool = next((tx for x, tx in t if re.match(r"^TOTC - \d+ - \d+$", tx)), None)
        if not tool: continue
        code, g = re.match(r"^TOTC - (\d+) - (\d+)$", tool).groups(); od = od_from_code(code)
        gauge = next((tx for x, tx in t if 165 <= x < 200 and re.match(r"^\d+(?: - \d+)?$", tx)), None); idr = next((tx for x, tx in t if 240 <= x < 262), None)
        if not gauge or not idr: problems.append(f"p63 {tool}: gauge or ID range missing"); continue
        add("TOTC", f"{tool} (BWG {gauge.replace(chr(32), chr(0))})".replace(chr(0), ""), 63, f"TOTC one turn cutter for a {od} tube, BWG {gauge.replace(' ', '')}", f"{tool} one turn tube cutter for a {od} tube, tube gauge BWG {gauge.replace(' ', '')}, tube inside diameter range {re.sub(r'\\s+', ' ', idr)} mm" + (f", tool bit {bit_mm[od]} mm" if od in bit_mm else "") + (f". Spare tool bit {spare[od]}" if od in spare else "") + ".")
    # page 64: manual tube puller
    for y, pieces in rows(reader, 64):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        if len(t) < 9 or not t[-2][1].startswith("TMTP-"): continue
        odmm, odin, bwg, wmm, win, idmm, idin = [tx for x, tx in t[:7]]; puller, spear = t[-2][1], t[-1][1]
        notes = []
        try:
            if abs(float(wmm) - float(win) * 25.4) > 0.08: notes.append(f"wall {wmm} mm is printed as {win} in")
            if abs(float(odmm) - 2 * float(wmm) - float(idmm)) > 0.3: notes.append(f"inside diameter {idmm} mm does not match outside diameter {odmm} mm less two walls")
            if abs(float(idmm) - float(idin) * 25.4) > 0.3: notes.append(f"inside diameter {idmm} mm is printed as {idin} in")
        except ValueError: problems.append(f"p64 {puller}: unreadable figure")
        for n in notes: problems.append(f"p64 {puller}: {n}")
        add("TMTP", puller, 64, f"Manual tube puller for a {frac_od(odin)} tube, BWG {bwg}", f"{puller} manual tube puller for a {frac_od(odin)} ({odmm} mm) tube, tube gauge BWG {bwg}, wall thickness {wmm} mm ({win} in), tube inside diameter {idmm} mm ({idin} in). Spare spear {spear}.", notes)
    # page 61: tube removal tools, one row per tube size with three tool families
    for y, pieces in rows(reader, 61):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        twr = next((tx for x, tx in t if tx.startswith("TWR-")), None); tkt = next((tx for x, tx in t if tx.startswith("TKT-")), None); tct = next((tx for x, tx in t if tx.startswith("TCT-")), None)
        if not (twr and tkt and tct): continue
        od = od_from_code(twr.split("-")[1]); shank = next((tx for x, tx in t if 160 <= x < 180), None)
        if not (od_from_code(tkt.split("-")[1]) == od == od_from_code(tct.split("-")[1])): problems.append(f"p61 {twr}: families disagree on the tube size")
        add("TWR", f"{twr} {tkt} {tct}", 61, f"Tube removal tools for a {od} tube", f"Tube removal tools for a {od} tube: {twr}" + (f" (MT shank {shank})" if shank else "") + f"; {tkt}; {tct}.")
    # page 47: tube end facers, one row per tube size
    for y, pieces in rows(reader, 47):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        row = " ".join(tx for x, tx in t if x < 200); m = re.match(r'^(\S+")\s+([\d.]+)\s+(\d+-\d+)$', row)
        models = [tx for x, tx in t if x >= 250 and tx.startswith("TTF")]
        if not (m and len(models) == 3): continue
        od = frac_od(m.group(1))
        if abs(float(m.group(2)) - od_value(od) * 25.4) > 0.1: problems.append(f"p47 {od}: {m.group(2)} mm does not match")
        add("TTF", models[0], 47, f"Tube end facer for a {od} tube", f"Tube end facer for a {od} ({m.group(2)} mm) tube, gauge BWG {m.group(3)}: {models[0]}; {models[1]}; {models[2]} (stainless steel version).")
    return recs

def more_records(reader, problems):
    recs = []
    def add(series, model, page, heading, text, notes=()):
        if notes: text += " Note: in the catalogue " + "; ".join(notes) + ". Confirm with the Tritorc team before quoting these figures."
        recs.append({"series": series, "model": model, "page": page, "kind": "tube tool lookup", "heading": heading, "notes": list(notes), "variants": [], "text": text.replace("\u201d", '"')})
    # tube cleaners (pages 65, 66, 68, 69): one row per machine; the column order is the printed header order
    for page, kind, size_label in ((65, "electric tube cleaner", "Tube O.D."), (66, "pneumatic tube cleaner", "Tube O.D."), (69, "portable electric tube cleaner", "Tube O.D."), (68, "portable pneumatic tube cleaner", "Tube I.D.")):
        for y, pieces in rows(reader, page):
            t = [tx.strip() for x, tx in sorted(pieces)]
            n = 13 if page == 68 else 11
            if len(t) != n or not re.match(r"^(TTC|TATC|PORTA)", t[2]): continue
            if page == 68: size_mm, size_in, model, hp, kw, rpm, amin, amax, lbs, kg, h, w, d = t
            else: size_mm, size_in, model, hp, kw, rpm, lbs, kg, h, w, d = t; amin = amax = None
            notes = []
            try:
                if abs(float(kw) - eval(hp.replace("/", "/")) * 0.7457) > 0.06 * max(float(kw), 0.1) + 0.03: notes.append(f"{hp} HP and {kw} kW do not match")
                if abs(float(kg) - float(lbs) * 0.4536) > 0.04 * float(lbs) + 1: notes.append(f"{lbs} lbs and {kg} kg do not match")
            except Exception: notes.append("a power or weight figure could not be read")
            for n_ in notes: problems.append(f"p{page} {model}: {n_}")
            air = f" Air supply {amin} to {amax}." if amin else ""
            add("TUBECLEANER", model, page, f"{model} {kind}", f"{model} {kind} for {size_label.lower()} {size_mm} mm ({size_in} in). Motor power {hp} HP ({kw} kW), speed {rpm} RPM.{air} Weight {lbs} lbs ({kg} kg). Dimensions: {h} high, {w} wide, {d} deep.", notes)
    # page 46: tube sheet hole reamers. Each model row has flute and overall length; the tube size and hole diameter sit once beside a group of models that share the number before the slash
    rs = rows(reader, 46); models = []; labels = []
    # a model name and its figures can land on two rows a few points apart: join them
    joined = []
    for y, pieces in rs:
        has_fig = sum(1 for x, tx in pieces if x > 320 and re.match(r"^[\d.]+$", tx.strip())) >= 4
        has_mod = any(re.match(r"^T[RM] - \d+/\d+$", tx.strip()) for x, tx in pieces)
        if joined and abs(joined[-1][0] - y) < 4.5 and ((has_fig and not has_mod and not joined[-1][2] and joined[-1][3]) or (has_mod and not has_fig and joined[-1][2] and not joined[-1][3])):
            joined[-1] = (joined[-1][0], joined[-1][1] + pieces, joined[-1][2] or has_fig, joined[-1][3] or has_mod)
        else: joined.append((y, list(pieces), has_fig, has_mod))
    for y, pieces, _f, _m in joined:
        t = [(x, tx.strip()) for x, tx in pieces]
        mod = next((tx for x, tx in t if re.match(r"^T[RM] - \d+/\d+$", tx)), None)
        figs = [tx for x, tx in t if x > 320 and re.match(r"^[\d.]+$", tx)]
        if mod and len(figs) >= 4: models.append((y, mod, figs[:4], next((tx for x, tx in t if x > 495 and re.match(r"^\d$", tx)), None)))
        lab = [tx for x, tx in t if x < 260]
        if len(lab) >= 4 and re.match(r"^([\d/\u00bd.\u201d]+|\*\*)$", lab[0]): labels.append((y, lab[:4]))
    groups = {}
    for y, mod, figs, mt in models: groups.setdefault(re.match(r"^T[RM] - (\d+)/", mod).group(1), []).append((y, mod, figs, mt))
    for key, g in groups.items():
        lo, hi = min(y for y, *_ in g) - 8, max(y for y, *_ in g) + 8
        lab = next((l for y, l in labels if lo <= y <= hi), None)
        if not lab: problems.append(f"p46 group {key}: no tube size label"); continue
        od_in, od_mm, hole_in, hole_mm = lab
        notes = []
        metric = od_in == "**"
        if not metric and abs(float(od_mm) / 25.4 - od_value(frac_od(od_in))) > 0.01: notes.append(f"tube size {od_in} in is printed as {od_mm} mm")
        size_txt = f"{od_mm} mm" if metric else f"{frac_od(od_in)} ({od_mm} mm)"
        for y, mod, figs, mt in g:
            fi, fm, oi, om = figs
            n2 = list(notes)
            if abs(float(fi) * 25.4 - float(fm)) > 0.6 or abs(float(oi) * 25.4 - float(om)) > 0.6: n2.append(f"lengths {fi} in / {fm} mm or {oi} in / {om} mm do not match")
            for n_ in n2: problems.append(f"p46 {mod}: {n_}")
            add("TREAMER", mod, 46, f"{mod} tube sheet hole reamer for a {od_mm} mm tube" if metric else f"{mod} tube sheet hole reamer for a {frac_od(od_in)} tube", f"{mod} tube sheet hole reamer for a {size_txt} tube; TEMA hole size {hole_in} in ({hole_mm} mm). Flute length {fi} in ({fm} mm); overall length {oi} in ({om} mm)" + (f"; Morse taper {mt}" if mt else "") + ".", n2)
    return recs

def brush_records(reader, problems):
    recs = []
    def add(series, model, page, heading, text, notes=()):
        if notes: text += " Note: in the catalogue " + "; ".join(notes) + ". Confirm with the Tritorc team before quoting these figures."
        recs.append({"series": series, "model": model, "page": page, "kind": "tube tool lookup", "heading": heading, "notes": list(notes), "variants": [], "text": text.replace("\u201d", '"')})
    def inch(tx):
        t = tx.strip().replace("\u00bd", "1/2")
        m = re.match(r"^(\d+)\.(\d+)\.(\d+)$", t)          # 1.7.8 is a misprint of 1.7/8
        if m: return f"{m.group(1)}-{m.group(2)}/{m.group(3)}", True
        m = re.match(r"^(\d+)\.(\d+/\d+)$", t)
        return (f"{m.group(1)}-{m.group(2)}" if m else t), False
    def val(i):
        m = re.match(r"^(\d+)-(\d+)/(\d+)$", i)
        if m: return int(m.group(1)) + int(m.group(2)) / int(m.group(3))
        m = re.match(r"^(\d+)/(\d+)$", i)
        return int(m.group(1)) / int(m.group(2)) if m else float(i)
    names = {"TTH": "Turk head brush", "TDS": "double spiral brush", "TWBA": "heavy duty wire brush", "TEXP": "expanding brush", "TMB": "multi purpose polishing brush", "TCB": "circular wheel brush (spare for TMB)", "TRS": "cup shape heavy duty brush", "TEXS": "expanding scraper"}
    # page 82: one row per tube size; the model prefix names the tool family
    for y, pieces in rows(reader, 82):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        if len(t) < 5 or not re.match(r"^[\d.]+$", t[0][1]) or not re.match(r"^(TTH|TDS|TWBA)-", t[2][1] if len(t) > 2 else ""): continue
        mm = t[0][1]; i, typo = inch(t[1][1]); ms = [tx for x, tx in t[2:] if re.match(r"^T[A-Z]+-\d+", tx)]
        notes = []
        if abs(val(i) * 25.4 - float(mm)) > 0.8: notes.append(f"tube size {i} in is printed as {mm} mm")
        if typo: notes.append(f"the inch size is printed with a misprint and read as {i}")
        nums = {re.match(r"^T[A-Z]+-(\d+)", m_).group(1) for m_ in ms}
        if len(nums) > 1:
            ends = [re.match(r"^T[A-Z]+-(\d+)", m_).group(1) for m_ in ms]; common = max(set(ends), key=ends.count)
            odd = [m_ for m_, e in zip(ms, ends) if e != common]
            notes.append(f"{', '.join(odd)} is numbered differently from the other models in this row (they end in {common})")
        for n_ in notes: problems.append(f"p82 {i}: {n_}")
        add("TBRUSH", ms[0], 82, f"Tube cleaning brushes for a {i} tube", f"Tube cleaning brushes for tube inside diameter {i} in ({mm} mm): " + "; ".join(f"{m_} {names[m_.split('-')[0]]}" for m_ in ms) + ".", notes)
    # page 83: cutter heads, two tables side by side
    for y, pieces in rows(reader, 83):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        left = [(x, tx) for x, tx in t if x < 300]; right = [(x, tx) for x, tx in t if x >= 300]
        for part, series, wheels, spare, label in ((left, "TH", "THSRL", "THA", "TH type"), (right, "THZ", "THZSRL", "THZA", "THZ type")):
            txs = [tx for x, tx in part]
            if len(txs) < 5 or not re.match(rf"^{series}-\d+A?$", txs[0]): continue
            model, mm, inch_raw, wh, sp = txs[:5]
            i, typo = inch(inch_raw); notes = []
            if abs(val(i) * 25.4 - float(mm)) > 0.8: notes.append(f"tube size {i} in is printed as {mm} mm")
            if typo: notes.append(f"the inch size is printed with a misprint and read as {i}")
            for n_ in notes: problems.append(f"p83 {model}: {n_}")
            add("TCUTTERHEAD", model, 83, f"{model} cutter head for a {i} tube", f"{model} {label} cutter head for tube inside diameter {i} in ({mm} mm). Cutter wheels set {wh}; spare spindle/arms {sp}.", notes)
    return recs

def tool_records(reader, problems):
    recs = []
    def add(series, model, page, heading, text, notes=()):
        if notes: text += " Note: in the catalogue " + "; ".join(notes) + ". Confirm with the Tritorc team before quoting these figures."
        recs.append({"series": series, "model": model, "page": page, "kind": "tube tool lookup", "heading": heading, "notes": list(notes), "variants": [], "text": text.replace("\u201d", '"')})
    # page 45: TST grooving tools, one row per tube size
    for y, pieces in rows(reader, 45):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        if len(t) == 5 and t[2][1].startswith("TST-") and t[3][1].startswith("TST-") and t[4][1].startswith("TST-"):
            od = frac_od(t[0][1]); mm = t[1][1]; tool, sp1, sp2 = t[2][1], t[3][1], t[4][1]; notes = []
            if abs(float(mm) - od_value(od) * 25.4) > 0.1: notes.append(f"{od} is printed as {mm} mm")
            if od_from_code(tool.split("-")[1]) != od: notes.append(f"tool {tool} is named for a {od_from_code(tool.split('-')[1])} tube but sits in the {od} row")
            for n_ in notes: problems.append(f"p45 {tool}: {n_}")
            add("TST", tool, 45, f"TST grooving tool for a {od} tube", f"TST grooving tool for a {od} ({mm} mm) tube: {tool}. For a groove spacing of 1/8\" x 3/8\" x 1/8\" use {sp1}; for 1/8\" x 1/4\" x 1/8\" use {sp2}.", notes)
    # page 45: TW series, tube size range to tool, pilot nose, cutter, tool bit holder and spare bit
    for y, pieces in rows(reader, 45):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        if len(t) == 7 and re.match(r"^\dTW - \dMT$", t[2][1]):
            rng, mm, tool, pn, cf, tbh, tb = [tx for x, tx in t]
            add("TW", tool, 45, f"TW series tool {tool}", f"TW series tool {tool} for tube outside diameter {rng} ({mm} mm). Pilot nose {pn}; circular form cutter {cf}; tool bit holder {tbh}; spare tool bit {tb}.")
    # page 48: TSB tube sheet hole brushes, one row per tube size
    for y, pieces in rows(reader, 48):
        t = sorted((x, tx.strip()) for x, tx in pieces if x > 330)
        if len(t) == 3 and t[2][1].startswith("TSB -"):
            od = frac_od(t[0][1]); notes = []
            if abs(float(t[1][1]) - od_value(od) * 25.4) > 0.1: notes.append(f"{od} is printed as {t[1][1]} mm")
            for n_ in notes: problems.append(f"p48 {t[2][1]}: {n_}")
            add("TSB", t[2][1], 48, f"TSB tube sheet hole brush for a {od} tube", f"{t[2][1]} tube sheet hole brush for a {od} ({t[1][1]} mm) tube.", notes)
    # page 70: flexible shafts. The tube ID range, core, casing and thread are printed once per group, on the row of one of its models
    ws = rows(reader, 70); groups = {}; specrows = []; where = []
    for y, pieces in ws:
        t = sorted((x, tx.strip()) for x, tx in pieces)
        m = next(((x, tx) for x, tx in t if re.match(r"^TFS-\d+-\d+$", tx)), None)
        if not m:
            if len(t) >= 7 and re.match(r"^[\d.]+-[\d.]+$", t[0][1]): specrows.append((y, [tx.replace("\u00bd", "1/2") for x, tx in t if x < 140] + [tx.replace("\u00bd", "1/2") for x, tx in t if x >= 300]))
            continue
        core = m[1].split("-")[1]; g = groups.setdefault(core, {"models": [], "spec": None})
        feet = next((tx for x, tx in t if 215 <= x < 245), None); mt = next((tx for x, tx in t if 255 <= x < 290), None)
        g["models"].append((m[1], feet, mt)); where.append((y, core))
        if len(t) >= 9: g["spec"] = [tx.replace("\u00bd", "1/2") for x, tx in t if x < 140] + [tx.replace("\u00bd", "1/2") for x, tx in t if x >= 300]
    for y, sp in specrows:
        core = min(where, key=lambda w: abs(w[0] - y))[1]
        if not groups[core]["spec"]: groups[core]["spec"] = sp
    for core, g in groups.items():
        if not g["spec"] or len(g["spec"]) < 7: problems.append(f"p70 TFS-{core}: group figures missing"); continue
        idmm, idin, cmm, cin, smm, sin_, thread = g["spec"][:7]
        gnotes = []
        for lab, mmv, inv in (("shaft core", cmm, cin), ("casing", smm, sin_)):
            if abs(od_value(inv.replace("-", " ")) * 25.4 - float(mmv)) > 0.6: gnotes.append(f"the {lab} outside diameter is {mmv} mm but {inv} in is printed")
        for model, feet, mt in g["models"]:
            notes = list(gnotes)
            if abs(float(feet) * 0.3048 - float(mt)) > 0.35: notes.append(f"{feet} feet and {mt} m do not match")
            if abs(float(model.split("-")[2]) / 10 - float(mt)) > 0.35: notes.append(f"the model number suggests {int(model.split('-')[2]) / 10:g} m but {mt} m is printed")
            for n_ in notes: problems.append(f"p70 {model}: {n_}")
            add("TFS", model, 70, f"{model} flexible shaft", f"{model} flexible shaft, length {feet} feet ({mt} m). The {core} group is for tube inside diameter {idmm} mm ({idin} in); shaft core outside diameter {cmm} mm ({cin} in), casing outside diameter {smm} mm ({sin_} in), tool end thread {thread}.", notes)
    return recs

def seal_pump_records(reader, problems):
    recs = []
    def add(series, model, page, heading, text, notes=()):
        if notes: text += " Note: in the catalogue " + "; ".join(notes) + ". Confirm with the Tritorc team before quoting these figures."
        recs.append({"series": series, "model": model, "page": page, "kind": "tube tool lookup", "heading": heading, "notes": list(notes), "variants": [], "text": text.replace("\u201d", '"')})
    # page 59: power packs and hydraulic tube pulling guns
    for y, pieces in rows(reader, 59):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        if t and t[0][1] in ("TSTPP - 300",) and len(t) == 7:
            model, volts, hp, oil, wt, dim, hose = [tx for x, tx in t]
            add("TSTPP", model, 59, "TSTPP-300 hydraulic power pack", f"{model} hydraulic power pack ({volts} volts / phase), {hp} hp, oil tank {oil} litres, net weight {wt} kg, dimensions {dim} mm, hydraulic hoses {hose}. Maximum working pressure 700 bar. Supplied with 5 m long hydraulic hoses.")
        elif t and t[0][1].startswith("TSPPP - 300") or (len(t) == 6 and t[0][1] == "-"):
            pass
        if t and t[0][1].startswith("TSHPG - ") and len(t) == 7:
            model, tons, od, stub, kg, lbs, speed = [tx for x, tx in t]; notes = []
            if abs(float(kg) * 2.2046 - float(lbs)) > 0.05 * float(lbs) + 1: notes.append(f"{kg} kg and {lbs} lbs do not match")
            for n_ in notes: problems.append(f"p59 {model}: {n_}")
            add("TSHPG", model, 59, f"{model} hydraulic tube pulling gun", f"{model} hydraulic tube pulling gun: pulling capacity {tons} tons, maximum tube outside diameter through the gun {od} inch, stub pulling capacity {stub} inch, weight {kg} kg ({lbs} lbs), free pulling speed {speed} metres per minute.", notes)
    ws = rows(reader, 59)
    pn = next(((y, t) for y, p in ws for x, t in p if t.strip().startswith("TSPPP")), None)
    if pn:
        y0 = pn[0]; row = next(((y, sorted((x, tx.strip()) for x, tx in p)) for y, p in ws if 340 < y < 348 and len(p) >= 6), None)
        if row:
            t = [tx for x, tx in row[1]]
            add("TSPPP", "TSPPP - 300", 59, "TSPPP-300 pneumatic power pack", f"TSPPP - 300 pneumatic hydraulic power pack: oil tank {t[2]} litres, net weight {t[3]} kg, dimensions {t[4]} mm, hydraulic hoses {t[5]}. Maximum working pressure 700 bar. Supplied with 5 m long hydraulic hoses.")
    # page 51: tube seals. The tube size sits beside a middle row of its group, so it is resolved from the figures: tube size less twice the wall of the lowest gauge in the row must equal the smallest inside diameter printed
    sizes = ["3/8", "1/2", "5/8", "3/4", "7/8", "1", "1-1/8", "1-1/4"]; items = []; acc = {}
    for y, pieces in rows(reader, 51):
        t = sorted((x, tx.strip()) for x, tx in pieces)
        for x, tx in t:
            m = re.match(r"^TTM-15-\d+-(.+?)(?:-\d)?$", tx)
            if m and x > 360:
                key = m.group(1).replace(".", "-"); acc.setdefault(key, []).append(tx)
                mate = next((q for xx, q in t if xx > 430 and q.startswith("TTK-15-")), None)
                if mate and mate not in acc[key]: acc[key].append(mate)
            m = re.match(r"^TTK-16-(.+)$", tx)
            if m and x > 480: acc.setdefault(m.group(1).replace(".", "-"), []).append(tx)
        seal = next((tx for x, tx in t if 240 <= x < 270 and re.match(r"^TTK-\d+N$", tx)), None)
        if not seal: continue
        bwg = next((tx for x, tx in t if 80 <= x < 125 and re.match(r"^\d+\s*-\s*\d+$|^\d+$", tx)), None)
        idmm = next((tx for x, tx in t if 125 <= x < 190), None); idin = next((tx for x, tx in t if 186 <= x < 245 and re.search(r"\d", tx)), None)
        sd = [tx for x, tx in t if 295 <= x < 335]; sdi = [tx for x, tx in t if 336 <= x < 372]
        if not (bwg and idmm and idin and sd and sdi): problems.append(f"p51 {seal}: a figure is missing"); continue
        items.append((y, bwg.replace(" ", ""), idmm, idin, seal, sd[0], sdi[0]))
    for y, bwg, idmm, idin, seal, sd, sdi in items:
        lo = re.findall(r"\d+", bwg)[0]; idlo = float(re.findall(r"\d*\.\d+", idin.replace(" ", ""))[0]) if re.findall(r"\d*\.\d+", idin) else None
        cands = sorted(((abs(od_value(sz) - 2 * BWG_IN[int(lo)] - idlo), sz) for sz in sizes if int(lo) in BWG_IN), key=lambda c: c[0]) if idlo is not None else []
        if not cands or cands[0][0] > 0.02: problems.append(f"p51 {seal} BWG {bwg}: no tube size fits ({idin} in)"); continue
        od = cands[0][1]; notes = []
        if len(cands) > 1 and cands[1][0] <= 0.02: problems.append(f"p51 {seal} BWG {bwg}: tube size is ambiguous ({od} or {cands[1][1]})"); continue
        extra = acc.get(od, []); ex = (" Accessories printed for this tube size: " + ", ".join(dict.fromkeys(extra)) + ".") if extra else ""
        add("TTK", f"{seal} {od}\" BWG {bwg}", 51, f"Tube seal {seal} for a {od}\" ({od.replace('-', ' ')} inch) tube, BWG {bwg}", f"Tube seal part number {seal} for a {od}\" ({od.replace('-', ' ')} inch) tube, tube gauge BWG {bwg}, tube inside diameter range {idmm} mm ({idin} in). Seal diameter {sd} mm ({sdi} in).{ex}", notes)
    return recs

def guide_records(reader, problems):
    recs = []
    def add(series, model, page, heading, text, notes=()):
        if notes: text += " Note: in the catalogue " + "; ".join(notes) + ". Confirm with the Tritorc team before quoting these figures."
        recs.append({"series": series, "model": model, "page": page, "kind": "tube tool lookup", "heading": heading, "notes": list(notes), "variants": [], "text": text.replace("\u201d", '"')})
    ws = rows(reader, 48)
    def lab(tx): return frac_od(tx.strip()) if re.match(r"^[\d./\u00bd-]+[\"\u201d]$", tx.strip()) else None
    def sections(y_hi, y_lo, gx, mx, lx, lmx):
        """Gauge+model rows of one table in reading order, plus the tube size labels. A group starts where the gauge range does not rise."""
        rows_, labels = [], []
        for y, p in ws:
            if not (y_lo < y < y_hi): continue
            for x, tx in p:
                tx = tx.strip()
                if abs(x - lx) < 12 and lab(tx): labels.append((y, lab(tx), next((t2.strip() for x2, t2 in p if abs(x2 - lmx) < 12), None)))
            g = next((tx.strip() for x, tx in p if abs(x - gx) < 12 and re.match(r"^\d+-\d+$", tx.strip())), None); m = next((tx.strip() for x, tx in p if abs(x - mx) < 14 and tx.strip().startswith("TTG")), None)
            if g and m: rows_.append((y, g, m))
        return rows_, labels
    for (y_hi, y_lo, gx, mx, lx, lmx, name) in ((640, 380, 153, 220, 60, 107, "left"), (556, 380, 416, 487, 313, 363, "right")):
        rows_, labels = sections(y_hi, y_lo, gx, mx, lx, lmx)
        if name == "left": labels = [l for l in labels if l[0] > 400 or True]
        groups = []; last = 99
        for y, g, m in rows_:
            lo = int(g.split("-")[0])
            if not groups or lo <= last: groups.append([])
            groups[-1].append((y, g, m)); last = int(g.split("-")[0])
        labels = [l for l in sorted(labels, key=lambda l: -l[0]) if not (name == "left" and l[1] == "1/2\"" and False)]
        if len(groups) != len(labels): problems.append(f"p48 guides ({name}): {len(groups)} groups but {len(labels)} tube size labels, left out"); continue
        for grp, (ly, od, mm) in zip(groups, labels):
            notes = []
            if mm and abs(float(mm) - od_value(od) * 25.4) > 0.1: notes.append(f"{od} is printed as {mm} mm")
            ys = [y for y, g, m in grp]
            if not (min(ys) - 14 <= ly <= max(ys) + 14): problems.append(f"p48 guides ({name}) {od}: label is not beside its group")
            for y, g, m in grp:
                add("TTG", f"{m} ({od})", 48, f"{m} tube guide for a {od} tube", f"{m} tube guide for a {od} tube ({mm} mm), tube gauge BWG {g}.", notes)
    # flaring tools: two rows per tube size, in order
    tft = []; lab2 = []
    for y, p in ws:
        if not (0 < y < 262): continue
        m = next((tx.strip() for x, tx in p if 215 < x < 240 and re.match(r"^TFT - \d+$", tx.strip())), None); g = next((tx.strip() for x, tx in p if 150 < x < 170 and re.match(r"^\d+-\d+$", tx.strip())), None)
        if m and g: tft.append((m, g))
        for x, tx in p:
            if x < 70 and lab(tx): lab2.append((y, lab(tx), next((t2.strip() for x2, t2 in p if 100 < x2 < 125), None)))
    lab2.sort(key=lambda l: -l[0])
    if len(tft) == 2 * len(lab2) - 1:
        for i, (y, od, mm) in enumerate(lab2):
            for m, g in tft[2 * i:2 * i + 2]: add("TFT", m, 48, f"{m} flaring tool for a {od} tube", f"{m} flaring tool for a {od} ({mm} mm) tube, tube gauge BWG {g}.")
    else: problems.append(f"p48 flaring tools: {len(tft)} rows for {len(lab2)} sizes, left out")
    return recs

def mandrel_records(reader, problems):
    """Pages 57 and 58, left table: tube gauge to mandrel. A row reads 'BWG  mm low - high  inch low - high  mandrel number'. The tube size printed beside
    the table is not tied to a row, so it is given only where the figures settle it: tube size less twice the wall of the thickest gauge must equal the
    mandrel's smaller diameter."""
    recs = []
    sizes = ["1/4", "3/8", "1/2", "5/8", "3/4", "7/8", "1", "1-1/8", "1-1/4", "1-3/8", "1-1/2", "1-3/4", "2", "2-1/4", "2-1/2", "3"]
    pat = re.compile(r"^(?:\S+\u201d(?:Gas)?\s+)?(\d+)(?:\s*[-.]\s*(\d+))?\s+([\d.]+)\s*-?\s*([\d.]+)\s+(\d\.\d+)\s*-\s*(\d\.\d+)\s+(\d+(?:[A-Z]|/\d+)?)(?:\s|$)")
    for page in (57, 58):
        for y, pieces in rows(reader, page):
            first = next((tx.strip() for x, tx in sorted(pieces) if 85 <= x < 100), "")
            m = pat.match(first)
            if not m: continue
            g1, g2, mm1, mm2, in1, in2, code = m.groups(); bwg = g1 if not g2 else f"{g1}-{g2}"
            notes = []
            if abs(float(mm1) / 25.4 - float(in1)) > 0.012 or abs(float(mm2) / 25.4 - float(in2)) > 0.012: notes.append(f"the inch figures {in1} - {in2} do not match {mm1} - {mm2} mm")
            if not (0.5 < float(mm2) - float(mm1) < 1.5): notes.append("the diameter range is not about 1 mm wide")
            cands = []
            if int(g1) in BWG_IN:
                for sz in sizes:
                    e = abs(od_value(sz) - 2 * BWG_IN[int(g1)] - float(mm1) / 25.4)
                    if e <= 0.02: cands.append(sz)
            tube = f"for a {cands[0]}\" ({cands[0].replace('-', ' ')} inch) tube, " if len(cands) == 1 else ""
            for n_ in notes: problems.append(f"p{page} mandrel {code}: {n_}")
            if len(cands) != 1: problems.append(f"p{page} mandrel {code} BWG {bwg}: tube size {'ambiguous (' + ', '.join(cands) + ')' if cands else 'not settled'}, left out of the text")
            text = f"Mandrel {code} (TPM series) {tube}tube gauge BWG {bwg}, mandrel diameter {mm1} - {mm2} mm ({in1} - {in2} in)."
            if notes: text += " Note: in the catalogue " + "; ".join(notes) + ". Confirm with the Tritorc team before quoting these figures."
            recs.append({"series": "TPM", "model": f"TPM {code} BWG {bwg}", "page": page, "kind": "tube tool lookup", "heading": f"TPM mandrel {code}" + (f" for a {cands[0]}\" tube" if len(cands) == 1 else ""), "notes": notes, "variants": [], "text": text})
    return recs

if __name__ == "__main__":
    reader = PdfReader(sys.argv[1]); problems = []; models = []; carry = None; carry_boiler = None
    for page, how in PAGES.items():
        rs = tube_rows(reader, page, problems, od=carry if page not in (6, 10) else None)  # pages 6 and 10 start a new table
        if rs: carry = rs[-1]["od"]
        for r in rs:
            text = render(r, "T-800 and T-1200 series, " + how)
            if r["notes"]: text += " Note: in the catalogue " + "; ".join(r["notes"]) + ". Confirm with the Tritorc team before quoting these figures."
            models.append({"series": "T-800/1200", "model": f'tube {r["od"]} BWG {r["bwg"]} ({how}) p{page}', "page": r["page"], "kind": "tube expander lookup", "heading": f'Expander for a {r["od"]} tube, BWG {r["bwg"].replace("-", " or ")} (T-800 and T-1200, {how})', "notes": r["notes"], "variants": [], "text": text})
    for page in (12, 13):
        for r in t8012_rows(reader, page, problems):
            models.append({"series": "T-8012", "model": f'T-8012 tube {r["od"]} BWG {r["gauge"]} p{page}', "page": page, "kind": "tube expander lookup", "heading": f'T-8012 expander for a {r["od"]} tube, BWG {r["gauge"]}', "notes": r["notes"], "variants": [], "text": t8012_text(r)})
    for page, series in ((28, "T-1000"), (30, "T-1000"), (32, "T-3000"), (34, "T-3000")):
        rs, carry_od = boiler_rows(reader, page, problems, series, carry_boiler if page not in (28, 32) else None)
        carry_boiler = carry_od
        for r in rs:
            models.append({"series": series, "model": f'{series} boiler tube {r["od1"]} BWG {r["gauge1"]} p{page} y{round(r["y"])}', "page": page, "kind": "boiler tube expander lookup", "heading": f'{series} boiler expander for a {r["od1"]} tube, BWG {r["gauge1"]}', "notes": r["notes"], "variants": [], "text": boiler_text(r, series)})
    for page, series in ((14, "T-114"), (16, "TA"), (18, "TA"), (20, "TA"), (22, "TAF3"), (24, "TAF3"), (26, "TAF3")):
        st = {"ok": 0, "skipped": 0, "ambiguous": 0}
        for r in boiler_text_rows(reader, page, problems, series, st):
            ods = r["od1"]; od_txt = ods[0] if len(ods) == 1 else " or ".join(ods)
            r2 = {**r, "od1": od_txt}
            models.append({"series": series, "model": f'{series} boiler tube {od_txt} BWG {r["gauge1"]} p{page} y{round(r["y"])}', "page": page, "kind": "boiler tube expander lookup", "heading": f'{series} boiler expander for a {od_txt} tube, BWG {r["gauge1"]}', "notes": r["notes"], "variants": [], "text": boiler_text(r2, series)})
        print("page", page, st)
    models += misc_records(reader, problems)
    models += more_records(reader, problems)
    models += brush_records(reader, problems)
    models += tool_records(reader, problems)
    models += seal_pump_records(reader, problems)
    models += guide_records(reader, problems)
    models += mandrel_records(reader, problems)
    for p in problems: print("CHECK", p)
    json.dump({"slug": SLUG, "title": TITLE, "models": models, "summaries": [], "cut_pages": [], "filter_pages": [6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 46, 47, 61, 62, 63, 64, 65, 66, 68, 69, 45, 48, 51, 57, 58, 59, 70, 82, 83]}, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(len(models), "rows;", len(problems), "checks failed")
