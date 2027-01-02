//! Оверлеи поиска: Quick Open (Ctrl+P), Find in Files, Go to Symbol.
//!
//! Поля собраны отдельной группой `RootView`: у трёх
//! оверлеев одинаковая механика (инпут + подписка + результаты + debounce),
//! и в общей куче полей корня она читалась как случайный набор.

use gpui::Entity;
use gpui_component::input::InputState;

/// How far the list of Quick Open is.
#[derive(Default, Clone, Copy, PartialEq, Eq, Debug)]
pub enum FileList {
    #[default]
    Asked,
    Shown,
    Failed,
}

impl FileList {
    /// The words in place of an empty list.
    pub(crate) fn says(self, query: &str) -> Option<&'static str> {
        match self {
            Self::Asked => Some("Searching…"),
            Self::Shown => (!query.trim().is_empty()).then_some("No matches"),
            Self::Failed => Some("Could not list the files of this project"),
        }
    }
}

#[derive(Default)]
pub struct SearchOverlays {
    /// Quick Open открыт.
    pub quickopen_open: bool,
    pub quickopen_input: Option<Entity<InputState>>,
    pub quickopen_sub: Option<gpui::Subscription>,
    pub quickopen_results: Vec<crate::ui::quick_open::FileHit>,
    pub(crate) files: FileList,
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
    pub fif_busy: bool,
    pub fif_summary: String,
    /// Go to Symbol открыт.
    pub ws_open: bool,
    pub ws_input: Option<Entity<InputState>>,
    pub ws_sub: Option<gpui::Subscription>,
    pub ws_results: Vec<crate::ui::workspace_symbols::SymbolHit>,
    /// Строка вместо списка, пока он пуст: ищем, не нашли, искать некому.
    pub ws_says: Option<&'static str>,
    /// The rows still answer the text before the last letter.
    pub(crate) ws_stale: bool,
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
        self.fif_query_len = 0;
        self.fif_active = 0;
        self.fif_busy = false;
    }

    pub(crate) fn begin_find(&mut self, query: &str) {
        let length = query.chars().count();
        if self.query != query {
            query.clone_into(&mut self.query);
            self.fif_active = 0;
            self.fif_results.clear();
        }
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
        self.quickopen_open = false;
        self.quickopen_input = None;
        self.quickopen_sub = None;
        self.ask_files();
    }

    /// A new text: the old rows go at once, and an answer to an older text is late.
    pub(crate) fn ask_files(&mut self) -> u64 {
        self.qo_gen = self.qo_gen.wrapping_add(1);
        self.quickopen_results.clear();
        self.files = FileList::Asked;
        self.qo_active = 0;
        self.qo_gen
    }

    pub(crate) fn install_files(&mut self, hits: Option<Vec<crate::ui::quick_open::FileHit>>) {
        self.files = if hits.is_some() {
            FileList::Shown
        } else {
            FileList::Failed
        };
        let hits = hits.unwrap_or_default();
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
#[path = "search_rows_tests.rs"]
mod rows_tests;

#[cfg(test)]
mod tests {
    use super::SearchOverlays;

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
