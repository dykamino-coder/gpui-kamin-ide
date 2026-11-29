//! The default scrollbar theme paints its track and the corner opaque
//! #FCFCFC, as Chrome's Fluent theme does on Windows (measured: 15px
//! lanes of 252, 252, 252 over a red background); an author
//! `scrollbar-color` paints its own track.

use super::auto_margin_center_tests::rects;
use gpui::TestAppContext;

fn scroller(style: &str) -> String {
    format!(
        "<div style='overflow:scroll;width:100px;height:60px;background:#123456{style}'>\
         <div style='width:300px;height:300px'></div></div>"
    )
}

#[gpui::test]
fn the_default_scrollbar_track_and_corner_are_painted(cx: &mut TestAppContext) {
    let page = scroller("");
    let lanes = rects(cx, "track-default-lane", &page, 0xfcfcfc);
    // The vertical lane down the right edge, the horizontal lane along the
    // bottom and the corner where they meet.
    let covers = |x: f32, y: f32| {
        lanes
            .iter()
            .any(|r| x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3])
    };
    assert!(
        covers(95.0, 40.0) && covers(70.0, 55.0) && covers(95.0, 55.0),
        "{lanes:?}"
    );
}

#[gpui::test]
fn an_author_scrollbar_color_paints_its_track(cx: &mut TestAppContext) {
    let page = scroller(";scrollbar-color:#ff0000 #00ff00");
    let track = rects(cx, "track-author", &page, 0x00ff00);
    assert!(!track.is_empty(), "the classic theme lost its track");
}
