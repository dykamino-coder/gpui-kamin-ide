//! A walk refreshes the same query. Typing creates a new one.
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
fn retry_keeps_the_chosen_row_until_results_change() {
    let mut s = SearchOverlays::default();
    s.toggle_find();
    s.begin_find("alpha");
    s.fif_results = vec![hit("a"), hit("b")];
    s.fif_active = 1;
    s.fif_busy = false;
    let old = s.fif_gen;
    s.walked = Some(9);
    s.pending_walk = Some(9);
    assert_eq!(s.retry_after_walk(), Some(("alpha".into(), 9)));
    assert!(!s.can_activate_find(old));
    assert!(!s.can_activate_find(s.fif_gen));
    assert_eq!(s.fif_results.len(), 2);
    assert_eq!(s.fif_active, 1);
    let refreshed = s.fif_gen;
    s.install_hits(vec![hit("a"), hit("b")]);
    assert!(s.can_activate_find(refreshed));
    assert_eq!(s.fif_active, 1);
    s.index_walked(9, true);
    assert_eq!(s.retry_after_walk(), Some(("alpha".into(), 9)));
    let while_busy = s.fif_gen;
    s.install_hits(vec![hit("new")]);
    assert!(!s.can_activate_find(while_busy));
    assert_eq!(s.fif_active, 0);
    s.begin_find("beta");
    assert_eq!(s.fif_active, 0);
    assert!(s.fif_results.is_empty());
    assert!(!s.accepts_find(old));
}

#[test]
fn recovery_supersedes_busy_search_and_ignores_closed_or_short_queries() {
    let mut s = SearchOverlays::default();
    s.toggle_find();
    for q in ["", "a", "needle"] {
        s.begin_find(q);
        let old = s.fif_gen;
        s.index_walked(13, true);
        let retry = s.retry_after_walk();
        if q == "needle" {
            assert_eq!(retry, Some((q.to_owned(), 13)));
            assert!(!s.accepts_find(old));
        } else {
            assert!(retry.is_none());
        }
    }
    s.close_find();
    s.index_walked(13, true);
    assert!(s.retry_after_walk().is_none());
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
