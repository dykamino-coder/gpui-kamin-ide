//! Root interest and layout reuse on a long document.

use super::*;

#[gpui::test]
fn long_root_replays_to_the_edge_then_only_refills_nearby_blocks(cx: &mut TestAppContext) {
    let html = rows(&fixed_box()).replace("height:20px", "height:80px");
    let mut app = cx.clone();
    let (view, vcx) = open(&mut app, &html);
    frame(vcx);
    let initial = frames(&view, vcx);
    for _ in 0..60 {
        wheel_by(vcx, -120.);
        frame(vcx);
    }
    let root = root(&view, vcx);
    assert_eq!(root.offset().y, px(-7200.));
    assert_eq!(frames(&view, vcx).0, initial.0);
    assert_same(
        "wheel",
        &painted(vcx),
        &fresh_quads(cx, &html, root.offset()),
    );
    root.set_offset(point(px(0.), px(-10_000.)));
    frame(vcx);
    assert_eq!(frames(&view, vcx).0, initial.0 + 1);
    let kept = vcx.update(|_, cx| view.read(cx).document.scroll_leaves());
    assert!(kept >= 100, "only {kept} distant blocks reused");
    assert_same(
        "refill",
        &painted(vcx),
        &fresh_quads(cx, &html, root.offset()),
    );
}
