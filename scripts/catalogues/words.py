"""Text pieces with their positions from a catalogue PDF page (pypdf), for rebuilding tables column by column."""
import sys
from pypdf import PdfReader

def page_words(reader, page_no):
    page = reader.pages[page_no - 1]
    out = []
    def visit(text, cm, tm, font, size):
        t = (text or "").replace("\xa0", " ").strip()
        if not t: return
        # absolute position = text matrix combined with the current transformation matrix
        x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
        y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
        out.append({"t": t, "x": round(x, 1), "y": round(y, 1), "size": size})
    page.extract_text(visitor_text=visit)
    return out

if __name__ == "__main__":
    r = PdfReader(sys.argv[1]); pg = int(sys.argv[2])
    for w in sorted(page_words(r, pg), key=lambda w: (-round(w["y"] / 3), w["x"])):
        print(f'{w["y"]:7.1f} {w["x"]:7.1f}  {w["t"][:70]}')

def rows(reader, page_no, tol=2.5):
    """Pieces of one page grouped into visual rows, top to bottom, each row left to right: [(y, [(x, text)...])]."""
    ws = sorted(page_words(reader, page_no), key=lambda w: -w["y"])
    out = []
    for w in ws:
        if out and abs(out[-1][0] - w["y"]) <= tol: out[-1][1].append((w["x"], w["t"]))
        else: out.append([w["y"], [(w["x"], w["t"])]])
    return [(y, sorted(p)) for y, p in out]
