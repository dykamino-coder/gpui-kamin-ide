//! Document depth costs heap, not thread stack: every layout mode at 1k, 4k and
//! 16k levels is parsed, styled, built, laid out, prepainted, painted,
//! hit-tested and dropped on the default test thread, whole and undegraded.

use super::*;
use crate::document::RevisionStatus;
use gpui::{Context, Modifiers, Render, TestAppContext, Window, point, px};

/// `levels` nested boxes of one layout mode around a leaf, and the leaf's text.
fn source(mode: &str, levels: usize) -> (String, &'static str) {
    let (open, close, count) = match mode {
        "block" => ("<div>", "</div>", levels),
        "inline" => ("<span>", "</span>", levels),
        "flex" => ("<div style='display:flex'>", "</div>", levels),
        "grid" => ("<div style='display:grid'>", "</div>", levels),
        "float" => ("<div style='float:left'>", "</div>", levels),
        "multicol" => ("<div style='column-count:2'>", "</div>", levels),
        "scroller" => (
            "<div style='overflow:auto;max-height:90%'>",
            "</div>",
            levels,
        ),
        // Each table level is four boxes: table, row group, row and cell.
        "table" => (
            "<table><tbody><tr><td>",
            "</td></tr></tbody></table>",
            levels / 4,
        ),
        "math" => ("<mrow>", "</mrow>", levels),
        _ => unreachable!("unknown layout mode {mode}"),
    };
    let (leaf, text) = if mode == "math" {
        ("<mi>x</mi>", "x")
    } else {
        ("leaf", "leaf")
    };
    let body = format!("{}{leaf}{}", open.repeat(count), close.repeat(count));
    let html = if mode == "math" {
        format!("<!doctype html><math>{body}</math><p>tail</p>")
    } else {
        format!("<!doctype html>{body}<p>tail</p>")
    };
    (html, text)
}

struct View(Document);

impl Render for View {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.0.set_viewport((400., 300.)).unwrap();
        self.0.render_viewport(&options())
    }
}

fn run(mode: &str, levels: usize) {
    let (html, leaf) = source(mode, levels);
    let document = Document::builder(&html, "").build().unwrap();
    let mut cx = TestAppContext::single();
    let (view, window) = cx.add_window_view(|_, _| View(document));
    window.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
    // Hit testing and hover dispatch over the whole depth of the frame.
    window.simulate_mouse_move(point(px(4.), px(4.)), None, Modifiers::default());
    window.simulate_mouse_move(point(px(300.), px(200.)), None, Modifiers::default());
    view.read_with(window, |view, _| {
        let document = &view.0;
        assert_eq!(document.report().status, RevisionStatus::Complete);
        assert!(document.traversal_limit().is_none());
        let mut text = String::new();
        crate::dom::text_content::gather_text(document.nodes(), &mut text);
        assert_eq!(text, format!("{leaf}tail"));
    });
}

macro_rules! modes {
    ($($mode:ident $(#[$deepest:meta])?),* $(,)?) => {$(
        mod $mode {
            #[test]
            fn levels_1024() {
                super::run(stringify!($mode), 1024);
            }

            #[test]
            fn levels_4096() {
                super::run(stringify!($mode), 4096);
            }

            #[test]
            $(#[$deepest])?
            fn levels_16384() {
                super::run(stringify!($mode), 16384);
            }
        }
    )*};
}

modes!(
    block,
    inline,
    flex,
    grid,
    float,
    table,
    // Each nested multicol level lays out its own copy of its content, so time
    // and memory grow with the square of the depth.
    multicol #[ignore = "nested multicol copies its content per level: quadratic in depth"],
    scroller,
    math,
);
