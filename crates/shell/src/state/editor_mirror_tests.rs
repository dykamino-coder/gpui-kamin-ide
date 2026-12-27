//! The mirror owns its scroll state. Only the changed span crosses as text.
use super::*;
use gpui_component::input::Rope;

#[test]
fn mirror_delta_respects_utf8_chunk_and_overlap_boundaries() {
    for (old, new) in [
        ("é", "ê"),
        ("ё", "щ"),
        ("😃!", "😎!"),
        ("aba", "ababa"),
        ("aaa", "a"),
        ("a", ""),
        ("", "a"),
        ("\r\n", "\n"),
        ("x\r\na", "x\nb"),
    ] {
        let mut text = old.to_string();
        let (range, changed) =
            super::super::replacement(&Rope::from(old), &Rope::from(new)).unwrap();
        text.replace_range(range, &changed);
        assert_eq!(text, new);
    }
    let source = "a".repeat(1_000_000);
    let mut updated = source.clone();
    updated.replace_range(500_000..500_001, "x");
    let (range, changed) =
        super::super::replacement(&Rope::from(source.as_str()), &Rope::from(updated.as_str()))
            .unwrap();
    assert_eq!(range, 500_000..500_001);
    assert_eq!(changed, "x");
}

#[gpui::test]
fn mirror_scroll_survives_local_utf8_edits(cx: &mut TestAppContext) {
    let cx = window(cx);
    let mut t = tab("a.rs", "abc 💙\r\ndef", cx);
    let off = gpui::point(gpui::px(0.), gpui::px(-20.));
    for next in [
        "abc 💛\r\ndef",
        "abc 💛\r\nzdef",
        "abc\r\nzdef",
        "abc\nzdef",
        "abc\r\nzdef",
        "abc\rZ\nzdef",
    ] {
        cx.update(|w, cx| {
            t.minimap.read(cx).scroll_handle.set_offset(off);
            t.input.update(cx, |st, cx| st.set_value(next, w, cx));
            t.minimap_stale = true;
            sync_mirror(&mut t, w, cx);
            assert_eq!(t.minimap.read(cx).scroll_handle.offset(), off);
        });
        assert_eq!(text(&t.minimap, cx), text(&t.input, cx));
    }
}

#[gpui::test]
fn editor_perf_mirror(cx: &mut TestAppContext) {
    let cx = window(cx);
    let mut t = tab("before.rs", &("x".repeat(99) + "\n").repeat(1000), cx);
    let mut elapsed = std::time::Duration::ZERO;
    for i in 0..5 {
        cx.update(|window, cx| {
            t.input.update(cx, |st, cx| {
                st.set_selected_range(50000 + i..50001 + i, cx);
                st.replace("z", window, cx);
            });
            t.minimap_stale = true;
            let start = std::time::Instant::now();
            sync_mirror(&mut t, window, cx);
            elapsed += start.elapsed();
        });
    }
    assert_eq!(&text(&t.minimap, cx)[50000..50005], "zzzzz");
    eprintln!("editor perf mirror 5 edits {elapsed:?}");
}
