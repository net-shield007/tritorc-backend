"""Turns the catalogue PDFs into Markdown, one .md per PDF, with a page marker per page.

    python scripts/catalogues/pdf_to_md.py "<folder with PDFs>" "<output folder>"

Uses `pdftotext -layout` (poppler) for the text. A PDF that is only pictures (no text layer) is reported and
skipped: it needs OCR. Running headers and footers that repeat on most pages are dropped; lines laid out in columns
become "a | b | c" rows so a table row stays together when the text is split for search.
"""
import collections, json, os, re, subprocess, sys

SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)

def slugify(name):
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s or "document"

def run(path, *flags):
    return subprocess.run(["pdftotext", *flags, path, "-"], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout

def tabular(page):
    lines = [l for l in page.splitlines() if l.strip()]
    if len(lines) < 6:
        return False
    rows = sum(1 for l in lines if len(re.findall(r"\S {3,}\S", l)) >= 2 and re.search(r"\d", l))
    return rows / len(lines) > 0.3

def extract(path):
    """Per page: column layout for table pages (a row stays together), reading order for everything else (a
    two-column page is read column by column instead of across)."""
    layout = run(path, "-layout").split("\f")
    flow = run(path).split("\f")
    if len(layout) != len(flow):
        return "\f".join(layout)
    return "\f".join(l if tabular(l) else f for l, f in zip(layout, flow))

def norm(line):
    return re.sub(r"\d+", "#", re.sub(r"\s+", " ", line.strip().lower()))

def clean_pages(text):
    pages = [p for p in text.split("\f")]
    if pages and not pages[-1].strip():
        pages.pop()
    rows = [[l.rstrip() for l in p.splitlines()] for p in pages]
    seen = collections.Counter()
    for lines in rows:
        for n in {norm(l) for l in lines if l.strip() and len(l.strip()) < 80}:
            seen[n] += 1
    cut = max(3, int(len(rows) * 0.35)) if len(rows) >= 6 else 10**9
    out = []
    for lines in rows:
        kept = []
        for l in lines:
            s = l.strip()
            if not s:
                kept.append("")
                continue
            if len(s) < 80 and seen[norm(l)] >= cut:
                continue  # running header / footer / page number
            if re.fullmatch(r"[\W_]+", s):
                continue  # rules and bullets on their own
            s = re.sub(r"(\. ?){4,}", " ... ", s)  # dot leaders in a contents list
            s = s.replace("\ufffd", "-" if len(s) == 1 else "")  # a bullet the font did not map
            s = re.sub(r"^[Y\u2022\u25cf\u25aa] (?=[A-Z`'\"(])", "- ", s)  # bullets that came out as a letter or a dot
            if re.search(r"\S {3,}\S", s):
                s = " | ".join(c for c in re.split(r"\s{3,}", s) if c)
            else:
                s = re.sub(r"\s{2,}", " ", s)
            kept.append(s)
        block = re.sub(r"\n{3,}", "\n\n", "\n".join(kept)).strip()
        out.append(block)
    return out

SMALL = {"and", "of", "for", "the", "in", "on", "to", "with", "a", "an", "or", "by", "as"}

def title_case(s):
    words = s.split()
    return " ".join(w if (len(w) <= 3 and w.lower() not in SMALL) or any(c.isdigit() for c in w) else (w.lower() if w.lower() in SMALL and i else w.capitalize()) for i, w in enumerate(words))

def as_heading(line):
    s = line.strip()
    letters = re.sub(r"[^A-Za-z]", "", s)
    if 3 <= len(s) <= 70 and len(letters) >= 4 and s == s.upper() and "|" not in s and not s.endswith((".", ",")):
        return f"### {title_case(s)}"
    return line

report = []
for name in sorted(os.listdir(SRC)):
    if not name.lower().endswith(".pdf"):
        continue
    title = re.sub(r"[_\s]+", " ", name[:-4]).strip()
    pages = clean_pages(extract(os.path.join(SRC, name)))
    chars = sum(len(p) for p in pages)
    entry = {"file": name, "pages": len(pages), "chars": chars}
    if chars < 40 * max(1, len(pages)):
        entry["status"] = "no text layer: needs OCR"
        report.append(entry)
        continue
    slug = slugify(title)
    parts = [f"---\ntitle: \"{title}\"\nsource: \"{name}\"\ntype: catalogue\npages: {len(pages)}\n---\n", f"# {title}\n"]
    for i, p in enumerate(pages, 1):
        if not p:
            continue
        parts.append(f"## Page {i}\n\n" + "\n".join(as_heading(l) for l in p.splitlines()) + "\n")
    with open(os.path.join(OUT, slug + ".md"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(parts))
    entry["status"] = "ok"
    entry["md"] = slug + ".md"
    report.append(entry)

with open(os.path.join(OUT, "_report.json"), "w", encoding="utf-8") as f:
    json.dump(report, f, indent=2)
for e in report:
    print(f"{e['status']:28} {e['pages']:4} pages {e['chars']:8} chars  {e['file']}")


# ---- repairing dropped ligatures ---------------------------------------------------------------------------------
# The PDF fonts drop the glyph of a letter pair such as "ti" ("Bol ng" for "Bolting", "Quan ty" for "Quantity"). The
# letters cannot be read back from the file, so a split word is joined when putting the missing pair in gives a word that
# appears whole at least three times in the catalogues and more often than the broken first part does.
PAIRS = ["ti", "tt", "ft", "fi", "fl", "ff", "ffi"]

def repair_ligatures(folder):
    files = [f for f in os.listdir(folder) if f.endswith(".md")]
    texts = {f: open(os.path.join(folder, f), encoding="utf-8").read() for f in files}
    vocab = collections.Counter(w.lower() for t in texts.values() for w in re.findall(r"[A-Za-z]{3,}", t))
    pat = re.compile(r"\b([A-Za-z]{2,}) ([a-z]{1,})\b")
    fixed = collections.Counter()

    def join(m):
        a, b = m.group(1), m.group(2)
        if len(a) < 3:
            return m.group(0)
        for pair in PAIRS:
            cand = (a + pair + b).lower()
            if vocab[cand] >= 3 and vocab[cand] > vocab[a.lower()] / 2:
                fixed[a + pair + b] += 1
                return a + pair + b
        return m.group(0)

    total = 0
    for f, t in texts.items():
        for _ in range(3):
            new = pat.sub(join, t)
            if new == t:
                break
            t = new
        open(os.path.join(folder, f), "w", encoding="utf-8", newline="\n").write(t)
        total += 1
    print(f"repaired {sum(fixed.values())} split words, e.g. {', '.join(w for w, _ in fixed.most_common(8))}")

repair_ligatures(OUT)
repair_ligatures(OUT)  # again: the first pass adds whole words to the vocabulary
