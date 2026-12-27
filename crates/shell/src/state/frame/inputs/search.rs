//! Debounced quick open, find and symbol inputs share the UI clock.
use super::*;
impl RootView {
    pub(super) fn search_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // Quick Open: инпут + подписка (Change → findFile-запрос)
        if self.sov.quickopen_open && self.sov.quickopen_input.is_none() {
            let input = cx.new(|cx| InputState::new(window, cx).placeholder("Type a file name…"));
            window.focus(&input.read(cx).focus_handle(cx), cx);
            self.sov.quickopen_sub =
                Some(cx.subscribe(&input, |this, entity, _: &InputEvent, cx| {
                    this.schedule_quick_open(entity.read(cx).value().to_string(), cx);
                }));
            self.sov.quickopen_input = Some(input);
        }
        // Find in Files: инпут + подписка (Change → findInFiles при len>=2)
        if self.sov.fif_open && self.sov.fif_input.is_none() {
            let input = cx.new(|cx| InputState::new(window, cx).placeholder("Search in files…"));
            window.focus(&input.read(cx).focus_handle(cx), cx);
            self.sov.fif_sub = Some(cx.subscribe(&input, |this, entity, _: &InputEvent, cx| {
                this.schedule_find_in_files(entity.read(cx).value().to_string(), cx);
            }));
            self.sov.fif_input = Some(input);
        }
        // Go to Symbol: инпут + подписка (Change → workspaceSymbol при len>=1)
        if self.sov.ws_open && self.sov.ws_input.is_none() {
            let input =
                cx.new(|cx| InputState::new(window, cx).placeholder("Go to symbol in workspace…"));
            window.focus(&input.read(cx).focus_handle(cx), cx);
            self.sov.ws_sub = Some(cx.subscribe(&input, |this, entity, _: &InputEvent, cx| {
                let q = entity.read(cx).value().to_string();
                this.sov.ws_query_len = q.chars().count();
                this.sov.ws_gen = this.sov.ws_gen.wrapping_add(1);
                this.sov.ws_active = 0;
                this.sov.reveal.request();
                let g = this.sov.ws_gen;
                if this.sov.ws_query_len >= 1 {
                    cx.spawn(async move |this, cx| {
                        cx.background_executor()
                            .timer(std::time::Duration::from_millis(WS_DEBOUNCE_MS))
                            .await;
                        let _ = this.update(cx, |this, _| {
                            if this.sov.ws_gen == g {
                                host_link::request_workspace_symbols(this.tx.clone(), q, g);
                            }
                        });
                    })
                    .detach();
                } else {
                    this.sov.ws_results.clear();
                }
                cx.notify();
            }));
            self.sov.ws_input = Some(input);
        }
    }

    pub(crate) fn refresh_open_searches(&mut self, cx: &mut Context<Self>) {
        if self.sov.quickopen_open
            && let Some(input) = &self.sov.quickopen_input
        {
            self.schedule_quick_open(input.read(cx).value().to_string(), cx);
        }
        if self.sov.fif_open
            && let Some(input) = &self.sov.fif_input
        {
            self.schedule_find_in_files(input.read(cx).value().to_string(), cx);
        }
    }

    fn schedule_quick_open(&mut self, q: String, cx: &mut Context<Self>) {
        self.sov.qo_gen = self.sov.qo_gen.wrapping_add(1);
        self.sov.qo_active = 0;
        self.sov.reveal.request();
        let g = self.sov.qo_gen;
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_millis(QO_DEBOUNCE_MS))
                .await;
            let _ = this.update(cx, |this, _| {
                if this.sov.qo_gen == g {
                    host_link::request_find_file(this.tx.clone(), q, g);
                }
            });
        })
        .detach();
        cx.notify();
    }

    fn schedule_find_in_files(&mut self, q: String, cx: &mut Context<Self>) {
        self.sov.fif_query_len = q.chars().count();
        self.sov.fif_gen = self.sov.fif_gen.wrapping_add(1);
        self.sov.fif_active = 0;
        self.sov.reveal.request();
        let g = self.sov.fif_gen;
        if self.sov.fif_query_len >= 2 {
            // busy взводится сразу, как в оригинале (setBusy до таймера)
            self.sov.fif_busy = true;
            cx.spawn(async move |this, cx| {
                cx.background_executor()
                    .timer(std::time::Duration::from_millis(FIF_DEBOUNCE_MS))
                    .await;
                let _ = this.update(cx, |this, _| {
                    if this.sov.accepts_find(g) {
                        host_link::request_find_in_files(this.tx.clone(), q, g);
                    }
                });
            })
            .detach();
        } else {
            self.sov.fif_results.clear();
            self.sov.fif_busy = false;
        }
        cx.notify();
    }
}
