//! The element under the pointer across 3D planes and far subtrees, the
//! cursor it asks for, and what the query costs a frame: no hitbox per box,
//! no entry copied by a replay, one index per painted frame at most.

use super::*;

/// Of two planes of one 3D context the nearer wins; a back face with
/// `backface-visibility: hidden` lets the pointer through.
#[gpui::test]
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
    assert_eq!(at(&view, vcx, 50., 150.), "html", "a hidden back face");
}

/// Inside a 3D context the depth at the point decides, not the paint order:
/// a plane tilted through a flat one is in front of it on one side only.
#[gpui::test]
fn the_plane_deeper_at_the_point_loses_where_two_planes_cross(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<div style='transform-style:preserve-3d;position:relative;height:100px'>\
        <i style='position:absolute;display:block;width:200px;height:100px;background:#00f;transform:rotateY(30deg)'></i>\
        <b style='position:absolute;display:block;width:200px;height:100px;background:#0f0'></b></div>",
        ),
    );
    frame(vcx);
    // rotateY(30deg) about the centre (100, 50): the left half comes nearer.
    assert_eq!(at(&view, vcx, 40., 50.), "i", "the tilted plane in front");
    let got = at(&view, vcx, 160., 50.);
    let space = vcx.update(|_, cx| view.read(cx).doc.pointer_space());
    let trace = vcx.update(|window, _| window.hit_trace(point(px(160.), px(50.)), space));
    assert_eq!(got, "b", "the flat plane in front: {trace:#?}");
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
