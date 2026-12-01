//! The journal names why a build leaves blocks of the root flow unrecorded
//! (`ReuseStats::refused`, the `blocks` field): a float at the start of the
//! flow leaves it no block of its own element to record.

use super::super::tests::{frame, open};
use super::text_rows;
use gpui::TestAppContext;

#[gpui::test]
fn a_build_counts_why_a_flow_with_a_float_records_no_block(cx: &mut TestAppContext) {
    let float = "<div style='float:left;width:10px;height:10px'></div>";
    let page = text_rows("").replace(
        "<body style='margin:0'>",
        &format!("<body style='margin:0'>{float}"),
    );
    let (view, cx) = open(cx, &page);
    frame(cx);
    let edited = page.replace("row 599 ", "row edited ");
    cx.update(|_, cx| view.update(cx, |v, _| v.doc.update(&edited, "").unwrap()));
    let before = cx.update(|_, cx| view.read(cx).doc.block_counts());
    frame(cx);
    let after = cx.update(|_, cx| view.read(cx).doc.block_counts());
    let moved = |name: &str| {
        let at = |c: &[(&str, u64)]| c.iter().find(|(n, _)| *n == name).map_or(0, |(_, v)| *v);
        at(&after) - at(&before)
    };
    // The flow with the float holds its rows in anonymous boxes: no block
    // of the flow is an element of its own to record.
    assert!(moved("refused_anonymous") >= 1, "{after:?}");
    assert_eq!(moved("tracked"), 0, "{after:?}");
}
