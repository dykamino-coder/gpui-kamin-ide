//! Единственный владелец HTML-кэша: поставщик и поколение разрешают публикацию,
//! ревизия отменяет устаревшие I/O. Диск обслуживает один поток, никогда кадр UI.
use super::events::TermEvent;
use crate::host_link::ShellEvent;
use smol::channel::Sender;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, mpsc};
#[derive(Clone, Debug, PartialEq)]
struct Stamp {
    provider: String,
    generation: String,
    installation: Option<String>,
    revision: u64,
}
pub(crate) struct HtmlCache {
    current: Mutex<HashMap<String, Stamp>>,
    latest: Mutex<HashMap<String, (Stamp, Arc<str>)>>,
    recent: Mutex<std::collections::VecDeque<String>>,
    root: std::path::PathBuf,
}
enum Job {
    Load(String, Stamp, Sender<ShellEvent>),
    Save(String),
    Forget(String, String),
    ForgetOwner(super::webview_owner::ViewOwnerKey),
    FlushStates,
    #[cfg(test)]
    Pause(mpsc::Sender<()>, mpsc::Receiver<()>),
}
#[path = "webview_html_cache.rs"]
mod cache;
#[path = "webview_html_dispatch.rs"]
mod dispatch;
#[path = "webview_html_installation.rs"]
mod installation;
pub(super) use dispatch::handle;
#[path = "webview_html_claim.rs"]
mod claim;
#[path = "webview_html_paths.rs"]
mod paths;
#[path = "webview_html_retention.rs"]
mod retention;
#[path = "webview_html_scan.rs"]
mod scan;
#[path = "webview_html_storage.rs"]
mod storage;
pub(crate) use paths::state_path;
pub(crate) use storage::restore_state;
#[path = "webview_html_worker.rs"]
mod worker;
use worker::{Queue, start_worker};
pub(super) fn claim_legacy(data: &std::path::Path, cache: &std::path::Path) {
    claim::claim_legacy(data, cache);
}
pub(super) fn claim_legacy_views(
    data: &std::path::Path,
    cache: &std::path::Path,
    views: HashMap<String, (String, String)>,
) {
    claim::capture_views(data, cache, views);
}
static OWNER: OnceLock<(Arc<HtmlCache>, Queue)> = OnceLock::new();
pub(crate) fn shutdown() {
    if let Some((_, jobs)) = OWNER.get() {
        jobs.shutdown();
    }
}
fn owner() -> &'static (Arc<HtmlCache>, Queue) {
    OWNER.get_or_init(|| {
        let cache = Arc::new(HtmlCache {
            current: Mutex::default(),
            latest: Mutex::default(),
            recent: Mutex::default(),
            #[cfg(not(test))]
            root: crate::host_link::data_dirs().1,
            #[cfg(test)]
            root: std::env::temp_dir().join(format!("kamin-html-owner-{}", std::process::id())),
        });
        let tx = start_worker(cache.clone());
        (cache, tx)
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

pub(super) fn bootstrap(id: &str, provider: &str, tx: &Sender<ShellEvent>) {
    let key = super::webview_owner::key(id);
    let id = key.as_str();
    let (cache, jobs) = owner();
    if let Some(stamp) = cache
        .cold(id, provider)
        .or_else(|| cache.current.lock().unwrap().get(id).cloned())
    {
        if !cache.publish_resident(id, &stamp, tx)
            && let Err(error) = jobs.send(Job::Load(id.into(), stamp, tx.clone()))
        {
            crate::web::startup_log(error);
        }
    }
}

pub(super) fn keys() -> Vec<String> {
    owner().0.current.lock().unwrap().keys().cloned().collect()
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
pub(crate) use tests::verify_cache_revisions;
#[cfg(test)]
#[path = "webview_html_installation_tests.rs"]
mod installation_tests;
#[cfg(test)]
#[path = "webview_html_lifecycle_tests.rs"]
mod lifecycle_tests;
#[cfg(test)]
#[path = "webview_html_ownership_tests.rs"]
mod ownership_tests;
#[cfg(test)]
#[path = "webview_round8_tests.rs"]
mod round8_tests;
#[cfg(test)]
#[path = "webview_round9_tests.rs"]
mod round9_tests;
