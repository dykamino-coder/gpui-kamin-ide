//! Обработка событий: Связь с хостом: готовность, подключение и обрыв WS.
//!
//! Вызывается диспетчером `state/events/dispatch.rs` — он и решает,
//! чьё это событие, по варианту `ShellEvent`.

use crate::host_link::ShellEvent;
use gpui::Context;

use crate::root::RootView;

impl RootView {
    /// Повторно открыть в хосте все документы открытых табов.
    ///
    /// Зовётся после перезапуска ребёнка extension-host: у него пустое
    /// зеркало документов, и без посева расширения не видят ни одного
    /// открытого файла — hover, definition и прочие языковые провайдеры
    /// молчат до переоткрытия таба вручную.
    ///
    /// Текст берётся из самого таба, а не с диска: в буфере могут быть
    /// несохранённые правки, и расширение обязано видеть именно их.
    fn reseed_exthost_documents(&mut self, cx: &mut Context<Self>) {
        self.ed.owners.mirrors.clear();
        self.forget_told();
        self.forget_painted(cx);
        self.sync_documents(cx);
        self.sync_focus(cx);
    }

    /// Связь с хостом: готовность, подключение и обрыв WS.
    pub(crate) fn apply_connection(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            ShellEvent::HostReady(ep) => self.host_port = Some(ep.port),
            ShellEvent::HostRpc(method, args, completion) => {
                if !self.session_select.store.waiting || !method.starts_with("kamin:sessions:") {
                    let seq = self.session_select.store.request_sequence(method, &args);
                    let recipient = self.await_recipient(method, &args);
                    crate::host::rpc::fire_then(
                        method,
                        args,
                        self.tx.clone(),
                        completion,
                        seq,
                        recipient,
                        self.session_select.numbered()
                            && (recipient.is_some()
                                || matches!(
                                    method,
                                    "kamin:sessions:deactivate" | "kamin:sessions:closeUnpinned"
                                )),
                    );
                }
            }
            ShellEvent::WsConnected => {
                self.session_select.reconnected();
                self.wait_for_session_list();
                self.ws_connected = true;
                #[cfg(feature = "probe")]
                crate::probe::cmds::folders::connected();
                self.page_windows.clear();
                self.reseed_exthost_documents(cx);
                self.push_syslog("info", "shell", "Connected to kamin-host");
                // Префы нужны ДО Customize: `skipDeleteConfirm` спрашивают на
                // первом же удалении сессии, а панель могут не открыть вовсе.
                crate::host_link::request_app_prefs(self.tx.clone());
            }
            ShellEvent::PageDismiss(owner, force) => self.dismiss_page(&owner, force, cx),
            ShellEvent::PageEscape(owner, handled) => self.answer_escape(&owner, handled, cx),
            ShellEvent::WsDisconnected => {
                self.page_windows.clear();
                self.session_select.reconnected();
                self.wait_for_session_list();
                self.ws_connected = false;
                // Запросы оборванного соединения завершать некому: пик и тосты
                // с кнопками уходят без ответа, а не висят до нового.
                self.quick_pick = None;
                self.qp_input = None;
                self.drop_host_waits();
                self.push_syslog("warning", "shell", "Disconnected from kamin-host");
            }
            // Ребёнок extension-host перезапустился: его зеркала документов и
            // редакторов начались с нуля. Вью возвращает разбор канала
            // (`ws_events/views.rs`), а открытые документы знает только
            // модель — она и засевает их заново.
            ShellEvent::HostEvent(channel, value) if channel == "kamin:exthost:respawned" => {
                self.page_windows.clear();
                self.ed.panels.apply(&channel, &value);
                self.reseed_exthost_documents(cx);
            }
            ShellEvent::HostEvent(channel, value) if channel == "kamin:editor:options" => {
                self.apply_indentation(crate::indentation::Options::read(&value), cx);
            }
            ShellEvent::HostEvent(channel, value) => {
                if channel.starts_with("kamin:webview:")
                    && self.page_windows.queue.apply(&channel, &value)
                {
                    self.sync_web_visibility();
                    cx.notify();
                    return;
                }
                self.ed.panels.apply(&channel, &value);
                if matches!(
                    channel.as_str(),
                    "kamin:webview:create" | "kamin:webview:reveal"
                ) {
                    crate::layout_visibility::set_flags(
                        &mut self.layout,
                        crate::layout_visibility::FILE_CARD,
                        true,
                    );
                    self.layout.file_panel_mode = "editor".into();
                }
                cx.notify();
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
