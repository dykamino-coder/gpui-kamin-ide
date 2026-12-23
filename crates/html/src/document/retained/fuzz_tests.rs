//! Random pages: no panic, no endless layout, and an edited or resized
//! document paints the same quads as a document built anew.
//!
//! `KAMIN_FUZZ_SEEDS=from..to` runs other seeds than the short default.

use super::tests::{View, frame, open, open_document};
use crate::Document;
use gpui::{Entity, TestAppContext, VisualTestContext};
use std::fmt::Write as _;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn pick<'a>(&mut self, from: &[&'a str]) -> &'a str {
        from[self.below(from.len())]
    }
}

const TAGS: &[&str] = &[
    "div",
    "div",
    "div",
    "p",
    "span",
    "span",
    "b",
    "ul",
    "ol",
    "li",
    "table",
    "tr",
    "td",
    "th",
    "tbody",
    "thead",
    "caption",
    "colgroup",
    "h1",
    "pre",
    "blockquote",
    "button",
    "input",
    "select",
    "option",
    "textarea",
    "details",
    "summary",
    "fieldset",
    "legend",
    "img",
    "svg",
    "br",
    "hr",
    "ruby",
    "rt",
    "a",
    "section",
    "label",
    "dl",
    "dt",
    "dd",
    "progress",
    "meter",
    "q",
    "template",
    "slot",
    "center",
    "font",
    "wbr",
    "bdo",
    "sub",
    "dialog",
    "video",
    "iframe",
    "math",
];
const LENGTHS: &[&str] = &[
    "0",
    "1px",
    "7px",
    "40px",
    "120px",
    "300px",
    "-5px",
    "-60px",
    "50%",
    "100%",
    "-20%",
    "1em",
    "2ch",
    "10vw",
    "120vh",
    "calc(100% - 20px)",
    "min(50%,80px)",
    "clamp(1px,5%,9px)",
    "1e9px",
    "0.01px",
    "calc(1px/0)",
    "calc(0px*(0/0))",
    "auto",
    "min-content",
    "max-content",
    "fit-content",
    "fit-content(50px)",
    "none",
    "3cqw",
    "50cqh",
    "1fr",
];
const NUMBERS: &[&str] = &[
    "0",
    "1",
    "2",
    "-1",
    "0.5",
    "3",
    "99999",
    "0.0001",
    "calc(infinity)",
];
const COLORS: &[&str] = &[
    "red",
    "#0a08",
    "transparent",
    "currentcolor",
    "hsl(120 50% 50%)",
    "oklch(.6 .2 40)",
    "color-mix(in srgb,red,blue)",
    "rgb(from red r g b/.4)",
];
/// Property, and its own values besides the general ones ("L", "N", "C").
const PROPS: &[(&str, &[&str])] = &[
    (
        "display",
        &[
            "block",
            "inline",
            "inline-block",
            "flex",
            "inline-flex",
            "grid",
            "inline-grid",
            "table",
            "inline-table",
            "table-row",
            "table-cell",
            "table-caption",
            "table-column",
            "list-item",
            "flow-root",
            "contents",
            "none",
            "ruby",
            "ruby-text",
        ],
    ),
    (
        "position",
        &["static", "relative", "absolute", "fixed", "sticky"],
    ),
    ("float", &["left", "right", "none"]),
    ("clear", &["both", "left"]),
    ("width", &["L"]),
    ("height", &["L"]),
    ("min-width", &["L"]),
    ("max-width", &["L"]),
    ("min-height", &["L"]),
    ("max-height", &["L"]),
    ("margin", &["L"]),
    ("padding", &["L"]),
    ("margin-left", &["L"]),
    ("margin-top", &["L"]),
    ("inset", &["L"]),
    ("top", &["L"]),
    ("left", &["L"]),
    ("right", &["L"]),
    ("bottom", &["L"]),
    ("gap", &["L"]),
    (
        "border",
        &[
            "1px solid red",
            "9px double blue",
            "3px dashed",
            "medium none",
            "50px outset #888",
        ],
    ),
    ("border-radius", &["L"]),
    ("border-collapse", &["collapse", "separate"]),
    ("border-spacing", &["L"]),
    (
        "background",
        &[
            "C",
            "linear-gradient(red,blue)",
            "conic-gradient(red,blue 50%)",
            "radial-gradient(circle at 0 0,red,transparent)",
        ],
    ),
    ("color", &["C"]),
    ("font-size", &["L"]),
    ("line-height", &["L", "N"]),
    ("text-align", &["center", "justify", "end"]),
    ("text-indent", &["L"]),
    ("vertical-align", &["top", "middle", "super", "L"]),
    (
        "white-space",
        &["nowrap", "pre", "pre-wrap", "break-spaces"],
    ),
    ("word-break", &["break-all", "keep-all"]),
    ("overflow-wrap", &["anywhere"]),
    ("overflow", &["hidden", "auto", "scroll", "clip", "visible"]),
    ("text-overflow", &["ellipsis"]),
    ("-webkit-line-clamp", &["2", "1"]),
    ("opacity", &["N"]),
    ("z-index", &["N", "auto"]),
    ("order", &["N"]),
    ("flex", &["N", "1 1 0", "0 0 auto"]),
    ("flex-basis", &["L"]),
    (
        "flex-direction",
        &["row", "column", "row-reverse", "column-reverse"],
    ),
    ("flex-wrap", &["wrap", "wrap-reverse"]),
    ("align-items", &["center", "baseline", "stretch", "end"]),
    ("align-self", &["center", "last baseline"]),
    ("justify-content", &["space-between", "center", "end"]),
    (
        "grid-template-columns",
        &[
            "1fr 2fr",
            "repeat(auto-fill,minmax(40px,1fr))",
            "repeat(3,auto)",
            "subgrid",
            "[a] 10px [b] minmax(0,1fr)",
            "repeat(auto-fit,1px)",
        ],
    ),
    ("grid-template-rows", &["auto 1fr", "20px", "subgrid"]),
    (
        "grid-column",
        &["1/-1", "span 2", "2/1", "-9999", "span 9999", "a/b"],
    ),
    ("grid-row", &["span 3", "2", "-1"]),
    ("grid-auto-flow", &["dense", "column"]),
    ("columns", &["2", "3 40px", "80px", "1000"]),
    ("column-span", &["all"]),
    ("column-fill", &["auto", "balance"]),
    ("column-rule", &["2px solid red"]),
    ("break-inside", &["avoid"]),
    ("break-before", &["column", "page"]),
    (
        "writing-mode",
        &["vertical-rl", "vertical-lr", "horizontal-tb", "sideways-lr"],
    ),
    ("direction", &["rtl", "ltr"]),
    ("text-orientation", &["upright"]),
    (
        "transform",
        &[
            "rotate(30deg)",
            "scale(0)",
            "translate(50%,-10px)",
            "matrix(1,2,2,4,0,0)",
            "perspective(1px) rotateY(89deg)",
            "scale(1e9)",
        ],
    ),
    ("filter", &["blur(3px)", "drop-shadow(1px 2px 3px red)"]),
    ("mix-blend-mode", &["multiply"]),
    (
        "clip-path",
        &["circle(40%)", "polygon(0 0,100% 0,50% 100%)", "inset(10px)"],
    ),
    (
        "box-shadow",
        &[
            "0 0 9px red",
            "inset 1px 1px 5px 9px blue",
            "0 0 1000px 1000px red",
        ],
    ),
    ("box-sizing", &["border-box"]),
    ("aspect-ratio", &["1", "16/9", "0/1", "1/0"]),
    (
        "contain",
        &[
            "size",
            "layout",
            "paint",
            "strict",
            "content",
            "inline-size",
        ],
    ),
    ("container-type", &["inline-size", "size"]),
    ("content-visibility", &["auto", "hidden"]),
    ("object-fit", &["cover"]),
    (
        "shape-outside",
        &["circle(50%)", "polygon(0 0,100% 100%,0 100%)"],
    ),
    ("list-style", &["square inside", "decimal", "none"]),
    ("counter-reset", &["c 5"]),
    ("table-layout", &["fixed"]),
    ("empty-cells", &["hide"]),
    ("caption-side", &["bottom"]),
    ("text-combine-upright", &["all"]),
    ("hyphens", &["auto"]),
    ("letter-spacing", &["L"]),
    ("word-spacing", &["L"]),
    ("tab-size", &["N", "L"]),
    ("initial-letter", &["2", "3 1"]),
    ("zoom", &["N"]),
    ("all", &["unset", "initial"]),
    ("--x", &["var(--y)", "10px", "var(--x)"]),
    ("--y", &["var(--x)", "red"]),
    ("width", &["var(--x)", "var(--x,30px)"]),
];
const WORDS: &[&str] = &[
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
const RULES: &[&str] = &[
    "*{%}",
    "div{%}",
    ".a{%}",
    ".b .a{%}",
    ".a>*{%}",
    "div+div{%}",
    ":nth-child(2n){%}",
    ":has(.b){%}",
    ".a::before{content:'x' counter(c);%}",
    ".b::after{content:'';%}",
    "::first-line{%}",
    "p::first-letter{%}",
    ":not(.a){%}",
    "@media (width>300px){.a{%}}",
    "@container (width>99px){.b{%}}",
    "li::marker{%}",
    "@supports (display:grid){span{%}}",
    "@layer x{.a{%}}",
    ".b{&.a{%}}",
    "td,th{%}",
];

fn style(rng: &mut Rng) -> String {
    let mut out = String::new();
    for _ in 0..1 + rng.below(5) {
        let (name, values) = PROPS[rng.below(PROPS.len())];
        let value = match rng.pick(values) {
            "L" => rng.pick(LENGTHS),
            "N" => rng.pick(NUMBERS),
            "C" => rng.pick(COLORS),
            own => own,
        };
        let important = if rng.below(20) == 0 { "!important" } else { "" };
        write!(out, "{name}:{value}{important};").unwrap();
    }
    out
}

fn nodes(rng: &mut Rng, depth: usize, left: &mut usize, out: &mut String) {
    for _ in 0..1 + rng.below(5) {
        if *left == 0 {
            return;
        }
        *left -= 1;
        if rng.below(3) == 0 {
            for _ in 0..1 + rng.below(9) {
                out.push_str(rng.pick(WORDS));
            }
            continue;
        }
        let tag = rng.pick(TAGS);
        write!(out, "<{tag}").unwrap();
        if rng.below(3) != 0 {
            write!(out, " class='{}'", rng.pick(&["a", "b", "a b"])).unwrap();
        }
        if rng.below(2) == 0 {
            write!(out, " style=\"{}\"", style(rng)).unwrap();
        }
        match rng.below(14) {
            0 => write!(out, " colspan={}", rng.pick(&["2", "0", "99999", "-1"])).unwrap(),
            1 => write!(out, " rowspan={}", rng.pick(&["2", "0", "70000"])).unwrap(),
            2 => out.push_str(" open"),
            3 => out.push_str(" dir=auto"),
            4 => write!(out, " width={}", rng.pick(&["10", "50%", "x"])).unwrap(),
            _ => {}
        }
        out.push('>');
        if depth > 0 {
            nodes(rng, depth - 1, left, out);
        }
        // An unclosed tag now and then: the parser repairs it.
        if rng.below(12) != 0 {
            write!(out, "</{tag}>").unwrap();
        }
    }
}

struct Page {
    css: String,
    body: String,
}

impl Page {
    fn new(rng: &mut Rng) -> Self {
        let mut css = String::new();
        for _ in 0..rng.below(6) {
            css.push_str(&rng.pick(RULES).replace('%', &style(rng)));
        }
        let mut body = String::new();
        let mut left = 5 + rng.below(60);
        nodes(rng, 7, &mut left, &mut body);
        Self { css, body }
    }
    fn html(&self) -> String {
        format!("<style>{}</style><body>{}", self.css, self.body)
    }
    /// The same page with one class, style or text run changed.
    fn edit(&mut self, rng: &mut Rng) {
        let (from, to) = match rng.below(4) {
            0 => ("class='a'", "class='b'".to_owned()),
            1 => ("class='b'", "class='a b'".to_owned()),
            2 => ("style=\"", format!("style=\"{}", style(rng))),
            _ => ("word", "word another".to_owned()),
        };
        let places: Vec<usize> = self.body.match_indices(from).map(|(at, _)| at).collect();
        if !places.is_empty() {
            let at = places[rng.below(places.len())];
            self.body.replace_range(at..at + from.len(), &to);
        }
    }
}

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

fn fresh(cx: &mut VisualTestContext, html: &str, width: f32) -> Option<Vec<String>> {
    let doc = Document::builder(html, "").build().ok()?;
    let (view, cx) = open_document(cx, doc);
    show(&view, cx, width);
    Some(quads(cx))
}

fn show(view: &Entity<View>, cx: &mut VisualTestContext, width: f32) {
    cx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = width));
    frame(cx);
    frame(cx);
}

/// A document shown at one width, then changed to another page or width.
#[derive(Clone)]
struct Change {
    before: (String, f32),
    after: (String, f32),
}

/// How a page failed: the kind (for shrinking), and what was seen.
type Failure = (&'static str, String);

fn differs(cx: &mut VisualTestContext, change: &Change) -> Option<Failure> {
    let (html, width) = &change.after;
    let kept = quads(cx);
    let whole = fresh(cx, html, *width)?;
    if kept == whole {
        return None;
    }
    let at = kept.iter().zip(&whole).take_while(|(a, b)| a == b).count();
    let seen = format!(
        "{} quads kept, {} anew, first other {at}:\n  kept {:?}\n  anew {:?}",
        kept.len(),
        whole.len(),
        kept.get(at),
        whole.get(at)
    );
    Some(("DIFF", seen))
}

/// The change being tried and since when: an endless layout never returns.
static TRYING: std::sync::Mutex<Option<(std::time::Instant, String)>> = std::sync::Mutex::new(None);

fn watch() {
    std::thread::spawn(|| {
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            let trying = TRYING.lock().unwrap().clone();
            if let Some((since, page)) = trying
                && since.elapsed().as_secs() > 15
            {
                println!("HANG {page}");
                std::process::exit(3);
            }
        }
    });
}

/// Show `before`, make the change, compare with a document built anew.
fn one(change: &Change) -> Option<Failure> {
    let page = format!("{:?} {:?}", change.before, change.after);
    *TRYING.lock().unwrap() = Some((std::time::Instant::now(), page));
    let result = attempt(change);
    *TRYING.lock().unwrap() = None;
    result
}

fn attempt(change: &Change) -> Option<Failure> {
    let run = || {
        let mut cx = TestAppContext::single();
        Document::builder(&change.before.0, "").build().ok()?;
        let (view, cx) = open(&mut cx, &change.before.0);
        show(&view, cx, change.before.1);
        let html = &change.after.0;
        if change.before.0 != *html {
            let done = cx.update(|_, cx| view.update(cx, |v, _| v.doc.update(html, "").is_ok()));
            if !done {
                return None;
            }
        }
        show(&view, cx, change.after.1);
        differs(cx, change)
    };
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(run))
        .unwrap_or_else(|_| Some(("PANIC", String::new())))
}

fn check(seed: u64) -> Option<(Failure, Change)> {
    let mut rng = Rng(seed);
    let mut page = Page::new(&mut rng);
    let mut width = 400.;
    for _ in 0..4 {
        let before = (page.html(), width);
        if rng.below(3) == 0 {
            width = [400., 0., 37., 1200.][rng.below(4)];
        } else {
            page.edit(&mut rng);
        }
        let after = (page.html(), width);
        let change = Change { before, after };
        if let Some(failure) = one(&change) {
            return Some((failure, change));
        }
    }
    None
}

/// Pieces of a page that can be dropped one by one.
fn pieces(text: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    for c in text.chars() {
        if matches!(c, '<' | '{' | ' ') {
            out.push(String::new());
        }
        out.last_mut().unwrap().push(c);
        if matches!(c, '>' | '}' | ';' | '{') {
            out.push(String::new());
        }
    }
    out.retain(|piece| !piece.is_empty());
    out
}

/// Drop from both pages what the failure does not need.
fn shrink(mut change: Change, kind: &str) -> Change {
    let fails = |change: &Change| one(change).is_some_and(|(k, _)| k == kind);
    let (a, b) = (&change.before.0, &change.after.0);
    let head = a.bytes().zip(b.bytes()).take_while(|(a, b)| a == b).count();
    let head = (0..=head)
        .rev()
        .find(|at| a.is_char_boundary(*at) && b.is_char_boundary(*at));
    let head = head.unwrap();
    let rest = a[head..].bytes().rev().zip(b[head..].bytes().rev());
    let tail = rest.take_while(|(a, b)| a == b).count();
    let cut = |text: &str| {
        (0..=tail)
            .rev()
            .find(|t| text.is_char_boundary(text.len() - t))
    };
    let tail = cut(a).unwrap().min(cut(b).unwrap());
    let mut parts = [
        pieces(&a[..head]),
        pieces(&a[head..a.len() - tail]),
        pieces(&b[head..b.len() - tail]),
        pieces(&a[a.len() - tail..]),
    ];
    let join = |parts: &[Vec<String>; 4], widths: (f32, f32)| {
        let [head, old, new, tail] = parts.each_ref().map(|part| part.concat());
        Change {
            before: (format!("{head}{old}{tail}"), widths.0),
            after: (format!("{head}{new}{tail}"), widths.1),
        }
    };
    let widths = (change.before.1, change.after.1);
    let mut progress = true;
    while progress {
        progress = false;
        for part in 0..4 {
            let mut size = parts[part].len().max(1);
            while size > 0 {
                let mut at = 0;
                while at < parts[part].len() {
                    let mut fewer = parts.clone();
                    let end = (at + size).min(fewer[part].len());
                    fewer[part].drain(at..end);
                    let next = join(&fewer, widths);
                    if fails(&next) {
                        (parts, change, progress) = (fewer, next, true);
                    } else {
                        at += size;
                    }
                }
                size /= 2;
            }
        }
    }
    change
}

/// One change from a file: `width\nhtml\n@@@\nwidth\nhtml`.
#[test]
fn a_page_from_a_file() {
    let Ok(path) = std::env::var("KAMIN_FUZZ_PAGE") else {
        return;
    };
    let text = std::fs::read_to_string(path).unwrap();
    let side = |text: &str| {
        let (width, html) = text.split_once('\n').unwrap();
        (html.to_owned(), width.trim().parse().unwrap())
    };
    let (before, after) = text.split_once("\n@@@\n").unwrap();
    let change = Change {
        before: side(before),
        after: side(after),
    };
    watch();
    let started = std::time::Instant::now();
    let seen = one(&change);
    println!("TOOK {} ms {seen:?}", started.elapsed().as_millis());
}

#[test]
fn random_pages_survive_edits_and_paint_as_if_built_anew() {
    let range = std::env::var("KAMIN_FUZZ_SEEDS").unwrap_or_else(|_| "0..40".into());
    let (from, to) = range.split_once("..").unwrap();
    let mut wrong = 0;
    watch();
    for seed in from.parse::<u64>().unwrap()..to.parse::<u64>().unwrap() {
        println!("seed {seed}");
        let started = std::time::Instant::now();
        let found = check(seed);
        let took = started.elapsed().as_millis();
        if took > 5000 {
            println!("SLOW {seed} {took} ms");
        }
        let Some(((kind, _), change)) = found else {
            continue;
        };
        wrong += 1;
        println!("{kind} {seed}");
        let small = shrink(change, kind);
        println!("FOUND {kind} {seed}");
        println!("SMALL {seed} {} {:?}", small.before.1, small.before.0);
        println!("AFTER {seed} {} {:?}", small.after.1, small.after.0);
        println!(
            "SEEN {seed} {}",
            one(&small).map(|(_, seen)| seen).unwrap_or_default()
        );
    }
    assert_eq!(wrong, 0, "random pages failed");
}
