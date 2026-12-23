//! A margin that collapses through its parents follows the width of the
//! window: the prepared list of a grandparent holds the collapsed value.

use super::super::{frame, open};
use gpui::TestAppContext;

#[gpui::test]
fn a_collapsed_margin_follows_the_window_width(cx: &mut TestAppContext) {
    // Without a query container, `cqw` is a hundredth of the window's width.
    for unit in ["vw", "cqw"] {
        for parents in ["", "<div>", "<div><div>"] {
            let page = format!(
                "{parents}<div style='margin-top:10{unit}'><div style='background:red;height:9px'>"
            );
            let (view, cx) = open(cx, &page);
            for width in [400., 1200., 100.] {
                cx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = width));
                frame(cx);
                let red = cx.update(|window, _| {
                    let last = window.painted_quads().into_iter().last().unwrap();
                    f32::from(last.bounds.origin.y.0) / window.scale_factor()
                });
                assert_eq!(red, width / 10., "{page} at {width}");
            }
        }
    }
}
