//! Tests of `layout::reuse::replay::slot` that build a kamin-html document or render.

use gpui::{point, px, size};

#[test]
fn a_refused_replay_names_the_input_that_differed() {
    let _reader = crate::why::test_reader();
    crate::why::take();
    let input = |w| (point(px(0.), px(10.)), size(px(w), px(20.)));
    super::note_input(
        ("content", 0x2a, "size"),
        input(100.),
        input(80.),
        (true, false, 1),
    );
    let journal = crate::why::take().journal;
    let cause = journal
        .causes
        .iter()
        .find(|c| c.code == "layout_retry.replay_input")
        .expect("no replay input in the journal");
    let detail = format!("{cause:?}");
    assert!(detail.contains("content 2a size"), "{detail}");
    assert!(detail.contains("hover boxes 1"), "{detail}");
}
