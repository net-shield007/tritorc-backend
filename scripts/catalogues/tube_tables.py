"""Rebuilds the tube tool catalogue's lookup tables row by row from the PDF text positions.

Usage: python scripts/catalogues/tube_tables.py "<Tube Tool Catalogue Final.pdf>" scripts/data/catalogue-tube-tools.json
A cell is read by the column its x position falls in; a "-" cell means the catalogue lists no model for it. Every row is checked
(tube ID in mm against inches, and the tool's entry size <= tube ID <= maximum expansion) and a row that fails is reported, not guessed.
"""
import json, re, sys
from words import PdfReader, rows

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

if __name__ == "__main__":
    reader = PdfReader(sys.argv[1]); problems = []; models = []; carry = None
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
    for p in problems: print("CHECK", p)
    json.dump({"slug": SLUG, "title": TITLE, "models": models, "summaries": [], "cut_pages": [], "filter_pages": [6, 7, 8, 9, 10, 11, 12, 13]}, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(len(models), "rows;", len(problems), "checks failed")
