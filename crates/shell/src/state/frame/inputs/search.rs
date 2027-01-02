//! Debounced quick open, find and symbol inputs share the UI clock.
use super::*;
use crate::state::model_search::SearchOverlays;

#[derive(Clone, Copy)]
enum Search {
    Files,
    Contents,
    Symbols,
}

impl RootView {
    pub(super) fn search_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sov.quickopen_open && self.sov.quickopen_input.is_none() {
            let (input, sub) = Search::Files.attach(window, cx);
            self.sov.quickopen_input = Some(input);
            self.sov.quickopen_sub = Some(sub);
        }
        if self.sov.fif_open && self.sov.fif_input.is_none() {
            let (input, sub) = Search::Contents.attach(window, cx);
            self.sov.fif_input = Some(input);
            self.sov.fif_sub = Some(sub);
        }
        if self.sov.ws_open && self.sov.ws_input.is_none() {
            let (input, sub) = Search::Symbols.attach(window, cx);
            self.sov.ws_input = Some(input);
            self.sov.ws_sub = Some(sub);
        }
    }
}

impl Search {
    fn attach(
        self,
        window: &mut Window,
        cx: &mut Context<RootView>,
    ) -> (gpui::Entity<InputState>, gpui::Subscription) {
        let prompt = match self {
            Self::Files => "Type a file name…",
            Self::Contents => "Search in files…",
            Self::Symbols => "Go to symbol in workspace…",
        };
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(prompt));
        input.update(cx, |field, cx| field.focus(window, cx));
        let sub = cx.subscribe(&input, move |root, entity, event: &InputEvent, cx| {
            if !matches!(event, InputEvent::Change) {
                return;
            }
            let query = entity.read(cx).value().to_string();
            if let Some((generation, delay)) = self.begin(&mut root.sov, &query) {
                cx.spawn(async move |this, cx| {
                    cx.background_executor()
                        .timer(std::time::Duration::from_millis(delay))
                        .await;
                    let _ = this.update(cx, |root, _| self.send(root, query, generation));
                })
                .detach();
            }
            root.sov.reveal.request();
            cx.notify();
        });
        (input, sub)
    }

    /// Invalidate old results even for a query too short to send.
    fn begin(self, s: &mut SearchOverlays, query: &str) -> Option<(u64, u64)> {
        match self {
            Self::Files => Some((s.ask_files(), QO_DEBOUNCE_MS)),
            Self::Contents => {
                s.begin_find(query);
                s.fif_busy.then_some((s.fif_gen, FIF_DEBOUNCE_MS))
            }
            Self::Symbols => {
                s.ws_gen = s.ws_gen.wrapping_add(1);
                s.ws_active = 0;
                if query.is_empty() {
                    s.ws_results.clear();
                    s.ws_says = None;
                    s.ws_stale = false;
                    return None;
                }
                s.ws_stale = true;
                s.ws_says = Some("Searching…");
                Some((s.ws_gen, WS_DEBOUNCE_MS))
            }
        }
    }

    fn send(self, root: &RootView, query: String, generation: u64) {
        let s = &root.sov;
        match self {
            Self::Files if s.quickopen_open && s.qo_gen == generation => {
                host_link::request_find_file(root.tx.clone(), query, generation);
            }
            Self::Contents if s.accepts_find(generation) => {
                host_link::request_find_in_files(root.tx.clone(), query, generation);
            }
            Self::Symbols if s.ws_gen == generation => {
                host_link::request_workspace_symbols(root.tx.clone(), query, generation);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_picker_keeps_its_own_threshold_clock_and_generation() {
        let mut state = SearchOverlays::default();
        assert_eq!(
            Search::Files.begin(&mut state, ""),
            Some((1, QO_DEBOUNCE_MS))
        );
        assert_eq!(
            Search::Symbols.begin(&mut state, "日"),
            Some((1, WS_DEBOUNCE_MS))
        );
        assert_eq!(Search::Contents.begin(&mut state, "日"), None);
        assert_eq!(
            Search::Contents.begin(&mut state, "日本"),
            Some((2, FIF_DEBOUNCE_MS))
        );
        assert_eq!(Search::Symbols.begin(&mut state, ""), None);
        assert_eq!((state.qo_gen, state.ws_gen, state.fif_gen), (1, 2, 2));
    }

    #[gpui::test]
    fn reopening_symbol_search_retires_the_timer_and_late_reply(cx: &mut gpui::TestAppContext) {
        use crate::ui::workspace_symbols::{NOBODY_KNOWS, SymbolHit};

        cx.update(gpui_component::init);
        let (tx, _rx) = smol::channel::unbounded();
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        root.update(cx, |r, cx| {
            r.apply(ShellEvent::ToggleWorkspaceSymbols, cx);
            let (old, _) = Search::Symbols.begin(&mut r.sov, "日本").unwrap();
            r.apply(ShellEvent::CloseWorkspaceSymbols, cx);
            r.apply(ShellEvent::ToggleWorkspaceSymbols, cx);
            assert!(r.sov.ws_open);
            assert_eq!(r.sov.ws_says, None);
            assert_ne!(r.sov.ws_gen, old);

            let hit = SymbolHit {
                name: "日本".into(),
                kind: 11,
                container: None,
                uri: "a.txt".into(),
                line: None,
            };
            r.apply(
                ShellEvent::WorkspaceSymbolsResults(old, Ok(vec![hit.clone()])),
                cx,
            );
            assert!(r.sov.ws_results.is_empty());
            let (new, _) = Search::Symbols.begin(&mut r.sov, "日本").unwrap();
            assert_eq!(r.sov.ws_says, Some("Searching…"));
            r.apply(ShellEvent::WorkspaceSymbolsResults(new, Ok(vec![hit])), cx);
            assert_eq!((r.sov.ws_results.len(), r.sov.ws_stale), (1, false));
            for (answer, says) in [
                (Ok(Vec::new()), "No symbols"),
                (Err(NOBODY_KNOWS), NOBODY_KNOWS),
            ] {
                let (asked, _) = Search::Symbols.begin(&mut r.sov, "a").unwrap();
                r.apply(ShellEvent::WorkspaceSymbolsResults(asked, answer), cx);
                assert!(r.sov.ws_results.is_empty());
                assert_eq!(r.sov.ws_says, Some(says));
            }
        });
    }
}
