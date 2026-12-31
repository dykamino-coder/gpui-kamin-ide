//! Validate extension requests on the disk worker, then check the same
//! connection, owner and buffer again before writing or applying edits.
mod apply;
mod batch;
mod focus;
mod mirror;
mod outbox;
mod protocol;
mod shown;
mod view;
use super::{editor_tab::EditorTab, model::RootView};
use crate::host_link;
use batch::Batch;
pub(crate) use focus::Focus;
use gpui::Context;
pub(crate) use mirror::{Mirrors, owner};
pub(crate) use outbox::Outbox;
pub(crate) use protocol::Action;
pub(crate) use shown::Shown;
pub(crate) use view::Painted;

pub(super) enum Reply {
    Host(u64, u64),
    #[cfg(test)]
    Test(std::rc::Rc<std::cell::Cell<Option<bool>>>),
}

impl Reply {
    fn current(&self) -> bool {
        match self {
            Self::Host(generation, _) => {
                host_link::current_link().is_some_and(|(g, _)| g == *generation)
            }
            #[cfg(test)]
            Self::Test(_) => true,
        }
    }

    fn finish(self, view: &RootView, accepted: Option<&Batch>, cx: &gpui::App) {
        match self {
            Self::Host(generation, id) => {
                let Some((_, client)) = host_link::current_link().filter(|(g, _)| *g == generation)
                else {
                    return;
                };
                if let Some(batch) = accepted {
                    let tabs = view.published_tabs();
                    let expected = batch
                        .affected()
                        .map(|uri| Some((uri.to_owned(), tabs.get(uri)?.stamp(cx))))
                        .collect::<Option<Vec<_>>>();
                    if let Some(expected) = expected {
                        view.ed
                            .owners
                            .sender
                            .reply(&client, id, expected, batch.writes());
                        return;
                    }
                }
                // A partial Save All has already enqueued save notifications.
                // Keep the negative response behind them on the same connection.
                view.ed.owners.sender.reply(&client, id, None, false);
            }
            #[cfg(test)]
            Self::Test(result) => result.set(Some(accepted.is_some())),
        }
    }
}

impl RootView {
    pub(super) fn all_documents(&self) -> impl Iterator<Item = &EditorTab> {
        self.ed.editor_tabs.iter().chain(
            self.ed
                .editor_tabs_stash
                .values()
                .flat_map(|(tabs, _)| tabs),
        )
    }

    pub(super) fn document_mut(&mut self, id: &str) -> Option<&mut EditorTab> {
        self.ed
            .editor_tabs
            .iter_mut()
            .chain(
                self.ed
                    .editor_tabs_stash
                    .values_mut()
                    .flat_map(|(tabs, _)| tabs),
            )
            .find(|t| t.document_owner == id)
    }

    pub(super) fn extension_request(
        &mut self,
        generation: u64,
        id: u64,
        action: Action,
        cx: &mut Context<Self>,
    ) {
        if let Action::View(request) = action {
            let current = host_link::current_link().filter(|(g, _)| *g == generation);
            if let Some((_, client)) = current {
                let done = self.view_request(request, cx);
                client.respond(id, Ok(done.into()));
            }
            return;
        }
        self.submit_document(action, Reply::Host(generation, id), cx);
    }

    fn can_edit(&self) -> bool {
        self.modal.is_none() && !self.pending_quit && self.saving_for_quit.is_none()
    }

    pub(super) fn submit_document(&mut self, action: Action, reply: Reply, cx: &mut Context<Self>) {
        if !self.can_edit() || !reply.current() {
            reply.finish(self, None, cx);
            return;
        }
        if self.ed.writes.busy {
            self.ed.writes.pending.push_back(Box::new(move |view, cx| {
                view.submit_document(action, reply, cx)
            }));
            return;
        }
        let Some(batch) = Batch::capture(self, action, cx) else {
            reply.finish(self, None, cx);
            return;
        };
        batch.start(self);
        let check = cx.background_executor().spawn(async move { batch.check() });
        cx.spawn(async move |this, cx| {
            let done = match check.await {
                Ok(mut batch) => {
                    let ready = this
                        .read_with(cx, |view, cx| {
                            reply.current() && view.can_edit() && batch.ready(view, cx)
                        })
                        .unwrap_or(false);
                    if !ready {
                        None
                    } else if batch.writes() {
                        Some(
                            cx.background_executor()
                                .spawn(async move { batch.commit() })
                                .await,
                        )
                    } else {
                        Some((batch, Vec::new()))
                    }
                }
                Err(reason) => {
                    let _ =
                        this.update(cx, |view, _| view.push_syslog("warning", "editor", &reason));
                    None
                }
            };
            let _ = this.update(cx, |view, cx| {
                let accepted = done.and_then(|(mut batch, results)| {
                    let valid = reply.current() && batch.current(view, cx);
                    let ok = if batch.writes() {
                        // Earlier writes may have committed even on partial failure.
                        batch.install(view, results, cx) && valid
                    } else {
                        valid && view.can_edit() && batch.apply(view, cx)
                    };
                    ok.then_some(batch)
                });
                reply.finish(view, accepted.as_ref(), cx);
                view.write_finished(cx);
            });
        })
        .detach();
    }
    pub(super) fn record_editor_change(
        &mut self,
        id: gpui::EntityId,
        reload: bool,
        extension: bool,
        cx: &mut Context<Self>,
    ) {
        let ed = &mut self.ed;
        let others = ed.editor_tabs_stash.values_mut().flat_map(|(tabs, _)| tabs);
        let Some(tab) = ed
            .editor_tabs
            .iter_mut()
            .chain(others)
            .find(|tab| tab.input.entity_id() == id)
        else {
            return;
        };
        // Multiple replace_all calls can queue Change events in one update.
        // Each callback sees the latest text, so all matching echoes must be
        // ignored until a different edit or a reload retires the snapshot.
        if extension {
            tab.reported_edit = Some(tab.input.read(cx).text().clone());
        } else if !reload
            && tab
                .reported_edit
                .as_ref()
                .is_some_and(|reported| reported == tab.input.read(cx).text())
        {
            return;
        } else {
            tab.reported_edit = None;
        }
        tab.minimap_stale = true;
        tab.edit_revision += 1;
        if !reload {
            tab.dirty = true;
            self.schedule_checkpoint(cx);
        }
        self.sync_documents(cx);
        cx.notify();
    }

    // Exercise the same-turn case before GPUI can deliver either change echo.
    #[cfg(test)]
    pub(super) fn apply_before_notifications(
        &mut self,
        action: Action,
        cx: &mut Context<Self>,
    ) -> bool {
        let mut batch = Batch::capture(self, action, cx).unwrap().check().unwrap();
        batch.current(self, cx) && batch.apply(self, cx)
    }
}
