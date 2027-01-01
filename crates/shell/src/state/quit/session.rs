//! Windows asks before Chromium or GPUI can exit. Keep the window and its
//! services live until the decision, even when a writer times out.
use super::*;
use crate::host::{webview_html, webview_journal, webview_state};

const BUDGET: Duration = Duration::from_secs(4);

pub(super) fn install(view: &gpui::Entity<RootView>, cx: &gpui::App) {
    let root = view.downgrade();
    let app = cx.to_async();
    let mut query = Query::default();
    gpui_windows::on_session_query(move |requested| {
        query.handle(requested, crate::shutdown::session_saved, || {
            let deadline = Instant::now() + BUDGET;
            let saved = app
                .try_update(|cx| {
                    root.update(cx, |root, cx| checkpoint(root, cx, deadline))
                        .unwrap_or(false)
                })
                .unwrap_or(false);
            crate::web::startup_log(format!("[session] save confirmed={saved}"));
            saved && Instant::now() < deadline
        });
    });
}

#[derive(Default)]
struct Query {
    confirmed: bool,
}

impl Query {
    fn handle(&mut self, requested: bool, mut mark: impl FnMut(bool), save: impl FnOnce() -> bool) {
        // Cancellation or a new attempt invalidates the previous receipt.
        if std::mem::take(&mut self.confirmed) {
            mark(false);
        }
        if requested && save() {
            // Chromium may terminate the process before GPUI gets ENDSESSION.
            mark(true);
            self.confirmed = true;
        }
    }
}

#[allow(
    clippy::disallowed_methods,
    reason = "Native synchronous callback outside the GPUI executor"
)]
fn checkpoint(root: &mut RootView, cx: &gpui::App, deadline: Instant) -> bool {
    root.checkpoint(cx);
    let journal = root.ed.owners.journal.flush();
    let link = host_link::current_link();
    let host = link.as_ref().map(|(_, client)| &**client);
    let remaining = || deadline.saturating_duration_since(Instant::now());
    // A silent renderer must not prevent the session and editor saves.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let remaining = || deadline.saturating_duration_since(Instant::now());
        let pages = crate::web::handoff::checkpoint::capture(deadline);
        let state = webview_state::flush(remaining());
        let archived = webview_html::checkpoint(remaining());
        let frames = webview_journal::settled(remaining());
        crate::web::startup_log(format!(
            "[session] pages={pages} state={state} archive={archived} frames={frames}"
        ));
        let _ = tx.send(pages && state && archived && frames);
    });
    let pause = async |time| {
        smol::Timer::after(time).await;
    };
    let saved = smol::block_on(smol::future::or(
        async {
            let typed = typed::unsaved(host, deadline, &pause).await;
            let session = match host {
                Some(client) => {
                    save(
                        client,
                        root.quit_session(),
                        json!(root.layout),
                        deadline,
                        &pause,
                    )
                    .await
                }
                None => false,
            };
            let local = crate::file_writer::flush_before(deadline, &pause).await;
            let editor = written(journal, deadline, &pause).await;
            session && local && editor && root.unsaved_chats(typed).is_empty()
        },
        async {
            smol::Timer::at(deadline).await;
            false
        },
    ));
    let pages = rx.recv_timeout(remaining()) == Ok(true);
    let same_host = link.map(|(generation, _)| generation)
        == host_link::current_link().map(|(generation, _)| generation);
    pages && saved && same_host && !root.ed.writes.busy && crate::web::held::unsaved().is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_rearms_crash_reporting_and_a_timeout_never_reuses_success() {
        let mut query = Query::default();
        let mut records = Vec::new();
        query.handle(true, |ok| records.push(ok), || true);
        assert_eq!(records, [true]);
        query.handle(
            false,
            |ok| records.push(ok),
            || panic!("cancel must not save"),
        );
        assert_eq!(records, [true, false]);
        query.handle(true, |ok| records.push(ok), || true);
        query.handle(true, |ok| records.push(ok), || false);
        assert_eq!(records, [true, false, true, false]);
    }
}
