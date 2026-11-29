//! The element under the pointer along every axis the query must keep
//! (`gpui::Window::element_at`): composition order, transforms in 2D and 3D,
//! clips and radii, scroll nodes, inline fragments in every writing mode,
//! and the frame cost a hover document pays for it (no hitbox per box).

use super::tests::{View, frame, open};
use gpui::{Modifiers, TestAppContext, VisualTestContext, point, px};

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

// The root flow builds no box for an undecorated `html` or `body`: over no
// box the pointer goes to the document element (`Document::pointer_key`),
// where Chrome names `body` inside the body's box. The expectations below
// say `html` there.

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

/// A positioned inline box with a higher `z-index` is above a later block.
#[gpui::test]
#[ignore = "pending: a positioned inline box records no entry of its own in its layer; the paragraph's entry names it at the paragraph's place"]
fn a_z_indexed_inline_box_is_above_a_lower_block(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<p><span style='position:relative;z-index:2'>bbbb</span></p>\
        <div style='margin-top:-20px;height:20px;position:relative;z-index:1'></div>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 3., 10.), "span");
}

/// A relatively positioned inline box is hit where it is drawn.
#[gpui::test]
#[ignore = "pending: the fragments of a moved inline box are taken from the line, without its shift"]
fn a_moved_inline_box_is_hit_where_it_lies(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<p><span style='position:relative;top:30px'>bbbb</span></p>"),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 3., 40.), "span");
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

/// Padding and border of an inline box reach beyond its line; an empty
/// inline box with a border is a target.
#[gpui::test]
#[ignore = "pending: inline fragments span the line box height, not the inline box's border box"]
fn an_inline_box_is_hit_by_its_border_box(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<p><span style='padding:10px 0;border:2px solid'>yyyy</span></p>\
        <div style='height:20px'></div>\
        <p><em style='border:5px solid;padding:0 10px'></em>&nbsp;</p>",
        ),
    );
    frame(vcx);
    assert_eq!(
        at(&view, vcx, 3., 26.),
        "span",
        "the padding below the line"
    );
    assert_eq!(
        at(&view, vcx, 15., 50.),
        "em",
        "an empty bordered inline box"
    );
}

/// Text overflowing its paragraph (nowrap) is hit over its ink.
#[gpui::test]
fn overflowing_text_is_hit_beyond_its_box(cx: &mut TestAppContext) {
    let text = "a".repeat(80);
    let (view, vcx) = open(
        cx,
        &page(&format!(
            "<div style='width:50px'><p style='white-space:nowrap'><a>{text}</a></p></div>"
        )),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 200., 10.), "a");
}

/// In vertical-rl the first line is the rightmost; its link is hit there.
#[gpui::test]
#[ignore = "pending: a vertical paragraph records no entry (neither its box nor its fragments)"]
fn a_vertical_inline_box_is_hit_on_its_line(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<p style='writing-mode:vertical-rl;height:200px'><a>link</a></p>"),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 390., 5.), "a", "over the link");
    assert_eq!(at(&view, vcx, 390., 190.), "p", "past the link");
}

/// In an rtl paragraph the text lies at the right.
#[gpui::test]
fn an_rtl_inline_box_is_hit_where_it_is_drawn(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, &page("<p dir=rtl><a>link</a></p>"));
    frame(vcx);
    assert_eq!(at(&view, vcx, 397., 10.), "a", "the right end");
    assert_eq!(at(&view, vcx, 3., 10.), "p", "the empty left");
}

/// Of two planes of one 3D context the nearer wins; a back face with
/// `backface-visibility: hidden` lets the pointer through.
#[gpui::test]
#[ignore = "pending: the entries of 3D planes are not found (no candidate at the plane)"]
fn the_nearer_plane_wins_and_a_hidden_back_face_is_no_target(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<div style='transform-style:preserve-3d;position:relative;height:100px'>\
        <i style='position:absolute;display:block;width:100px;height:100px;transform:translateZ(10px)'></i>\
        <b style='position:absolute;display:block;width:100px;height:100px;transform:translateZ(-10px)'></b></div>\
        <em style='display:block;width:100px;height:100px;transform:rotateY(180deg);backface-visibility:hidden'></em>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 50., 50.), "i", "the nearer plane");
    assert_eq!(at(&view, vcx, 50., 150.), "body", "a hidden back face");
}

/// A subtree culled far from the scrollport is a target once scrolled in.
#[gpui::test]
fn a_far_subtree_scrolled_in_is_a_target(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<div style='height:200px;overflow:auto'>\
        <div style='height:20000px'><p>top</p></div><h1 style='margin:0;height:300px'>far</h1></div>",
        ),
    );
    frame(vcx);
    wheel(vcx, 10., 10., 20000.);
    assert_eq!(at(&view, vcx, 10., 150.), "h1");
}

/// A document whose selectors read `:hover` inserts no hitbox per box: its
/// frame has as many hitboxes as the same document without `:hover`.
#[gpui::test]
fn a_hover_document_inserts_no_hitbox_per_box(cx: &mut TestAppContext) {
    let body = "<div><p>a</p><p>b <b>c</b></p><section><i>d</i></section></div>".repeat(20);
    let plain = format!("<!doctype html><style>body{{margin:0}}</style>{body}");
    let hover =
        format!("<!doctype html><style>body{{margin:0}} b:hover{{color:red}}</style>{body}");
    let count = |cx: &mut TestAppContext, html: &str| {
        let (_, vcx) = open(cx, html);
        frame(vcx);
        vcx.simulate_mouse_move(point(px(3.), px(3.)), None, Modifiers::default());
        frame(vcx);
        vcx.update(|window, _| window.rendered_hitbox_count())
    };
    let (plain, hover) = (count(cx, &plain), count(cx, &hover));
    assert_eq!(hover, plain, "hitboxes with :hover against without");
}

/// A frame that replays the document copies no hit entry, and the queries
/// of a frame share its index: a hover that repaints a background builds
/// at most one per frame it paints.
#[gpui::test]
fn a_replayed_frame_copies_no_hit_entry_and_keeps_the_index(cx: &mut TestAppContext) {
    let body = "<p class=h>row</p>".repeat(30);
    let (view, vcx) = open(
        cx,
        &page(&format!(
            "<style>.h:hover{{background:green}}</style>{body}"
        )),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 3., 10.), "p");
    let before = gpui::hit_counters::snapshot();
    for y in [30., 50., 70., 90.] {
        assert_eq!(at(&view, vcx, 3., y), "p");
    }
    frame(vcx);
    let after = gpui::hit_counters::snapshot();
    assert_eq!(after.copied - before.copied, 0, "entries copied by replays");
    assert!(
        after.index_builds - before.index_builds <= 5,
        "index builds over five frames"
    );
    assert!(after.queries > before.queries, "the moves queried");
}

/// The cursor is the computed `cursor` of the target: inherited from an
/// ancestor, and the I-beam over text with `auto`.
#[gpui::test]
fn the_cursor_is_the_targets_style(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<div style='cursor:pointer;height:40px'><span>t</span></div><p>text</p>"),
    );
    frame(vcx);
    at(&view, vcx, 30., 10.);
    let cursor = vcx.update(|window, _| window.rendered_cursor_style());
    assert_eq!(
        cursor,
        Some(gpui::CursorStyle::PointingHand),
        "inherited pointer"
    );
    at(&view, vcx, 3., 50.);
    let cursor = vcx.update(|window, _| window.rendered_cursor_style());
    assert_eq!(cursor, Some(gpui::CursorStyle::IBeam), "auto over text");
}
