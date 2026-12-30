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
            // The symbol picker refreshes on every input event.
            if !matches!(self, Self::Symbols) && !matches!(event, InputEvent::Change) {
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
                s.ws_query_len = query.chars().count();
                s.ws_gen = s.ws_gen.wrapping_add(1);
                s.ws_active = 0;
                if s.ws_query_len == 0 {
                    s.ws_results.clear();
                    return None;
                }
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
}
