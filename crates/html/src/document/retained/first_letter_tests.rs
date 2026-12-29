//! A retained document must use the letter of the current source and style.

use super::box_repaint_tests::{fresh, quads};
use super::reuse_tests::update;
use super::tests::{frame, open, open_document};
use gpui::{Modifiers, TestAppContext, point, px};
use std::time::Duration;

#[gpui::test]
fn pointer_restyles_the_inner_letter_and_restores_it(cx: &mut TestAppContext) {
    let html = "<!doctype html><style>body,p{margin:0}p{height:60px}p:first-letter{background:red}p:hover::first-letter{background:lime}</style><p><b>Abc</b></p>";
    let green = fresh(cx, &html.replace("p:hover::", "p::"));
    let (view, ctx) = open(cx, html);
    let move_to = |ctx: &mut gpui::VisualTestContext, y: f32| {
        ctx.simulate_mouse_move(point(px(5.), px(y)), None, Modifiers::default());
        frame(ctx);
    };
    frame(ctx);
    move_to(ctx, 300.);
    let red = quads(ctx);
    assert_ne!(red, green);
    move_to(ctx, 5.);
    assert!(ctx.update(|_, app| {
        view.read(app)
            .doc
            .state
            .values
            .element_states
            .hovered
            .borrow()
            .is_some()
    }));
    assert_eq!(quads(ctx), green);
    move_to(ctx, 300.);
    assert_eq!(quads(ctx), red);
}

#[gpui::test]
fn editing_the_first_text_replaces_a_cached_letter(cx: &mut TestAppContext) {
    let page = |s: &str| {
        format!(
            "<!doctype html><style>p:first-letter{{font-size:30px;background:lime}}</style><p><i>{s}</i>tail</p>"
        )
    };
    let a = page("A");
    let b = page("“É!”");
    let expected = fresh(cx, &b);
    let (view, ctx) = open(cx, &a);
    frame(ctx);
    frame(ctx);
    let first = quads(ctx);
    assert_ne!(first, expected);
    update(&view, ctx, &b);
    assert_eq!(quads(ctx), expected);
    update(&view, ctx, &a);
    assert_eq!(quads(ctx), first);
}

#[gpui::test]
fn seeking_a_letter_animation_rebuilds_its_box(cx: &mut TestAppContext) {
    let html = "<!doctype html><style>@keyframes k{from{font-size:16px}to{font-size:48px}}p:first-letter{background:lime;animation:k 1s linear infinite}</style><p><i>Abc</i></p>";
    let doc = crate::Document::builder(html, "").build().unwrap();
    doc.set_animation_elapsed(Some(Duration::from_millis(250)));
    let (view, ctx) = open_document(cx, doc);
    frame(ctx);
    frame(ctx);
    let first = quads(ctx);
    let seek = |ctx: &mut gpui::VisualTestContext, ms: u64| {
        ctx.update(|_, app| {
            view.read(app)
                .doc
                .set_animation_elapsed(Some(Duration::from_millis(ms)))
        });
        frame(ctx);
        quads(ctx)
    };
    assert_ne!(seek(ctx, 750), first);
    assert_eq!(seek(ctx, 250), first);
}
