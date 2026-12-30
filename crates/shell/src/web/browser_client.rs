//! Callback экземпляра CEF: устаревшее создание закрывается, отказ проходит общий бюджет.
use cef::rc::*;
use cef::*;
mod creation;
#[derive(Clone)]
pub(super) struct ViewHandlers {
    render: RenderHandler,
    life: LifeSpanHandler,
    display: DisplayHandler,
    download: DownloadHandler,
    context_menu: ContextMenuHandler,
    requests: RequestHandler,
    load: LoadHandler,
    focus: FocusHandler,
}

cef::wrap_client! {
    pub(super) struct ViewClient {
        handlers: ViewHandlers,
    }
    impl Client {
        fn focus_handler(&self) -> Option<FocusHandler> { Some(self.handlers.focus.clone()) }
        fn load_handler(&self) -> Option<LoadHandler> { Some(self.handlers.load.clone()) }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(self.handlers.requests.clone())
        }
        fn render_handler(&self) -> Option<RenderHandler> {
            Some(self.handlers.render.clone())
        }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(self.handlers.life.clone())
        }
        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(self.handlers.display.clone())
        }
        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(self.handlers.download.clone())
        }
        fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
            Some(self.handlers.context_menu.clone())
        }
    }
}

cef::wrap_focus_handler! {
    struct ViewFocus {
        id: String,
    }
    impl FocusHandler {
        fn on_set_focus(
            &self,
            _browser: Option<&mut Browser>,
            _source: FocusSource,
        ) -> ::std::os::raw::c_int {
            // Navigation can request focus without a host set_focus call.
            (!super::focus::owns_focus(&self.id)) as i32
        }
    }
}

cef::wrap_display_handler! {
    struct ViewDisplay {
        id: String,
        incarnation: u64,
    }
    impl DisplayHandler {
        /// Строка адреса веб-панели: ссылки, перенаправления, «назад», pushState.
        fn on_address_change(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            url: Option<&CefString>,
        ) {
            let Some(url) = url.map(|url| url.to_string()) else { return };
            if self.id != "browser" || url.is_empty() || !frame.is_some_and(|f| f.is_main() != 0) {
                return;
            }
            super::browsers::publish(&self.id, self.incarnation, || {
                if let Some(tx) = crate::host_link::event_tx() {
                    let event = crate::events::EdEvent::PageAddress(url);
                    let _ = tx.try_send(crate::host_link::ShellEvent::Ed(event));
                }
            });
        }

        /// Форма курсора: в offscreen-режиме окном управляем мы, CEF лишь
        /// сообщает желаемую форму (рука над ссылкой, каретка над текстом).
        fn on_cursor_change(
            &self,
            _browser: Option<&mut Browser>,
            _cursor: cef::sys::HCURSOR,
            type_: CursorType,
            _custom: Option<&CursorInfo>,
        ) -> ::std::os::raw::c_int {
            if super::browsers::publish(&self.id, self.incarnation, || super::cursors::set(&self.id, super::cursors::from_cef(*type_.as_ref()))).unwrap_or(false) {
                super::repaint_requested();
            }
            1
        }
    }
}

cef::wrap_download_handler! {
    struct ViewDownload {
        id: String,
    }
    impl DownloadHandler {
        /// Скачивание разрешено любым ссылкам и кнопкам страницы.
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> ::std::os::raw::c_int {
            1
        }

        /// Старт скачивания: системный диалог «Сохранить как» показывает сам
        /// CEF (`show_dialog = 1`); путь не навязываем — выберет пользователь.
        fn on_before_download(
            &self,
            _browser: Option<&mut Browser>,
            _item: Option<&mut DownloadItem>,
            _suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> ::std::os::raw::c_int {
            if let Some(cb) = callback {
                cb.cont(None, 1);
            }
            1
        }
    }
}

cef::wrap_request_handler! {
    struct ViewRequests {
        id: String,
        incarnation: u64,
    }
    impl RequestHandler {
        fn on_open_urlfrom_tab(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            target_url: Option<&CefString>,
            _target_disposition: WindowOpenDisposition,
            user_gesture: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            let url = target_url.map(|url| url.to_string()).unwrap_or_default();
            super::links::open_beside(&self.id, &url, user_gesture != 0) as i32
        }
        fn on_render_view_ready(&self, _browser: Option<&mut Browser>) {
            super::browsers::answered(&self.id, self.incarnation);
        }
        /// Renderer этого вью умер (падение, OOM, убит системой).
        ///
        /// Сам ребёнок в этот момент записать о себе уже ничего не может —
        /// пишем МЫ, и в тот же `crash.log`, что и его перехватчик. Без этого
        /// у человека оставалась только системная модалка «KaminIDE has
        /// stopped working» при живой оболочке (скрин с рабочей машины).
        ///
        /// И сразу лечим: страница после смерти renderer'а мертва навсегда,
        /// пока её не перезагрузить — иначе панель просто застывает.
        fn on_render_process_terminated(
            &self,
            _browser: Option<&mut Browser>,
            status: TerminationStatus,
            error_code: ::std::os::raw::c_int,
            _error_string: Option<&CefString>,
        ) {
            // Не пишем _error_string: Chromium может вернуть URL/путь. Для
            // incident trail достаточно allowlisted status + opaque view ref.
            let status = format!("{:?}", *status.as_ref());
            // The crash reporter resolves LOCALAPPDATA outside the shell.
            if !cfg!(test) {
                kamin_crash::note_renderer_termination(&self.id, &status, error_code);
            }
            super::diag::renderer_died();
            super::browsers::failed(&self.id, self.incarnation, super::browsers::Failure::RendererExit);
            super::repaint_requested();
        }
    }
}

cef::wrap_life_span_handler! {
    struct ViewLife {
        id: String,
        incarnation: u64,
    }
    impl LifeSpanHandler {
        /// Браузер готов — только ЗДЕСЬ мы получаем на него ссылку: создание
        /// асинхронное, потому что синхронное разрешено лишь с потока CEF.
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else { return };
            let number = browser.identifier();
            if !creation::accept(number, || {
                super::browsers::created(&self.id, self.incarnation, browser.clone()).is_ok()
            }) { return; }
            let Some(host) = browser.host() else { return };
            super::site_scheme::tell(&self.id, &host);
            host.set_focus(super::focus::owns_focus(&self.id) as i32);
            host.was_hidden(super::visibility::hidden_flag(&self.id));
            super::browser_size::tell(&self.id, &host);
        }

        /// Новое окно не создаём никогда: адрес решает `links`.
        fn on_before_popup(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _popup_id: ::std::os::raw::c_int,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            _target_disposition: WindowOpenDisposition,
            user_gesture: ::std::os::raw::c_int,
            _popup_features: Option<&PopupFeatures>,
            _window_info: Option<&mut WindowInfo>,
            _client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            if let Some(url) = target_url {
                super::links::open_popup(&self.id, &url.to_string(), user_gesture != 0);
            }
            1
        }

        /// CEF закрыл браузер: выход ждёт последнего.
        fn on_before_close(&self, browser: Option<&mut Browser>) {
            if let Some(browser) = browser { super::process::exit::closed(browser.identifier()); }
        }
    }
}

pub(super) fn create(id: &str, incarnation: u64) -> Client {
    ViewClient::new(ViewHandlers {
        render: super::render_handler::ViewRender::new(id.into(), incarnation),
        life: ViewLife::new(id.into(), incarnation),
        display: ViewDisplay::new(id.into(), incarnation),
        download: ViewDownload::new(id.into()),
        context_menu: super::context_menu::ViewContextMenu::new(id.into()),
        requests: ViewRequests::new(id.into(), incarnation),
        load: super::browser_load::ViewLoad::new(id.into(), incarnation),
        focus: ViewFocus::new(id.into()),
    })
}
