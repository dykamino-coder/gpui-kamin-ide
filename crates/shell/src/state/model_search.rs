//! Оверлеи поиска: Quick Open (Ctrl+P), Find in Files, Go to Symbol.
//!
//! Поля собраны отдельной группой `RootView`: у трёх
//! оверлеев одинаковая механика (инпут + подписка + результаты + debounce),
//! и в общей куче полей корня она читалась как случайный набор.

use gpui::Entity;
use gpui_component::input::InputState;

#[derive(Default)]
pub struct SearchOverlays {
    /// Quick Open открыт.
    pub quickopen_open: bool,
    pub quickopen_input: Option<Entity<InputState>>,
    pub quickopen_sub: Option<gpui::Subscription>,
    pub quickopen_results: Vec<crate::ui::quick_open::FileHit>,
    /// Поколения debounce-таймеров оверлеев: каждый Change инкрементит своё,
    /// отложенный запрос уходит только если поколение не сменилось.
    pub(crate) qo_gen: u64,
    pub(crate) fif_gen: u64,
    pub(crate) ws_gen: u64,
    /// Активная строка списка в оверлеях (↑/↓; сбрасывается на новый запрос).
    pub(crate) qo_active: usize,
    pub(crate) fif_active: usize,
    pub(crate) ws_active: usize,
    pub(crate) palette_active: usize,
    pub(crate) reveal: crate::ui::row_reveal::RowReveal,
    /// Find in Files открыт.
    pub fif_open: bool,
    pub fif_input: Option<Entity<InputState>>,
    pub fif_sub: Option<gpui::Subscription>,
    pub fif_results: Vec<crate::ui::find_in_files::TextHit>,
    pub fif_query_len: usize,
    query: String,
    pub(crate) pending_walk: Option<u64>,
    pub(crate) walked: Option<u64>,
    pub fif_busy: bool,
    pub fif_summary: String,
    /// Go to Symbol открыт.
    pub ws_open: bool,
    pub ws_input: Option<Entity<InputState>>,
    pub ws_sub: Option<gpui::Subscription>,
    pub ws_results: Vec<crate::ui::workspace_symbols::SymbolHit>,
    pub ws_query_len: usize,
}

impl SearchOverlays {
    pub(crate) fn toggle_find(&mut self) {
        if self.fif_open {
            self.close_find();
        } else {
            self.fif_open = true;
        }
    }

    pub(crate) fn close_find(&mut self) {
        self.fif_gen = self.fif_gen.wrapping_add(1);
        self.fif_open = false;
        self.fif_input = None;
        self.fif_sub = None;
        self.fif_results.clear();
        self.fif_summary.clear();
        self.query.clear();
        self.pending_walk = None;
        self.fif_query_len = 0;
        self.fif_active = 0;
        self.fif_busy = false;
    }

    pub(crate) fn index_walked(&mut self, id: u64, recovered: bool) {
        self.walked = Some(id);
        // A recovery also invalidates already complete or in-flight results.
        if recovered && self.fif_open && self.fif_query_len >= 2 {
            self.pending_walk = Some(id);
        }
    }

    // Either the partial response or the walk notification can arrive first.
    // A changed query, closed panel or consumed retry has no pending walk.
    pub(crate) fn retry_after_walk(&mut self) -> Option<(String, u64)> {
        let id = self.pending_walk?;
        if self.walked != Some(id) || !self.fif_open {
            return None;
        }
        let query = self.query.clone();
        self.begin_find(&query);
        Some((query, id))
    }

    pub(crate) fn begin_find(&mut self, query: &str) {
        let length = query.chars().count();
        if self.query != query {
            query.clone_into(&mut self.query);
            self.fif_active = 0;
            self.fif_results.clear();
        }
        self.pending_walk = None;
        self.fif_gen = self.fif_gen.wrapping_add(1);
        self.fif_query_len = length;
        self.fif_summary.clear();
        self.fif_busy = length >= 2;
    }

    pub(crate) fn install_hits(&mut self, hits: Vec<crate::ui::find_in_files::TextHit>) {
        if self.fif_results != hits {
            // Events queued from the old list while refreshing must never
            // resolve their row number against a different set of files.
            self.fif_gen = self.fif_gen.wrapping_add(1);
            self.fif_active = 0;
            self.fif_results = hits;
            self.reveal.request();
        }
        self.fif_busy = false;
    }

    pub(crate) fn close_quick_open(&mut self) {
        self.qo_gen = self.qo_gen.wrapping_add(1);
        self.quickopen_open = false;
        self.quickopen_input = None;
        self.quickopen_sub = None;
        self.quickopen_results.clear();
        self.qo_active = 0;
    }

    pub(crate) fn install_files(&mut self, hits: Vec<crate::ui::quick_open::FileHit>) {
        if self.quickopen_results != hits {
            self.qo_gen = self.qo_gen.wrapping_add(1);
            self.qo_active = 0;
            self.quickopen_results = hits;
            self.reveal.request();
        }
    }

    pub(crate) fn can_activate_find(&self, generation: u64) -> bool {
        self.fif_open && self.fif_gen == generation && !self.fif_busy
    }

    pub(crate) fn accepts_find(&self, generation: u64) -> bool {
        self.fif_open && self.fif_gen == generation && self.fif_busy
    }
}

#[cfg(test)]
#[path = "search_retry_tests.rs"]
mod retry_tests;

#[cfg(test)]
mod tests {
    use super::SearchOverlays;

    #[test]
    fn retry_once_after_matching_walk_in_either_order() {
        for early in [true, false] {
            let mut s = SearchOverlays::default();
            s.toggle_find();
            s.begin_find("alpha");
            let old = s.fif_gen;
            s.walked = Some(if early { 42 } else { 41 });
            assert!(s.retry_after_walk().is_none());
            s.fif_busy = false;
            s.pending_walk = Some(42);
            if !early {
                assert!(s.retry_after_walk().is_none());
                s.walked = Some(42);
            }
            assert_eq!(s.retry_after_walk(), Some(("alpha".into(), 42)));
            assert!(!s.accepts_find(old));
            assert!(s.accepts_find(s.fif_gen));
            s.fif_busy = false;
            assert!(s.retry_after_walk().is_none());
        }
    }

    #[test]
    fn changing_or_closing_the_query_drops_the_pending_walk() {
        for close in [true, false] {
            let mut s = SearchOverlays::default();
            s.toggle_find();
            s.begin_find("alpha");
            s.fif_busy = false;
            s.pending_walk = Some(42);
            if close {
                s.close_find();
                s.toggle_find();
            } else {
                s.begin_find("beta");
                s.fif_busy = false;
            }
            s.walked = Some(42);
            assert!(s.retry_after_walk().is_none());
        }
    }

    #[test]
    fn typing_invalidates_rows_even_before_debounce() {
        let mut state = SearchOverlays::default();
        state.toggle_find();
        state.fif_results.push(crate::ui::find_in_files::TextHit {
            abs: "a".into(),
            rel: "a".into(),
            snippet: "alpha".into(),
            line: 1,
            match_start: 0,
            match_end: 5,
        });
        let old = state.fif_gen;
        state.begin_find("beta");
        assert!(state.fif_results.is_empty());
        assert!(!state.can_activate_find(state.fif_gen));
        state.fif_busy = false;
        assert!(!state.can_activate_find(old));
        assert!(state.can_activate_find(state.fif_gen));
    }

    #[test]
    fn stale_search_cannot_overwrite_new_query_or_reopened_panel() {
        let mut state = SearchOverlays::default();
        state.toggle_find();
        state.fif_busy = true;
        state.fif_gen = 2;
        assert!(!state.accepts_find(1));
        assert!(state.accepts_find(2));
        state.toggle_find();
        assert!(!state.fif_busy);
        state.toggle_find();
        state.fif_busy = true;
        assert!(!state.accepts_find(2));
    }
}
