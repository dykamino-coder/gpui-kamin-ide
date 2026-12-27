//! Debounced quick open, find and symbol inputs share the UI clock.
use super::*;
impl RootView {
    pub(super) fn search_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // Quick Open: инпут + подписка (Change → findFile-запрос)
        if self.sov.quickopen_open && self.sov.quickopen_input.is_none() {
            let input = cx.new(|cx| InputState::new(window, cx).placeholder("Type a file name…"));
            window.focus(&input.read(cx).focus_handle(cx), cx);
            self.sov.quickopen_sub = Some(cx.subscribe(
                &input,
                |this, entity, event: &InputEvent, cx| {
                    if !matches!(event, InputEvent::Change) {
                        return;
                    }
                    let q = entity.read(cx).value().to_string();
                    this.sov.quickopen_results.clear();
                    this.sov.qo_gen = this.sov.qo_gen.wrapping_add(1);
                    this.sov.qo_active = 0;
                    this.sov.reveal.request();
                    let g = this.sov.qo_gen;
                    cx.spawn(async move |this, cx| {
                        cx.background_executor()
                            .timer(std::time::Duration::from_millis(QO_DEBOUNCE_MS))
                            .await;
                        let _ = this.update(cx, |this, _| {
                            if this.sov.quickopen_open && this.sov.qo_gen == g {
                                host_link::request_find_file(this.tx.clone(), q, g);
                            }
                        });
                    })
                    .detach();
                    cx.notify();
                },
            ));
            self.sov.quickopen_input = Some(input);
        }
        // Find in Files: инпут + подписка (Change → findInFiles при len>=2)
        if self.sov.fif_open && self.sov.fif_input.is_none() {
            let input = cx.new(|cx| InputState::new(window, cx).placeholder("Search in files…"));
            window.focus(&input.read(cx).focus_handle(cx), cx);
            self.sov.fif_sub = Some(cx.subscribe(
                &input,
                |this, entity, event: &InputEvent, cx| {
                    if !matches!(event, InputEvent::Change) {
                        return;
                    }
                    let q = entity.read(cx).value().to_string();
                    this.sov.begin_find(&q);
                    this.sov.reveal.request();
                    let g = this.sov.fif_gen;
                    if this.sov.fif_busy {
                        cx.spawn(async move |this, cx| {
                            cx.background_executor()
                                .timer(std::time::Duration::from_millis(FIF_DEBOUNCE_MS))
                                .await;
                            let _ = this.update(cx, |this, _| {
                                if this.sov.accepts_find(g) {
                                    host_link::request_find_in_files(this.tx.clone(), q, g, None);
                                }
                            });
                        })
                        .detach();
                    }
                    cx.notify();
                },
            ));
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
}
