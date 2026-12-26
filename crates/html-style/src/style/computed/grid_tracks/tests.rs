//! Tracks whose length waits for the font or the viewport.

use super::*;
use crate::values::DocumentValues;

/// The lists after the steps of the font (10px) and the viewport (200x100).
fn resolved(key: &str, value: &str) -> Vec<TrackSize> {
    let doc = DocumentValues::detached(crate::style::css::Media::default());
    let vcx = doc.values();
    let mut style = Computed::default();
    style.apply_one("font-size", "10px", vcx);
    style.apply_one(key, value, vcx);
    let waits = style.reset_grid.tracks().any(|t| t.waits(&|_| true));
    assert!(waits, "{value} waits for no base");
    style.resolve_em(16.0, vcx);
    style.resolve_viewport((200.0, 100.0), vcx);
    let grid = &style.reset_grid;
    let explicit = grid.grid_tracks.iter().chain(&grid.grid_rows).flatten();
    let single = grid.grid_auto_cols.iter().chain(&grid.grid_auto_rows);
    let lists = grid.grid_auto_cols_list.iter();
    let lists = lists.chain(&grid.grid_auto_rows_list);
    if grid.grid_auto_cols_list.is_empty() && grid.grid_auto_rows_list.is_empty() {
        explicit.chain(single).cloned().collect()
    } else {
        lists.cloned().collect()
    }
}

#[test]
fn a_length_of_the_font_or_the_viewport_keeps_its_list() {
    use Track::*;
    use TrackSize::{MinMax, Single};
    for (key, value, tracks) in [
        (
            "grid-template-columns",
            "8vw auto 8vw",
            vec![Single(Px(16.0)), Single(Auto), Single(Px(16.0))],
        ),
        (
            "grid-template-rows",
            "minmax(50vh, 1fr) 2em",
            vec![MinMax(Px(50.0), Fr(1.0)), Single(Px(20.0))],
        ),
        (
            "grid-template-columns",
            "calc(1em + 5vw) 1fr",
            vec![Single(Px(20.0)), Single(Fr(1.0))],
        ),
        (
            "grid-template-columns",
            "fit-content(10vw) fit-content(2em)",
            vec![MinMax(Auto, FitPx(20.0)), MinMax(Auto, FitPx(20.0))],
        ),
        ("grid-auto-rows", "2em", vec![Single(Px(20.0))]),
        (
            "grid-auto-columns",
            "10vw 3em",
            vec![Single(Px(20.0)), Single(Px(30.0))],
        ),
        (
            "grid-template-columns",
            "calc(5vw - 20px) 1fr",
            vec![Single(Px(0.0)), Single(Fr(1.0))],
        ),
    ] {
        assert_eq!(resolved(key, value), tracks, "{key}: {value}");
    }
}

#[test]
fn a_repetition_of_such_a_track_goes_to_layout() {
    for (value, min) in [
        ("repeat(auto-fill, minmax(5em, 1fr))", 50.0),
        ("repeat(auto-fit, minmax(20vw, 1fr))", 40.0),
    ] {
        let list = resolved("grid-template-columns", value);
        let [TrackSize::AutoRepeat { tracks, .. }] = &list[..] else {
            panic!("{value}: {list:?}");
        };
        let track = TrackSize::MinMax(Track::Px(min), Track::Fr(1.0));
        assert_eq!(tracks, &[track], "{value}");
    }
}

#[test]
fn a_percentage_beside_a_length_stays_for_layout() {
    let list = resolved("grid-template-columns", "calc(100% - 10vw) 1fr");
    assert!(matches!(
        list[0],
        TrackSize::Single(Track::Len(Len::Calc(_)))
    ));
}
