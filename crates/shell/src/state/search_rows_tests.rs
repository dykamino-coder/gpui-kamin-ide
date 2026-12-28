//! The chosen row stays while the rows are the same.
use super::SearchOverlays;
use crate::ui::find_in_files::TextHit;

fn hit(name: &str) -> TextHit {
    TextHit {
        abs: name.into(),
        rel: name.into(),
        snippet: "alpha".into(),
        line: 1,
        match_start: 0,
        match_end: 5,
    }
}

#[test]
fn the_chosen_row_stays_until_the_results_or_the_query_change() {
    let mut s = SearchOverlays::default();
    s.toggle_find();
    s.begin_find("alpha");
    s.install_hits(vec![hit("a"), hit("b")]);
    s.fif_active = 1;
    let shown = s.fif_gen;
    s.install_hits(vec![hit("a"), hit("b")]);
    assert!(s.can_activate_find(shown));
    assert_eq!(s.fif_active, 1);
    assert_eq!(s.find_again(), Some("alpha".into()));
    assert!(!s.can_activate_find(shown));
    assert_eq!((s.fif_active, s.fif_results.len()), (1, 2));
    s.install_hits(vec![hit("a"), hit("b")]);
    let shown = s.fif_gen;
    assert!(s.can_activate_find(shown));
    s.install_hits(vec![hit("new")]);
    assert!(!s.can_activate_find(shown));
    assert_eq!(s.fif_active, 0);
    s.begin_find("beta");
    assert!(s.fif_results.is_empty());
    s.begin_find("b");
    assert_eq!(s.find_again(), None);
    s.begin_find("beta");
    s.close_find();
    assert_eq!(s.find_again(), None);
}

#[test]
fn quick_open_selection_survives_identical_rows_only() {
    let mut s = SearchOverlays::default();
    let file = |name: &str| crate::ui::quick_open::FileHit {
        abs: name.into(),
        rel: name.into(),
    };
    s.install_files(vec![file("a"), file("b")]);
    s.qo_active = 1;
    let old = s.qo_gen;
    s.install_files(vec![file("a"), file("b")]);
    assert_eq!(s.qo_active, 1);
    assert_eq!(s.qo_gen, old);
    s.install_files(vec![file("new")]);
    assert_eq!(s.qo_active, 0);
    assert_ne!(s.qo_gen, old);
}
