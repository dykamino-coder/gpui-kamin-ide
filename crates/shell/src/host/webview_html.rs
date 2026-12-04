//! Единственный владелец HTML-кэша: поставщик и поколение разрешают публикацию,
//! ревизия отменяет устаревшие I/O. Диск обслуживает один поток, никогда кадр UI.
use super::events::TermEvent;
use crate::host_link::ShellEvent;
use serde_json::Value;
use smol::channel::Sender;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, mpsc};
#[derive(Clone, Debug, PartialEq)]
struct Stamp {
    provider: String,
    generation: String,
    revision: u64,
}
pub(crate) struct HtmlCache {
    current: Mutex<HashMap<String, Stamp>>,
    latest: Mutex<HashMap<String, (String, Arc<str>)>>,
    root: std::path::PathBuf,
}
enum Job {
    Load(String, Stamp, Sender<ShellEvent>),
    Save(String),
    Forget(String, String),
    ForgetOwner(super::webview_owner::ViewOwnerKey),
    #[cfg(test)]
    Pause(mpsc::Sender<()>, mpsc::Receiver<()>),
}
#[path = "webview_html_cache.rs"]
mod cache;
#[path = "webview_html_claim.rs"]
mod claim;
#[path = "webview_html_paths.rs"]
mod paths;
#[path = "webview_html_scan.rs"]
mod scan;
#[path = "webview_html_storage.rs"]
mod storage;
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
        if let Err(error) = jobs.send(Job::Load(id.into(), stamp, tx.clone())) {
            crate::web::startup_log(error);
        }
    }
}

pub(super) fn keys() -> Vec<String> {
    owner().0.current.lock().unwrap().keys().cloned().collect()
}

pub(super) fn handle(tx: &Sender<ShellEvent>, channel: &str, payload: &Value) -> bool {
    if !matches!(
        channel,
        "kamin:webviewView:identity" | "kamin:webviewView:html" | "kamin:webviewView:forget"
    ) {
        return false;
    }
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let provider = payload.get("provider").and_then(Value::as_str);
    if channel == "kamin:webviewView:forget" {
        if let (Some(provider), Some(extension)) =
            (provider, payload.get("extensionId").and_then(Value::as_str))
        {
            let (cache, jobs) = owner();
            for key in super::webview_owner::owned_keys(extension, provider, id) {
                cache.forget(&key, provider, || {
                    jobs.forget(&key, provider);
                    crate::host_link::view_resolution()
                        .lock()
                        .unwrap()
                        .forget(&key);
                    if let Err(error) =
                        tx.try_send(ShellEvent::Term(TermEvent::WebviewForgotten(key.clone())))
                    {
                        crate::web::startup_log(format!(
                            "[wv:forget-publication-failed] view={id:?} {error}"
                        ));
                    }
                });
            }
            // Uninstall is an owner-wide barrier, including unopened projects.
            // The worker enumerates disk keys; the UI never performs disk I/O.
            if let Err(error) = jobs.send(Job::ForgetOwner(super::webview_owner::ViewOwnerKey(
                extension.into(),
                provider.into(),
                id.into(),
                None,
            ))) {
                crate::web::startup_log(error);
            }
        }
        return true;
    }
    if !super::connect::webview_known(id) {
        return true;
    }
    let Some(key) =
        super::webview_owner::identity(payload, channel == "kamin:webviewView:identity")
    else {
        return true;
    };
    let id = key.as_str();
    let generation = payload.get("generation").and_then(Value::as_str);
    if channel == "kamin:webviewView:identity" {
        if let (Some(provider), Some(generation)) = (provider, generation) {
            super::webview_state::bind_project(
                id,
                provider,
                payload.get("project").cloned().unwrap_or(Value::Null),
            );
            let (cache, jobs) = owner();
            if let Some(stamp) = cache.begin(id, provider, generation) {
                if let Err(error) = jobs.send(Job::Load(id.into(), stamp, tx.clone())) {
                    crate::web::startup_log(error);
                }
            }
        }
        return true;
    }
    let html = payload
        .get("html")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if let (Some(provider), Some(generation), Some(revision)) = (
        provider,
        generation,
        payload.get("revision").and_then(Value::as_u64),
    ) {
        let (cache, jobs) = owner();
        let stamp = Stamp {
            provider: provider.into(),
            generation: generation.into(),
            revision,
        };
        let shared: Arc<str> = Arc::from(html);
        let publication = prepare(id, html);
        cache.accept_shared(id, &stamp, shared.clone(), || {
            // Очередь и публикация в UI следуют порядку принятых ревизий.
            if let Err(error) = jobs.send(Job::Save(id.into())) {
                crate::web::startup_log(error);
            }
            if crate::host_link::view_resolution()
                .lock()
                .unwrap()
                .accept_shared(id, shared)
            {
                publish(tx, id, publication);
            }
        });
    }
    true
}

fn prepare(id: &str, html: &str) -> String {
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
#[path = "webview_html_lifecycle_tests.rs"]
mod lifecycle_tests;
#[cfg(test)]
#[path = "webview_html_ownership_tests.rs"]
mod ownership_tests;
