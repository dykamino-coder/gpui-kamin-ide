"""Builds the icon font of the KBridge pages.

    python build.py        (needs fonttools, brotli and skia-pathops)

Every icon of `sources.json` is a drawing of 24 by 24: an outline of lucide drawn
with one thin line, or a filled shape. The pages keep the short class names they
always used (`fas fa-check`); `icons.css` says which glyph each of them shows.
Writes `icons.woff2` and `icons.css` beside this file.
"""

import json
import pathlib

import pathops
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import SVGPath

HERE = pathlib.Path(__file__).parent
UNITS = 1000
# The drawing is a little larger than the letters beside it and stands in the
# middle of their capitals.
SIDE = 1200
MIDDLE = 350
ASCENT, DESCENT = 850, -150
FIRST = 0xE000


def outline(body: str, view: list[float], line: float | None) -> pathops.Path:
    svg = f'<svg xmlns="http://www.w3.org/2000/svg">{body}</svg>'
    drawing = pathops.Path()
    SVGPath.fromstring(svg).draw(drawing.getPen(glyphSet=None))
    if line:
        stroke = pathops.Path(drawing)
        stroke.stroke(line, pathops.LineCap.ROUND_CAP, pathops.LineJoin.ROUND_JOIN, 4)
        stroke.convertConicsToQuads()
        drawing = stroke
    drawing.simplify(fix_winding=True)
    x, y, width, height = view
    scale = SIDE / max(width, height)
    left = (SIDE - width * scale) / 2 - x * scale
    top = MIDDLE + height * scale / 2 + y * scale
    placed = pathops.Path()
    drawing.draw(TransformPen(placed.getPen(glyphSet=None), (scale, 0, 0, -scale, left, top)))
    return placed


def build() -> None:
    sources = json.loads((HERE / "sources.json").read_text("utf-8"))
    names = sorted(sources["icons"])
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    for name in names:
        icon = sources["icons"][name]
        line = None if icon.get("filled") else sources["line"]
        path = outline(icon["body"], icon.get("view", [0, 0, 24, 24]), line)
        pen = TTGlyphPen(None)
        path.draw(Cu2QuPen(pen, max_err=0.8, reverse_direction=False))
        glyphs[name] = pen.glyph()
    codes = {name: FIRST + at for at, name in enumerate(names)}
    font = FontBuilder(UNITS, isTTF=True)
    font.setupGlyphOrder([".notdef", *names])
    font.setupCharacterMap({code: name for name, code in codes.items()})
    font.setupGlyf(glyphs)
    table = font.font["glyf"]
    font.setupHorizontalMetrics({name: (SIDE, table[name].xMin if table[name].numberOfContours else 0) for name in glyphs})
    font.setupHorizontalHeader(ascent=ASCENT, descent=DESCENT)
    font.setupNameTable({"familyName": "KBridge Icons", "styleName": "Regular"})
    font.setupOS2(sTypoAscender=ASCENT, sTypoDescender=DESCENT, sTypoLineGap=0, usWinAscent=ASCENT, usWinDescent=-DESCENT)
    font.setupPost()
    font.setupHead(unitsPerEm=UNITS, created=0, modified=0)
    font.font.recalcTimestamp = False
    font.font.flavor = "woff2"
    font.font.save(HERE / "icons.woff2")
    (HERE / "icons.css").write_text(css(sources["classes"], codes), "utf-8", newline="\n")
    print(len(names), "icons,", (HERE / "icons.woff2").stat().st_size, "bytes")


def css(classes: dict[str, str], codes: dict[str, int]) -> str:
    rules = [HEAD]
    for name, icon in sorted(classes.items(), key=lambda pair: (pair[0].count("."), pair[0])):
        # The second value has no text: a sign is no part of a button's name.
        sign = f'"\\{codes[icon]:x}"'
        rules.append(f'{name}::before {{ content: {sign}; content: {sign} / ""; }}')
    return "\n".join(rules) + "\n"


HEAD = """/* Written by build.py from sources.json. */
@font-face {
  font-family: 'KBridge Icons';
  src: url('./icons.woff2') format('woff2');
}
.fas, .far, .fab, .fa-solid, .fa-regular, .fa-brands {
  display: inline-block;
  min-width: 1.2em;
  font-family: 'KBridge Icons';
  font-style: normal;
  font-weight: 400;
  font-variant: normal;
  line-height: 1;
  text-align: center;
  text-transform: none;
  letter-spacing: 0;
  text-rendering: auto;
  -webkit-font-smoothing: antialiased;
}
.fa-spin { animation: fa-spin var(--motion-pulse) var(--fa-animation-timing, linear) infinite; }
@keyframes fa-spin { to { transform: rotate(360deg); } }"""

if __name__ == "__main__":
    build()