//! Tests: prepaint lays the real atoms out at the widths their copies were
//! measured at, and no copy outlives the prepaint of its paragraph.

use crate::text::paragraph::atom_fit::Fitted;
use crate::text::paragraph::atom_fit::check::Refits;
use crate::{Document, RenderOpts};
use gpui::{Context, IntoElement, Render, TestAppContext, Window};

struct View(Document);

impl Render for View {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let opts = RenderOpts {
            text: gpui::TextStyle::default(),
            viewport: (400., 300.),
            normal_line_height: 1.31,
            cx: Default::default(),
            frag: Default::default(),
        };
        self.0.render_viewport(&opts)
    }
}

/// The refits of one frame of `html`.
fn refits(cx: &mut TestAppContext, html: &str) -> Vec<(Fitted, Fitted, usize)> {
    let doc = Document::builder(html, "").build().unwrap();
    cx.update(|cx| cx.set_global(Refits::default()));
    let (_, cx) = cx.add_window_view(|_, _| View(doc));
    cx.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
        std::mem::take(&mut cx.default_global::<Refits>().0)
    })
}

const WORDS: &str = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda";

#[gpui::test]
fn the_real_atom_takes_the_width_and_height_of_its_measured_copy(cx: &mut TestAppContext) {
    // The atom's max-content width is wider than its 120px containing block:
    // it shrinks to fit (CSS 2.1 §10.3.9) and wraps.
    let page = format!(
        "<body style='margin:0'><div style='width:120px'>\
         <p>x <span style='display:inline-block'>{WORDS}</span></p></div></body>"
    );
    let narrowed: Vec<_> = refits(cx, &page)
        .into_iter()
        .filter(|(copied, _, _)| !copied.is_empty())
        .collect();
    assert!(!narrowed.is_empty(), "no atom shrank to fit");
    for (copied, real, copies_left) in narrowed {
        assert_eq!(copies_left, 0, "a copy outlived the prepaint");
        assert_eq!(copied.len(), real.len());
        for (c, r) in copied.iter().zip(&real) {
            assert_eq!((c.0, c.1), (r.0, r.1), "atom index and width");
            assert!(c.1 <= 120.0 + 1e-3, "wider than the containing block");
            assert!((c.2 - r.2).abs() < 0.01, "height {} vs {}", c.2, r.2);
        }
    }
}

#[gpui::test]
fn an_atom_that_fits_keeps_no_copy_after_prepaint(cx: &mut TestAppContext) {
    let page =
        "<body style='margin:0'><p>x <span style='display:inline-block'>a b</span></p></body>";
    let refits = refits(cx, page);
    assert!(!refits.is_empty(), "the atom was not measured");
    for (copied, real, copies_left) in refits {
        assert_eq!((copied.len(), real.len(), copies_left), (0, 0, 0));
    }
}

#[gpui::test]
fn percentages_of_an_atom_refer_to_the_width_of_its_block(cx: &mut TestAppContext) {
    // (style of the atom, margin-box width in a block of 120px)
    let cases = [
        ("width:50%", 60.0),
        ("width:10px;margin:0 25% 0 10%", 52.0),
        ("width:10px;padding-left:20%", 34.0),
        ("width:300px;max-width:75%", 90.0),
        ("width:10px;min-width:calc(50% + 5px)", 65.0),
        ("width:150%", 180.0),
        // Shrink-to-fit beside a percentage margin: the words fill the block.
        ("margin-left:25%", 120.0),
    ];
    for (style, width) in cases {
        let page = format!(
            "<body style='margin:0'><div style='width:120px'>\
             x <span style='display:inline-block;{style}'>{WORDS}</span></div></body>"
        );
        let refits = refits(cx, &page);
        let (copied, real, copies_left) = refits.last().expect("the atom was not measured");
        assert_eq!(
            (copied.len(), real.len(), *copies_left),
            (1, 1, 0),
            "{style}"
        );
        let (c, r) = (copied[0], real[0]);
        assert!((r.1 - width).abs() < 0.01, "{style}: width {}", r.1);
        assert!(
            (c.1 - r.1).abs() < 0.01,
            "{style}: copy {} real {}",
            c.1,
            r.1
        );
        assert!((c.2 - r.2).abs() < 0.01, "{style}: height {} {}", c.2, r.2);
        assert!(
            (c.3 - r.3).abs() < 0.01,
            "{style}: baseline {} {}",
            c.3,
            r.3
        );
    }
}

#[gpui::test]
fn a_replaced_atom_keeps_its_ratio_under_a_percentage_limit(cx: &mut TestAppContext) {
    let image = "data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 \
                 width=%22400%22 height=%22200%22/>";
    let page = format!(
        "<body style='margin:0'><div style='width:120px'>x \
         <img src='{image}' style='max-width:50%;height:auto'></div></body>"
    );
    let refits = refits(cx, &page);
    let (_, real, _) = refits.last().expect("the atom was not measured");
    assert_eq!((real[0].1, real[0].2), (60.0, 30.0));
}
