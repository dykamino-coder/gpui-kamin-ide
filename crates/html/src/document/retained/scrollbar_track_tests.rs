//! The default scrollbar theme paints no track and no corner: the box's own
//! background shows under the thumb. This is a product decision and differs
//! on purpose from Chrome, which paints them opaque #FCFCFC on Windows. An
//! author `scrollbar-color` keeps its track.

use super::auto_margin_center_tests::rects;
use gpui::TestAppContext;

fn scroller(style: &str) -> String {
    format!(
        "<div style='overflow:scroll;width:100px;height:60px;background:#123456{style}'>\
         <div style='width:300px;height:300px'></div></div>"
    )
}

#[gpui::test]
fn the_default_scrollbar_track_is_transparent(cx: &mut TestAppContext) {
    let page = scroller("");
    assert!(!rects(cx, "track-default", &page, 0x123456).is_empty());
    for lane in [0xf8f8f8, 0xfcfcfc] {
        let track = rects(cx, &format!("track-default-lane-{lane:x}"), &page, lane);
        assert!(track.is_empty(), "{lane:x}: {track:?}");
    }
}

#[gpui::test]
fn an_author_scrollbar_color_paints_its_track(cx: &mut TestAppContext) {
    let page = scroller(";scrollbar-color:#ff0000 #00ff00");
    let track = rects(cx, "track-author", &page, 0x00ff00);
    assert!(!track.is_empty(), "the classic theme lost its track");
}
