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
    #[cfg(test)]
    Pause(mpsc::Sender<()>, mpsc::Receiver<()>),
}
#[path = "webview_html_paths.rs"]
mod paths;
#[path = "webview_html_storage.rs"]
mod storage;
#[path = "webview_html_worker.rs"]
mod worker;
use worker::{Queue, start_worker};
fn owner() -> &'static (Arc<HtmlCache>, Queue) {
    static OWNER: OnceLock<(Arc<HtmlCache>, Queue)> = OnceLock::new();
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
impl HtmlCache {
    fn begin(&self, id: &str, provider: &str, generation: &str) -> Option<Stamp> {
        let mut current = self.current.lock().unwrap();
        let stamp = Stamp {
            provider: provider.into(),
            generation: generation.into(),
            revision: 0,
        };
        if current
            .get(id)
            .is_some_and(|old| old.provider == provider && old.generation == generation)
        {
            return None;
        }
        super::webview_state::bind(id, provider);
        current.insert(id.into(), stamp.clone());
        self.latest
            .lock()
            .unwrap()
            .retain(|key, (owner, _)| key != id || owner == provider);
        Some(stamp)
    }

    fn cold(&self, id: &str, provider: &str) -> Option<Stamp> {
        let mut current = self.current.lock().unwrap();
        if current.contains_key(id) {
            return None;
        }
        let stamp = Stamp {
            provider: provider.into(),
            generation: "cold-inventory".into(),
            revision: 0,
        };
        super::webview_state::bind(id, provider);
        current.insert(id.into(), stamp.clone());
        Some(stamp)
    }

    fn forget(&self, id: &str, provider: &str, publish: impl FnOnce()) -> bool {
        let mut current = self.current.lock().unwrap();
        if current.get(id).is_some_and(|s| s.provider == provider) {
            current.remove(id);
            self.latest.lock().unwrap().remove(id);
            super::webview_state::forget(id);
            publish();
            return true;
        }
        false
    }

    #[cfg(test)]
    fn accept(&self, id: &str, stamp: &Stamp, html: &str, publish: impl FnOnce()) -> bool {
        self.accept_shared(id, stamp, Arc::from(html), publish)
    }

    fn accept_shared(
        &self,
        id: &str,
        stamp: &Stamp,
        html: Arc<str>,
        publish: impl FnOnce(),
    ) -> bool {
        let mut current = self.current.lock().unwrap();
        let Some(old) = current.get_mut(id) else {
            return false;
        };
        if old.provider != stamp.provider
            || old.generation != stamp.generation
            || old.revision >= stamp.revision
        {
            return false;
        }
        *old = stamp.clone();
        self.latest
            .lock()
            .unwrap()
            .insert(id.into(), (stamp.provider.clone(), html));
        publish();
        true
    }
}

fn publish(tx: &Sender<ShellEvent>, id: &str, html: String) {
    if let Err(error) = tx.try_send(ShellEvent::Term(TermEvent::WebviewHtml(id.into(), html))) {
        crate::web::startup_log(format!("[wv:html-publication-failed] view={id:?} {error}"));
    }
}

pub(super) fn bootstrap(id: &str, provider: &str, tx: &Sender<ShellEvent>) {
    let (cache, jobs) = owner();
    if let Some(stamp) = cache.cold(id, provider) {
        if let Err(error) = jobs.send(Job::Load(id.into(), stamp, tx.clone())) {
            crate::web::startup_log(error);
        }
    }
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
        if let Some(provider) = provider {
            let (cache, jobs) = owner();
            cache.forget(id, provider, || {
                jobs.forget(id, provider);
                super::connect::dynamic_webviews()
                    .lock()
                    .unwrap()
                    .remove(id);
                crate::host_link::view_resolution()
                    .lock()
                    .unwrap()
                    .forget(id);
                if let Err(error) =
                    tx.try_send(ShellEvent::Term(TermEvent::WebviewForgotten(id.into())))
                {
                    crate::web::startup_log(format!(
                        "[wv:forget-publication-failed] view={id:?} {error}"
                    ));
                }
            });
        }
        return true;
    }
    if !super::connect::webview_known(id) {
        return true;
    }
    let generation = payload.get("generation").and_then(Value::as_str);
    if channel == "kamin:webviewView:identity" {
        if let (Some(provider), Some(generation)) = (provider, generation) {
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
    format!("{}{}", super::webview_shim::vscode_api_shim(id), html)
}

#[cfg(test)]
#[path = "webview_html_tests.rs"]
mod tests;
#[cfg(test)]
pub(crate) use tests::verify_cache_revisions;
#[cfg(test)]
#[path = "webview_html_lifecycle_tests.rs"]
mod lifecycle_tests;
