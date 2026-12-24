//! What random pages are made of (`page`).

/// Tags; the frequent ones are named more than once.
pub(super) const TAGS: &str = "\
div div div p span span b ul ol li table tr td th tbody thead caption colgroup h1 pre blockquote
button input select option textarea details summary fieldset legend img svg br hr ruby rt a
section label dl dt dd progress meter q template slot center font wbr bdo sub dialog video
iframe math";

/// Lengths, `|` between them.
pub(super) const LENGTHS: &str = "\
0|1px|7px|40px|120px|300px|-5px|-60px|50%|100%|-20%|1em|2ch|10vw|120vh|calc(100% - 20px)
min(50%,80px)|clamp(1px,5%,9px)|1e9px|0.01px|calc(1px/0)|calc(0px*(0/0))|auto|min-content
max-content|fit-content|fit-content(50px)|none|3cqw|50cqh|1fr";

pub(super) const NUMBERS: &str = "0|1|2|-1|0.5|3|99999|0.0001|calc(infinity)";

pub(super) const COLORS: &str = "\
red|#0a08|transparent|currentcolor|hsl(120 50% 50%)|oklch(.6 .2 40)|color-mix(in srgb,red,blue)
rgb(from red r g b/.4)";

/// A property and its values; `L`, `N` and `C` stand for any length, number, colour.
pub(super) const PROPS: &str = "\
display: block | inline | inline-block | flex | inline-flex | grid | inline-grid | table | inline-table | table-row | table-cell | table-caption | table-column | list-item | flow-root | contents | none | ruby | ruby-text
position: static | relative | absolute | fixed | sticky
float: left | right | none
clear: both | left
width: L
height: L
min-width: L
max-width: L
min-height: L
max-height: L
margin: L
padding: L
margin-left: L
margin-top: L
inset: L
top: L
left: L
right: L
bottom: L
gap: L
border: 1px solid red | 9px double blue | 3px dashed | medium none | 50px outset #888
border-radius: L
border-collapse: collapse | separate
border-spacing: L
background: C | linear-gradient(red,blue) | conic-gradient(red,blue 50%) | radial-gradient(circle at 0 0,red,transparent)
color: C
font-size: L
line-height: L | N
text-align: center | justify | end
text-indent: L
vertical-align: top | middle | super | L
white-space: nowrap | pre | pre-wrap | break-spaces
word-break: break-all | keep-all
overflow-wrap: anywhere
overflow: hidden | auto | scroll | clip | visible
text-overflow: ellipsis
-webkit-line-clamp: 2 | 1
opacity: N
z-index: N | auto
order: N
flex: N | 1 1 0 | 0 0 auto
flex-basis: L
flex-direction: row | column | row-reverse | column-reverse
flex-wrap: wrap | wrap-reverse
align-items: center | baseline | stretch | end
align-self: center | last baseline
justify-content: space-between | center | end
grid-template-columns: 1fr 2fr | repeat(auto-fill,minmax(40px,1fr)) | repeat(3,auto) | subgrid | [a] 10px [b] minmax(0,1fr) | repeat(auto-fit,1px)
grid-template-rows: auto 1fr | 20px | subgrid
grid-column: 1/-1 | span 2 | 2/1 | -9999 | span 9999 | a/b
grid-row: span 3 | 2 | -1
grid-auto-flow: dense | column
columns: 2 | 3 40px | 80px | 1000
column-span: all
column-fill: auto | balance
column-rule: 2px solid red
break-inside: avoid
break-before: column | page
writing-mode: vertical-rl | vertical-lr | horizontal-tb | sideways-lr
direction: rtl | ltr
text-orientation: upright
transform: rotate(30deg) | scale(0) | translate(50%,-10px) | matrix(1,2,2,4,0,0) | perspective(1px) rotateY(89deg) | scale(1e9)
filter: blur(3px) | drop-shadow(1px 2px 3px red)
mix-blend-mode: multiply
clip-path: circle(40%) | polygon(0 0,100% 0,50% 100%) | inset(10px)
box-shadow: 0 0 9px red | inset 1px 1px 5px 9px blue | 0 0 1000px 1000px red
box-sizing: border-box
aspect-ratio: 1 | 16/9 | 0/1 | 1/0
contain: size | layout | paint | strict | content | inline-size
container-type: inline-size | size
content-visibility: auto | hidden
object-fit: cover
shape-outside: circle(50%) | polygon(0 0,100% 100%,0 100%)
list-style: square inside | decimal | none
counter-reset: c 5
table-layout: fixed
empty-cells: hide
caption-side: bottom
text-combine-upright: all
hyphens: auto
letter-spacing: L
word-spacing: L
tab-size: N | L
initial-letter: 2 | 3 1
zoom: N
all: unset | initial
--x: var(--y) | 10px | var(--x)
--y: var(--x) | red
width: var(--x) | var(--x,30px)";

/// `%` is replaced by declarations.
pub(super) const RULES: &str = "\
*{%}
div{%}
.a{%}
.b .a{%}
.a>*{%}
div+div{%}
:nth-child(2n){%}
:has(.b){%}
.a::before{content:'x' counter(c);%}
.b::after{content:'';%}
::first-line{%}
p::first-letter{%}
:not(.a){%}
@media (width>300px){.a{%}}
@container (width>99px){.b{%}}
li::marker{%}
@supports (display:grid){span{%}}
@layer x{.a{%}}
.b{&.a{%}}
td,th{%}";

pub(super) const WORDS: &[&str] = &[
    "a",
    "word",
    "longerwordwithoutanybreak",
    " ",
    "\n",
    "\t",
    "مرحبا",
    "日本語の文",
    "👩‍👩‍👧",
    "e\u{301}",
    "\u{ad}",
    "\u{200b}",
    "\u{202e}",
    "&nbsp;",
    "&#0;",
    "ﬁ",
    "नमस्ते",
    "1,234.5",
    "—",
];
