//! Обработка событий: Вебвью и браузер-панель: жизненный цикл, JS-мост, ошибки загрузки.
//!
//! Вызывается диспетчером `state/events/dispatch.rs` — он и решает,
//! чьё это событие, по варианту `ShellEvent`.

use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use gpui::Context;

use crate::root::RootView;

impl RootView {
    /// Вебвью и браузер-панель: жизненный цикл, JS-мост, ошибки загрузки.
    pub(crate) fn apply_webview(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            // Доставка постов расширения (бывший WebviewDeliver) ушла в
            // WS-поток (ws_events/views.rs): main loop её не касается.
            ShellEvent::Term(TermEvent::WebviewHtml(view_id, html)) => {
                // Загрузка/создание — в render (нужен window): pending → кадр.
                self.pending_html.insert(view_id, html);
            }
            ShellEvent::Term(TermEvent::WebviewForgotten(id)) => {
                let view = crate::host::webview_owner::view_id(&id);
                crate::web::dispose_owner(&view, &id);
                crate::host::webview_page::forget(&id);
                crate::host::webview_documents::drop_html(&id);
                self.pending_html.remove(&id);
                self.webviews_alive.remove(&id);
                self.webview_cover.remove(&id);
                self.view_resolve_tries.remove(&id);
                self.view_resolve_at.remove(&id);
                self.view_resolve_start.remove(&id);
            }
            ShellEvent::Term(TermEvent::WvJs(id, js)) => {
                if crate::web::enabled() {
                    crate::web::execute_script(&id, &js);
                }

                #[cfg(not(windows))]
                let _ = (id, js);
            }
            ShellEvent::Term(TermEvent::WebviewAlive(id)) => {
                // Только признак «скрипт вью жив» (снимает load-cover вью).
                // Шторку переключения чата гасит НЕ любой inbound, а протокол
                // bridgeShowing false→true в снапшотах сессий (apply_sessions):
                // случайное сообщение чата приходило раньше, чем чат реально
                // перерисовывал новую сессию, и шторка гасла над чужим чатом.
                if crate::host::webview_owner::active(&id) {
                    self.webviews_alive
                        .insert(crate::host::webview_owner::key(&id));
                }
            }
            ShellEvent::Term(TermEvent::ForceViewLoadError(id)) => {
                let id = crate::host::webview_owner::key(&id);
                // Ветка загрузки живёт, только пока html НЕТ; 45 — порог
                // `tries >= 45`, за которым вместо скелета карточка ошибки
                crate::host::webview_documents::drop_html(&id);
                self.pending_html.remove(&id);
                self.view_resolve_start
                    .insert(id.clone(), std::time::Instant::now());
                self.view_resolve_tries.insert(id, 45);
            }
            ShellEvent::Term(TermEvent::RetryView(id)) => {
                crate::web::dispose(&id);
                let id = crate::host::webview_owner::key(&id);
                self.webview_cover.remove(&id);
                self.webviews_alive.remove(&id);
                // A successful resolve RPC without a document would otherwise
                // suppress every new request, including this explicit retry.
                if !crate::host::webview_documents::has_html(&id) {
                    crate::host_link::view_resolution()
                        .lock()
                        .unwrap()
                        .forget(&id);
                }
                // Сброс бюджета: следующий кадр отправит resolve заново
                self.view_resolve_tries.remove(&id);
                self.view_resolve_at.remove(&id);
                self.view_resolve_start.remove(&id);
            }
            ShellEvent::Term(TermEvent::RestartForWeb(manual)) => self.restart_for_web(manual, cx),
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }

    /// CEF в этом процессе не поднялся, а второй раз его не инициализировать
    /// (`cef_app.h`): веб-панели возвращает только новый процесс. Несохранённые
    /// правки редактора штатный выход не спасает — тогда решает пользователь.
    fn restart_for_web(&mut self, manual: bool, cx: &mut Context<Self>) {
        let unsaved = self.ed.editor_tabs.iter().any(|t| t.dirty);
        let message = match crate::web::recovery(unsaved, manual) {
            crate::web::Recovery::Wait => None,
            crate::web::Recovery::AskUser if manual => {
                Some("Save your changes, then restart KaminIDE to load web panels.".to_string())
            }
            crate::web::Recovery::AskUser => None,
            crate::web::Recovery::Relaunch => match crate::web::spawn_successor(!manual) {
                Ok(()) => {
                    // Тот же путь, что у установки обновления: раскладка
                    // сохраняется, окно закрывается штатно (`frame/focus.rs`).
                    self.request_quit(true, cx);
                    None
                }
                Err(e) => Some(format!("Could not restart KaminIDE: {e}")),
            },
        };
        if let Some(message) = message {
            let _ = self
                .tx
                .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                    id: "web-restart".into(),
                    severity: "warning".into(),
                    title: None,
                    message,
                    actions: vec!["Dismiss".into()],
                    duration_ms: None,
                    sticky: false,
                }));
        }
        cx.notify();
    }
}
