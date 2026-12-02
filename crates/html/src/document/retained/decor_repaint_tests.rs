//! A paint-only change of a link's text decoration (`layer_write::decor`):
//! its kept paragraph takes the new decorated runs and its decoration runs
//! in the scene layer are recorded again, without a build of the frame, on a
//! flat line and on a line painted by words; the frame equals a fresh
//! document's. A decoration that reaches other text (a child element) builds
//! the frame.

use super::box_repaint_tests::{first_difference, frames, quads};
use super::reuse_tests::{settled, update};
use gpui::{Modifiers, TestAppContext, point, px};

#[path = "decor_scroll_tests.rs"]
mod scroll;

#[path = "decor_background_tests.rs"]
mod background;

#[cfg(feature = "heap-report")]
#[path = "decor_heap_tests.rs"]
mod heap;

const STYLE: &str = "html,body{margin:0;color:#000;background:#fff}p{margin:0 0 4px;width:300px}\
     a{color:#00c;text-decoration:none}a[data-edit]{text-decoration:underline}\
     a[data-edit=\"2\"]{text-decoration:underline overline #c00}\
     .j{text-align:justify}.r{direction:rtl}.s{text-shadow:1px 1px 2px #777}\
     .e{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}";

/// Paragraphs with links; the link of the third paragraph takes `edit`, its
/// contents `inner`; `class` is the class of every paragraph.
fn page(edit: &str, inner: &str, class: &str) -> String {
    let text = "alpha beta gamma delta epsilon zeta eta theta iota kappa ";
    let rows: String = (0..12)
        .map(|i| {
            let attr = if i == 3 { edit } else { "" };
            let inner = if i == 3 { inner } else { "link text" };
            format!(
                "<p class='{class}'>{i} {text}<a href='#{i}'{attr}>{inner}</a> {text}{text}</p>"
            )
        })
        .collect();
    format!("<!doctype html><html><head><style>{STYLE}</style></head><body>{rows}</body></html>")
}

/// For each step, whether the frame replayed (no build), the scene after it
/// and a fresh document's scene, from a settled frame of `page("")`; a step
/// that built the frame panics with the journal's causes unless `builds`.
fn edits(
    cx: &mut TestAppContext,
    steps: &[&str],
    inner: &str,
    class: &str,
    builds: bool,
) -> Vec<(bool, Vec<String>, Vec<String>)> {
    let (_one, _sub) = crate::why::test_reader();
    let page = |edit: &str| page(edit, inner, class);
    let (view, vcx) = settled(cx, &page(""), &page(" data-x"));
    update(&view, vcx, &page(""));
    update(&view, vcx, &page(""));
    let mut out = Vec::new();
    for step in steps {
        let before = frames(&view, vcx);
        crate::why::take();
        update(&view, vcx, &page(step));
        let after = frames(&view, vcx);
        let replayed = after == (before.0, before.1 + 1);
        // The journal names the refusal of a step that built the frame.
        let causes: Vec<_> = crate::why::take()
            .journal
            .causes
            .into_iter()
            .map(|c| format!("{c:?}"))
            .collect();
        assert!(
            replayed || builds,
            "step {step:?} built the frame: {causes:?}"
        );
        out.push((replayed, scroll::sequence(vcx)));
    }
    out.into_iter()
        .zip(steps)
        .map(|((replayed, scene), step)| {
            let (_, fresh) = super::tests::open(cx, &page(step));
            super::tests::frame(fresh);
            (replayed, scene, scroll::sequence(fresh))
        })
        .collect()
}

const STEPS: [&str; 4] = [" data-edit", " data-edit=\"2\"", " data-edit", ""];

#[gpui::test]
fn a_link_decoration_on_a_flat_line_is_recorded_without_a_build(cx: &mut TestAppContext) {
    let before = crate::paint_path::read();
    for (i, (replayed, scene, fresh)) in edits(cx, &STEPS, "link text", "", false)
        .into_iter()
        .enumerate()
    {
        assert_eq!(
            first_difference(&scene, &fresh),
            None,
            "step {:?}",
            STEPS[i]
        );
        assert!(replayed, "step {:?} built the frame", STEPS[i]);
    }
    let at = crate::paint_path::NAMES
        .iter()
        .position(|n| *n == "decorations")
        .unwrap();
    assert!(crate::paint_path::read()[at] > before[at]);
}

#[gpui::test]
fn a_link_decoration_on_a_justified_line_is_recorded_without_a_build(cx: &mut TestAppContext) {
    for (i, (replayed, scene, fresh)) in edits(cx, &STEPS, "link text", "j", false)
        .into_iter()
        .enumerate()
    {
        assert_eq!(
            first_difference(&scene, &fresh),
            None,
            "step {:?}",
            STEPS[i]
        );
        assert!(replayed, "step {:?} built the frame", STEPS[i]);
    }
}

#[gpui::test]
fn a_decoration_over_inline_child_elements_is_recorded_without_a_build(cx: &mut TestAppContext) {
    let inner = "<b>link</b> te<code>x</code>t";
    for (i, (replayed, scene, fresh)) in edits(cx, &STEPS, inner, "", false).into_iter().enumerate()
    {
        assert_eq!(
            first_difference(&scene, &fresh),
            None,
            "step {:?}",
            STEPS[i]
        );
        assert!(replayed, "step {:?} built the frame", STEPS[i]);
    }
}

#[gpui::test]
fn a_decoration_over_an_inline_block_builds_the_frame(cx: &mut TestAppContext) {
    let inner = "link <span style='display:inline-block'>text</span>";
    for (replayed, scene, fresh) in edits(cx, &STEPS[..2], inner, "", true) {
        assert_eq!(first_difference(&scene, &fresh), None);
        assert!(
            !replayed,
            "an inline block's text is another formatting context"
        );
    }
}
/// The pointer that enters, then leaves, a link whose `:hover` underlines it:
/// the restyle takes the decoration path (`paint_path.decorations`), and
/// each frame equals a fresh document's under the same pointer. A layer whose
/// copy of the paragraph carries no decoration runs refuses them (journal
/// `refused_by_layer`): that frame is built.
#[gpui::test]
fn a_hover_underline_takes_the_decoration_path(cx: &mut TestAppContext) {
    use super::tests::{frame, open};
    let html = "<!doctype html><html><head><style>html,body{margin:0;color:#000;background:#fff}\
         p{margin:0;width:300px;font:16px/20px sans-serif}a{color:#00c;text-decoration:none}\
         a:hover{text-decoration:underline}</style></head>\
         <body><p><a href='#'>link text</a> and the rest of the line</p><p>more text</p></body></html>";
    let steps = [point(px(10.), px(10.)), point(px(10.), px(300.))];
    let fresh: Vec<_> = steps
        .iter()
        .map(|pointer| {
            let (_, fresh) = open(cx, html);
            fresh.simulate_mouse_move(*pointer, None, Modifiers::default());
            frame(fresh);
            frame(fresh);
            quads(fresh)
        })
        .collect();
    let (view, vcx) = settled(cx, html, &html.replace("more", "other"));
    update(&view, vcx, html);
    update(&view, vcx, html);
    let at = crate::paint_path::NAMES
        .iter()
        .position(|n| *n == "decorations")
        .unwrap();
    let (_one, _sub) = crate::why::test_reader();
    for (pointer, fresh) in steps.into_iter().zip(fresh) {
        crate::why::take();
        let before = crate::paint_path::read()[at];
        vcx.simulate_mouse_move(pointer, None, Modifiers::default());
        frame(vcx);
        frame(vcx);
        assert_eq!(
            first_difference(&quads(vcx), &fresh),
            None,
            "pointer {pointer:?}"
        );
        let causes: Vec<_> = crate::why::take()
            .journal
            .causes
            .into_iter()
            .map(|c| format!("{}: {}", c.code, c.detail))
            .collect();
        assert!(
            crate::paint_path::read()[at] > before,
            "pointer {pointer:?}: no decoration path: {causes:?}"
        );
    }
}
