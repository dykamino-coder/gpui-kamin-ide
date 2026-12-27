//! Сохраняем состояние перед закрытием, не блокируя обработку событий окна.
use super::model::RootView;
use crate::host_link::{self, ShellEvent};
use crate::ui::modal::{Modal, ModalAction};
use gpui::Context;
use kamin_ws::{PendingRequest, WsClient};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const SAVE_TIMEOUT: Duration = Duration::from_secs(2);
const SET_STATE: &str = "kamin:sessions:setState";
const FLUSH: &str = "kamin:sessions:flush";

fn params(id: &str, layout: Value) -> Vec<Value> {
    vec![json!(id), json!({"layout":layout})]
}

async fn reply(
    request: PendingRequest,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> Option<Value> {
    loop {
        if let Some(result) = request.poll() {
            return result.ok();
        }
        if Instant::now() >= deadline {
            return None;
        }
        pause(Duration::from_millis(5)).await;
    }
}

/// The answer of the editor journal, or `false` at the deadline.
pub(super) async fn written(
    journal: smol::channel::Receiver<bool>,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> bool {
    loop {
        match journal.try_recv() {
            Ok(saved) => return saved,
            Err(smol::channel::TryRecvError::Closed) => return false,
            Err(_) if Instant::now() >= deadline => return false,
            Err(_) => pause(Duration::from_millis(5)).await,
        }
    }
}

async fn save(
    client: &WsClient,
    active: Option<&str>,
    layout: Value,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> bool {
    if let Some(id) = active {
        let request = client.request_pending(SET_STATE, params(id, layout));
        let snapshot = reply(request, deadline, pause).await;
        // patchSession молча пропускает удалённую сессию.
        if !snapshot
            .as_ref()
            .and_then(|s| s["sessions"].as_array())
            .is_some_and(|sessions| sessions.iter().any(|s| s["id"] == id))
        {
            return false;
        }
    }
    // flushAllSync охватывает и настройки вне активной сессии.
    for attempt in 0..2 {
        if attempt > 0 {
            pause(Duration::from_millis(50)).await;
        }
        if Instant::now() >= deadline {
            break;
        }
        match reply(client.request_pending(FLUSH, vec![]), deadline, pause).await {
            Some(Value::Bool(true)) => return true,
            Some(Value::Bool(false)) => continue,
            _ => break,
        }
    }
    false
}

fn save_warning() -> Modal {
    Modal {
        title: "Session save not confirmed".into(),
        body: "Recent layout or settings changes may be lost. Keep the window open and close it again to retry.".into(),
        confirm_label: "Quit without saving".into(),
        cancel_label: Some("Keep open".into()),
        danger: true, prompt: None, placeholder: None, validate: None,
        action: ModalAction::QuitWithoutSaving,
    }
}

fn unsaved_warning(paths: &[&str]) -> Option<Modal> {
    let first = crate::file_names::basename_of(paths.first()?);
    let body = match paths.len() {
        1 => format!("“{first}” has unsaved changes. They will be lost."),
        count => {
            format!("{count} files, including “{first}”, have unsaved changes. They will be lost.")
        }
    };
    Some(Modal {
        title: "Quit without saving your edits?".into(),
        body: body.into(),
        confirm_label: "Discard and quit".into(),
        cancel_label: Some("Keep editing".into()),
        action: ModalAction::DiscardAndQuit(Default::default()),
        ..save_warning()
    })
}

impl RootView {
    /// Файлы с несохранёнными правками: вкладки этой и остальных сессий.
    pub(crate) fn unsaved_files(&self) -> Vec<&str> {
        let others = self
            .ed
            .editor_tabs_stash
            .values()
            .flat_map(|(tabs, _)| tabs);
        let tabs = self.ed.editor_tabs.iter().chain(others);
        tabs.filter(|t| t.dirty).map(|t| t.path.as_str()).collect()
    }

    /// Все изменения попадают в ту же FIFO, что и финальный снимок.
    pub(crate) fn queue_session_layout(&self, id: String, layout: Value) {
        if let Some(client) = host_link::client() {
            client.send(SET_STATE, params(&id, layout));
        }
    }

    /// Alt+F4 и системное меню проходят тот же путь, что крестик заголовка.
    pub(crate) fn guard_window_close(
        view: &gpui::Entity<Self>,
        window: &gpui::Window,
        cx: &gpui::App,
    ) {
        let root = view.downgrade();
        window.on_window_should_close(cx, move |_, cx| {
            root.update(cx, |this, cx| this.request_quit(false, cx))
                .is_err()
        });
    }

    fn abort_update(&mut self) -> bool {
        if self.ed.owners.installer.take().is_none() {
            return false;
        }
        let message =
            "Your session changed or could not be saved. Review your files and retry the update.";
        let event = crate::events::CzEvent::UpdateInstallFailed(message.into());
        let _ = self.tx.try_send(ShellEvent::Cz(event));
        true
    }

    fn quit_session(&self) -> Option<&str> {
        self.sessions.as_ref()?.active_session_id.as_deref()
    }

    pub(crate) fn request_quit(&mut self, handoff: bool, cx: &mut Context<Self>) {
        if self.pending_quit {
            return;
        }
        if let Some(waiting) = &mut self.saving_for_quit {
            *waiting |= handoff;
            return;
        }
        if let Some(mut warning) = unsaved_warning(&self.unsaved_files()) {
            warning.action = ModalAction::DiscardAndQuit(self.dirty_revisions().into());
            let _ = self.tx.try_send(ShellEvent::OpenModal(warning));
            return;
        }
        self.save_and_quit(handoff, cx);
    }

    pub(crate) fn save_and_quit(&mut self, handoff: bool, cx: &mut Context<Self>) {
        self.checkpoint(cx);
        let journal = self.ed.owners.journal.flush();
        let checkpoint = self.ed.owners.generation;
        self.saving_for_quit = Some(handoff);
        let active = self.quit_session().map(str::to_owned);
        let layout = self.layout.clone();
        let link = host_link::current_link();
        cx.spawn(async move |this, cx| {
            let generation = link.as_ref().map(|(generation, _)| *generation);
            let deadline = Instant::now() + SAVE_TIMEOUT;
            // Every wait below is on this executor. A timer or a channel of another thread
            // wakes the task there, and the test scheduler then aborts the process.
            let executor = cx.background_executor().clone();
            let pause = async |time| executor.timer(time).await;
            let saved = match link {
                Some((_, client)) => {
                    save(&client, active.as_deref(), json!(layout), deadline, &pause).await
                }
                None => this
                    .read_with(cx, |this, _| this.sessions.is_none())
                    .unwrap_or(false),
            };
            let local = crate::layout_store::flush_before(deadline, &pause).await
                && written(journal, deadline, &pause).await;
            let _ = this.update(cx, |this, cx| {
                let handoff = this.saving_for_quit.take().unwrap_or_default();
                let current = host_link::current_link().map(|(generation, _)| generation);
                if !this.unsaved_files().is_empty() || checkpoint != this.ed.owners.generation {
                    if !this.abort_update() {
                        this.request_quit(false, cx);
                    }
                    return;
                }
                if saved
                    && local
                    && current == generation
                    && active.as_deref() == this.quit_session()
                    && layout == this.layout
                {
                    if let Some(path) = this.ed.owners.installer.take() {
                        this.ed.owners.launching = true;
                        crate::updater::launch(path, this.tx.clone());
                        cx.notify();
                    } else {
                        this.finish_quit(cx);
                    }
                    return;
                }
                crate::web::startup_log(format!(
                    "[quit] save not confirmed, host={saved} layout={local} handoff={handoff}"
                ));
                if !this.abort_update() && this.modal.is_none() {
                    let _ = this.tx.try_send(ShellEvent::OpenModal(save_warning()));
                }
            });
        })
        .detach();
    }
}

/// Сколько штатный выход ждёт кадра, прежде чем закрыть окно без него.
const QUIT_FRAME_WAIT: std::time::Duration = std::time::Duration::from_millis(500);

impl RootView {
    /// Свёрнутое окно может не получить кадр. Тогда закрываем его по таймеру.
    pub(crate) fn finish_quit(&mut self, cx: &mut Context<Self>) {
        self.pending_quit = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(QUIT_FRAME_WAIT).await;
            let unframed = this.update(cx, |this, cx| this.allow_removal(cx));
            if unframed.unwrap_or(false) {
                // Главное окно — то, чей корень `Root`; у тостов корень свой.
                cx.update(|cx| {
                    for handle in cx.windows() {
                        if handle.downcast::<gpui_component::Root>().is_some() {
                            let _ = handle.update(cx, |_, window, _| window.remove_window());
                        }
                    }
                });
            }
        })
        .detach();
    }
}

#[cfg(test)]
#[path = "quit_tests.rs"]
mod tests;
