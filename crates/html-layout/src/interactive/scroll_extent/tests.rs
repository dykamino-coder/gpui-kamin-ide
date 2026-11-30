//! Tests: the range of a scrollport comes from its layout's scrollable overflow rectangle,
//! physical, a reversed axis reaching what lies past its start side, and a frame
//! begun again keeps nothing of its last prepaint.
use super::*;
use crate::layout::table::anon::anon_element;
use crate::style::computed::BoxStyle;
use gpui::{ScrollHandle, point};

fn scroller(rtl: bool, vcx: crate::values::ValueCx<'_>) -> (Element, BoxStyle) {
    let mut root = anon_element("div", vec![]);
    root.node_id = 7;
    let mut computed = Computed::default();
    computed.apply_one("overflow", "scroll", vcx);
    // No gutter: the scrollport is the padding box.
    computed.apply_one("scrollbar-width", "none", vcx);
    let mut c = BoxStyle::from(computed);
    c.self_node = 7;
    if rtl {
        c.inh.writing.rtl = Some(true);
    }
    (root, c)
}
fn range(rtl: bool, overflow: Bounds<Pixels>) -> [f32; 2] {
    let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
    let (root, c) = scroller(rtl, doc.values());
    let frame = Frame::default();
    frame.set_handle(ScrollHandle::default(), 1.0);
    frame.begin(Some(&root));
    classic::model(Some(&frame), &root, &c);
    frame.marker.push(());
    let bounds = Bounds::new(point(px(120.0), px(30.0)), size(px(100.0), px(50.0)));
    frame.settle(
        &root,
        &c,
        &ScrollHandle::default(),
        bounds,
        Some(overflow),
        bounds.origin,
        doc.values(),
    );
    frame.range()
}

#[test]
fn the_range_is_the_layout_overflow_past_the_scrollport() {
    let inside = Bounds::new(point(px(0.0), px(0.0)), size(px(100.0), px(50.0)));
    assert_eq!(range(false, inside), [0.0; 2]);
    let past = Bounds::new(point(px(0.0), px(0.0)), size(px(160.0), px(250.0)));
    assert_eq!(range(false, past), [60.0, 200.0]);
}

#[test]
fn a_reversed_axis_reaches_the_overflow_past_its_start_side() {
    // Right-to-left content scrolls from the right padding edge leftwards:
    // layout's rectangle is physical, so its far end is the overflow past
    // the left edge, and what lies past the right edge is unreachable.
    let left = Bounds::new(point(px(-30.0), px(0.0)), size(px(130.0), px(50.0)));
    assert_eq!(range(true, left), [30.0, 0.0]);
    let right = Bounds::new(point(px(0.0), px(0.0)), size(px(130.0), px(50.0)));
    assert_eq!(range(true, right), [0.0, 0.0]);
}

#[test]
fn a_frame_begun_again_forgets_its_snap_areas() {
    let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
    let (root, _) = scroller(false, doc.values());
    let frame = Frame::default();
    let begun = frame.begin(Some(&root)).expect("tree has an extent owner");
    begun.snaps.push((
        8,
        snap::Area {
            rect: [0.0; 4],
            snap: Default::default(),
            vertical: false,
            reverse: [false; 2],
        },
    ));
    assert_eq!(frame.snaps.borrow().len(), 1);
    frame.begin(Some(&root));
    assert!(frame.snaps.borrow().is_empty());
}
