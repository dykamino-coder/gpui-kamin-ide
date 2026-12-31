//! Сохраняем состояние перед закрытием, не блокируя обработку событий окна.
use super::model::RootView;
use crate::host_link::{self, ShellEvent};
use crate::ui::modal::ModalAction;
use gpui::Context;
use kamin_ws::WsClient;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const SAVE_TIMEOUT: Duration = Duration::from_secs(2);
const SET_STATE: &str = "kamin:sessions:setState";
const FLUSH: &str = "kamin:sessions:flush";

fn params(id: &str, layout: Value) -> Vec<Value> {
    vec![json!(id), json!({"layout":layout})]
}

/// A step of the save slower than this is named in the journal.
const SLOW: Duration = Duration::from_millis(250);

async fn asked(
    client: &WsClient,
    method: &str,
    params: Vec<Value>,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> Option<Value> {
    let began = Instant::now();
    let answer = reply(client.request_pending(method, params), deadline, pause).await;
    let took = began.elapsed();
    if answer.is_none() || took >= SLOW {
        let end = if answer.is_some() {
            "answered"
        } else {
            "no answer"
        };
        let ms = took.as_millis();
        crate::web::startup_log(format!("[quit] {method}: {end} in {ms} ms"));
    }
    answer
}

async fn save(
    client: &WsClient,
    active: Option<&str>,
    layout: Value,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> bool {
    if let Some(id) = active {
        let snapshot = asked(client, SET_STATE, params(id, layout), deadline, pause).await;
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
        match asked(client, FLUSH, vec![], deadline, pause).await {
            Some(Value::Bool(true)) => return true,
            Some(Value::Bool(false)) => continue,
            _ => break,
        }
    }
    false
}

mod answers;
mod typed;
mod warnings;
use answers::reply;
pub(super) use answers::written;
use warnings::{typed_warning, unsaved_warning};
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
        let Some(installer) = self.ed.owners.installer.take() else {
            return false;
        };
        let change = crate::file_writer::Change::Remove;
        crate::file_writer::queue(installer, change, crate::file_writer::Keep::Once);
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
        if self.ed.writes.delay_quit(handoff, cx) {
            return;
        }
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
        if self.ed.writes.delay_quit(handoff, cx) {
            return;
        }
        self.checkpoint(cx);
        let journal = self.ed.owners.journal.flush();
        let checkpoint = self.ed.owners.generation;
        self.saving_for_quit = Some(handoff);
        crate::web::startup_log("[exit] final save started".into());
        let active = self.quit_session().map(str::to_owned);
        let layout = self.layout.clone();
        let link = host_link::current_link();
        cx.spawn(async move |this, cx| {
            let generation = link.as_ref().map(|(generation, _)| *generation);
            let deadline = Instant::now() + SAVE_TIMEOUT;
            // Every wait is on this executor: another thread aborts the test scheduler.
            let executor = cx.background_executor().clone();
            let pause = async |time| executor.timer(time).await;
            let saved = match &link {
                Some((_, client)) => {
                    save(client, active.as_deref(), json!(layout), deadline, &pause).await
                }
                None => this
                    .read_with(cx, |this, _| this.sessions.is_none())
                    .unwrap_or(false),
            };
            let host = link.as_ref().map(|(_, client)| &**client);
            let typed = typed::unsaved(host, deadline, &pause).await;
            let local = crate::file_writer::flush_before(deadline, &pause).await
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
                let mut typed = this.unsaved_chats(typed);
                // The recipient or new text may have arrived during the independent saves.
                if typed.is_empty() && !crate::web::held::unsaved().is_empty() {
                    typed.push(String::new());
                }
                if saved
                    && local
                    && typed.is_empty()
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
                    "[quit] save not confirmed, host={saved} layout={local} typed={} handoff={handoff}",
                    typed.is_empty()
                ));
                if !this.abort_update() && this.modal.is_none() {
                    this.offer_unsent();
                    let _ = this.tx.try_send(ShellEvent::OpenModal(typed_warning(&typed)));
                }
            });
        })
        .detach();
    }
}

impl RootView {
    /// Remove even a minimized window on the next executor turn.
    /// Recheck consent before removing it, just as a regular frame does.
    pub(crate) fn finish_quit(&mut self, cx: &mut Context<Self>) {
        if self.ed.writes.delay_quit(false, cx) {
            return;
        }
        crate::web::startup_log("[exit] requested window removal".into());
        if self.ed.owners.launching {
            crate::shutdown::for_update();
        }
        self.pending_quit = true;
        cx.spawn(async move |this, cx| {
            if this
                .update(cx, |root, cx| root.allow_removal(cx))
                .unwrap_or(false)
            {
                cx.update(|cx| {
                    for handle in cx.windows() {
                        if handle.downcast::<gpui_component::Root>().is_some() {
                            crate::shutdown::closing();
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
