//! Pages the extensions publish. The provider and the generation own the right to
//! publish, a revision refuses what is late. A page is never kept for the next
//! start: the host answers sooner than a stored copy could be shown and replaced.
//! The form state of a page is on disk, and one worker thread serves it.
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use smol::channel::Sender;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, mpsc};
#[derive(Clone, Debug, PartialEq)]
struct Stamp {
    provider: String,
    generation: String,
    revision: u64,
}
pub(crate) struct Pages {
    current: Mutex<HashMap<String, Stamp>>,
    recent: Mutex<std::collections::VecDeque<String>>,
    root: std::path::PathBuf,
}
enum Job {
    Restore(String),
    Forget(String),
    ForgetOwner(super::webview_owner::ViewOwnerKey),
    FlushStates(Option<mpsc::Sender<()>>),
    #[cfg(test)]
    Pause(mpsc::Sender<()>, mpsc::Receiver<()>),
}
#[path = "webview_html_cache.rs"]
mod cache;
#[path = "webview_html_dispatch.rs"]
mod dispatch;
pub(super) use dispatch::handle;
#[path = "webview_html_paths.rs"]
mod paths;
#[path = "webview_html_retention.rs"]
mod retention;
#[path = "webview_html_scan.rs"]
mod scan;
pub(super) use paths::drop_stored_pages;
pub(crate) use paths::state_path;
#[path = "webview_html_worker.rs"]
mod worker;
use worker::{Queue, start_worker};
static OWNER: OnceLock<(Arc<Pages>, Queue)> = OnceLock::new();
/// Put a barrier behind earlier page writes without retiring the queue.
#[cfg(windows)]
pub(crate) fn checkpoint(limit: std::time::Duration) -> bool {
    let Some((_, jobs)) = OWNER.get() else {
        return true;
    };
    let (tx, rx) = mpsc::channel();
    jobs.send(Job::FlushStates(Some(tx))).is_ok() && rx.recv_timeout(limit).is_ok()
}

pub(crate) fn shutdown() -> bool {
    OWNER.get().is_none_or(|(_, jobs)| jobs.shutdown())
}
fn owner() -> &'static (Arc<Pages>, Queue) {
    OWNER.get_or_init(|| {
        #[cfg(not(test))]
        let root = crate::host_link::data_dirs().1;
        #[cfg(test)]
        let root = crate::test_temp::dir("kamin-html-owner");
        let pages = Arc::new(Pages::new(root));
        let jobs = start_worker(pages.clone());
        (pages, jobs)
    })
}

fn publish(tx: &Sender<ShellEvent>, id: &str, html: String) {
    if !super::webview_owner::active(id) {
        return;
    }
    if let Err(error) = tx.try_send(ShellEvent::Term(TermEvent::WebviewHtml(id.into(), html))) {
        crate::web::startup_log(format!("[wv:html-publication-failed] view={id:?} {error}"));
    }
}

/// A view the inventory names before its extension runs: its saved form is read
/// ahead of the page.
pub(super) fn expect(id: &str, provider: &str) {
    let key = super::webview_owner::key(id);
    let (pages, jobs) = owner();
    if pages.expect(&key, provider)
        && let Err(error) = jobs.send(Job::Restore(key))
    {
        crate::web::startup_log(error);
    }
}

pub(super) fn keys() -> Vec<String> {
    owner().0.current.lock().unwrap().keys().cloned().collect()
}

pub(crate) fn restore_state(id: &str) {
    super::webview_state::storage::restore(&owner().0.root, id);
}

pub(crate) fn prepare(id: &str, html: &str) -> String {
    format!(
        "{}{}",
        super::webview_shim::vscode_api_shim(&super::webview_owner::view_id(id)),
        html
    )
}

#[cfg(test)]
#[path = "webview_html_tests.rs"]
mod tests;
#[cfg(test)]
pub(crate) use tests::verify_page_revisions;
#[cfg(test)]
#[path = "webview_round8_tests.rs"]
mod round8_tests;
#[cfg(test)]
#[path = "webview_round9_tests.rs"]
mod round9_tests;
