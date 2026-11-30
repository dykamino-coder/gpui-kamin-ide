//! The element under the pointer along every axis the query must keep
//! (`gpui::Window::element_at`): composition order, transforms, clips and
//! radii, scroll nodes; inline fragments (`inline`); 3D planes, far
//! subtrees, the cursor and the frame cost (`frame`).
//!
//! The root flow builds no box for an undecorated `html` or `body`: over no
//! box the pointer goes to the document element (`Document::pointer_key`),
//! where Chrome names `body` inside the body's box. The expectations say
//! `html` there.

use super::tests::{View, frame, open};
use gpui::{Modifiers, TestAppContext, VisualTestContext, point, px};

mod cursor;
mod frame;
mod inline;
mod source;

const STYLE: &str = "<!doctype html><style>body{margin:0;line-height:20px} p,figure{margin:0} \
    a:hover,*:hover{outline-color:red}</style>";

/// The local name of the element `view` holds hovered.
fn held(view: &gpui::Entity<View>, vcx: &mut VisualTestContext) -> String {
    vcx.update(|_, cx| {
        let held = (view.read(cx).doc.state.values.element_states.hovered)
            .borrow()
            .clone();
        match held.and_then(|w| w.upgrade()).as_ref().map(|n| &n.data) {
            Some(markup5ever_rcdom::NodeData::Element { name, .. }) => name.local.to_string(),
            _ => "none".into(),
        }
    })
}

/// The hovered element after the pointer moves to (x, y).
fn at(view: &gpui::Entity<View>, vcx: &mut VisualTestContext, x: f32, y: f32) -> String {
    vcx.simulate_mouse_move(point(px(x), px(y)), None, Modifiers::default());
    frame(vcx);
    held(view, vcx)
}

/// Turn the wheel by `dy` pixels with the pointer at (x, y).
fn wheel(vcx: &mut VisualTestContext, x: f32, y: f32, dy: f32) {
    vcx.simulate_event(gpui::ScrollWheelEvent {
        position: point(px(x), px(y)),
        delta: gpui::ScrollDelta::Pixels(point(px(0.), px(-dy))),
        ..Default::default()
    });
    frame(vcx);
    frame(vcx);
}

fn page(body: &str) -> String {
    format!("{STYLE}{body}")
}

/// A later sibling with `z-index: -1` paints after the block in command
/// order but lies under it (CSS 2.1 Appendix E step 3): the block wins.
#[gpui::test]
fn a_later_negative_z_sibling_lies_under_an_earlier_block(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<section style='height:40px'>A</section>\
        <i style='position:absolute;z-index:-1;top:0;left:0;width:300px;height:100px;display:block'></i>",
        ),
    );
    frame(vcx);
    assert_eq!(
        at(&view, vcx, 10., 10.),
        "section",
        "the in-flow block above"
    );
    assert_eq!(
        at(&view, vcx, 10., 70.),
        "i",
        "the negative layer over the root"
    );
}

/// A box in a composition group (opacity) and its children are targets.
#[gpui::test]
fn a_box_in_a_composition_group_is_a_target(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<div style='opacity:.5'><b style='display:block;height:20px'>x</b></div>"),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 3., 10.), "b");
}

/// A rotated square misses at the corner of its bounding box.
#[gpui::test]
fn a_rotated_box_misses_outside_its_diamond(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<article style='display:block;margin:100px;width:100px;height:100px;transform:rotate(45deg)'></article>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 150., 85.), "article", "inside the diamond");
    assert_eq!(
        at(&view, vcx, 108., 108.),
        "html",
        "the corner of its bounds"
    );
}

/// Own radii and a rounded overflow clip cut the corner off.
#[gpui::test]
fn a_rounded_box_and_its_clip_miss_the_corner(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<figure style='width:100px;height:100px;border-radius:50px;overflow:hidden'>\
        <b style='display:block;height:100px'></b></figure>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 50., 50.), "b", "the middle");
    assert_eq!(at(&view, vcx, 5., 5.), "html", "the corner");
}

/// `clip-path` narrows the target, `mask` does not.
#[gpui::test]
fn clip_path_narrows_and_mask_does_not(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<figure style='width:100px;height:100px;clip-path:inset(0 50px 0 0)'></figure>\
        <aside style='width:100px;height:100px;mask-image:linear-gradient(transparent,transparent)'></aside>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 25., 50.), "figure", "inside the clip path");
    assert_eq!(at(&view, vcx, 75., 50.), "html", "outside the clip path");
    assert_eq!(at(&view, vcx, 75., 150.), "aside", "a mask does not narrow");
}

/// A scrolled inner scroller is hit at its new offset.
#[gpui::test]
fn a_scrolled_nested_box_is_hit_at_its_offset(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<div style='height:100px;overflow:auto'>\
        <p style='height:50px'>one</p><h2 style='margin:0;height:50px'>two</h2>\
        <h3 style='margin:0;height:200px'>three</h3></div>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 10., 10.), "p");
    wheel(vcx, 10., 10., 60.);
    assert_eq!(at(&view, vcx, 10., 11.), "h2", "scrolled by 60");
}

/// Fixed and sticky boxes stay under the pointer while the page scrolls.
#[gpui::test]
fn fixed_and_sticky_boxes_follow_their_node(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<b style='position:fixed;top:0;left:0;width:50px;height:50px;display:block'></b>\
        <div style='height:3000px'><h1 style='position:sticky;top:0;margin:0 0 0 100px;height:30px'>s</h1></div>",
        ),
    );
    frame(vcx);
    wheel(vcx, 200., 200., 500.);
    assert_eq!(at(&view, vcx, 10., 10.), "b", "fixed");
    assert_eq!(at(&view, vcx, 150., 10.), "h1", "sticky");
    assert_eq!(at(&view, vcx, 150., 100.), "div", "the scrolled flow");
}
