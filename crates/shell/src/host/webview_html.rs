//! Единственный владелец HTML-кэша: поставщик и поколение разрешают публикацию,
//! ревизия отменяет устаревшие I/O. Диск обслуживает один поток, никогда кадр UI.

use super::events::TermEvent;
use crate::host_link::ShellEvent;
use serde_json::Value;
use smol::channel::Sender;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, mpsc};

#[derive(Clone, PartialEq)]
struct Stamp {
    provider: String,
    generation: String,
    revision: u64,
}
pub(crate) struct HtmlCache {
    current: Mutex<HashMap<String, Stamp>>,
    root: std::path::PathBuf,
}
enum Job {
    Load(String, Stamp, Sender<ShellEvent>),
    Save(String, Stamp, String),
    #[cfg(test)]
    Pause(mpsc::Sender<()>, mpsc::Receiver<()>),
}

fn owner() -> &'static (Arc<HtmlCache>, mpsc::Sender<Job>) {
    static OWNER: OnceLock<(Arc<HtmlCache>, mpsc::Sender<Job>)> = OnceLock::new();
    OWNER.get_or_init(|| {
        let cache = Arc::new(HtmlCache {
            current: Mutex::default(),
            #[cfg(not(test))]
            root: crate::host_link::data_dirs().1,
            #[cfg(test)]
            root: std::env::temp_dir().join(format!("kamin-html-owner-{}", std::process::id())),
        });
        let tx = start_worker(cache.clone());
        (cache, tx)
    })
}

fn start_worker(worker: Arc<HtmlCache>) -> mpsc::Sender<Job> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for job in rx {
            let result = match job {
                Job::Load(id, stamp, tx) => worker.load(&id, &stamp, &tx),
                Job::Save(id, stamp, html) => worker.save(&id, &stamp, &html),
                #[cfg(test)]
                Job::Pause(entered, resume) => {
                    let _ = entered.send(());
                    let _ = resume.recv();
                    Ok(())
                }
            };
            if let Err(error) = result {
                eprintln!("[wv:html-cache] {error}");
            }
        }
    });
    tx
}

impl HtmlCache {
    fn begin(&self, id: &str, provider: &str, generation: &str) -> Option<Stamp> {
        let stamp = Stamp {
            provider: provider.into(),
            generation: generation.into(),
            revision: 0,
        };
        let mut current = self.current.lock().unwrap();
        if current
            .get(id)
            .is_some_and(|old| old.provider == provider && old.generation == generation)
        {
            return None;
        }
        current.insert(id.into(), stamp.clone());
        Some(stamp)
    }

    fn accept(&self, id: &str, stamp: &Stamp, publish: impl FnOnce()) -> bool {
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
        publish();
        true
    }

    fn path(&self, id: &str, provider: &str) -> std::path::PathBuf {
        // Hex encoding is injective and cannot introduce path separators.
        let key = format!("{}\0{provider}\0{id}", env!("CARGO_PKG_VERSION"));
        let key: String = key.bytes().map(|b| format!("{b:02x}")).collect();
        // Avoid Windows component limits for long extension paths.
        key.as_bytes()
            .chunks(100)
            .fold(self.root.join("webview-html-v2"), |path, part| {
                path.join(std::str::from_utf8(part).unwrap())
            })
            .join("snapshot.json")
    }

    fn load(&self, id: &str, stamp: &Stamp, tx: &Sender<ShellEvent>) -> Result<(), String> {
        if self.current.lock().unwrap().get(id) != Some(stamp) {
            return Ok(());
        }
        let path = self.path(id, &stamp.provider);
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(format!("read {}: {error}", path.display())),
        };
        let snapshot: Value =
            serde_json::from_str(&text).map_err(|e| format!("decode {}: {e}", path.display()))?;
        let html = snapshot
            .get("html")
            .and_then(Value::as_str)
            .ok_or("HTML snapshot has no document")?;
        let current = self.current.lock().unwrap();
        if current.get(id) == Some(stamp) {
            publish(tx, id, html.to_string());
        }
        Ok(())
    }

    fn save(&self, id: &str, stamp: &Stamp, html: &str) -> Result<(), String> {
        if self.current.lock().unwrap().get(id) != Some(stamp) {
            return Ok(());
        }
        let path = self.path(id, &stamp.provider);
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let snapshot = serde_json::json!({ "generation": stamp.generation, "revision": stamp.revision, "html": html });
        let result = (|| {
            std::fs::create_dir_all(path.parent().unwrap())?;
            std::fs::write(&tmp, snapshot.to_string())?;
            // Один worker сохраняет порядок rename. Никогда не держим
            // current через I/O: принятый HTML публикуется независимо от диска.
            let still_current = self.current.lock().unwrap().get(id) == Some(stamp);
            if still_current {
                std::fs::rename(&tmp, &path)?;
            }
            Ok::<_, std::io::Error>(())
        })();
        if tmp.exists() {
            let _ = std::fs::remove_file(&tmp);
        }
        result.map_err(|e| format!("write {}: {e}", path.display()))
    }
}

fn publish(tx: &Sender<ShellEvent>, id: &str, html: String) {
    let html = format!("{}{}", crate::ui::chat_webview::vscode_api_shim(id), html);
    let _ = tx.try_send(ShellEvent::Term(TermEvent::WebviewHtml(id.into(), html)));
}

pub(super) fn handle(tx: &Sender<ShellEvent>, channel: &str, payload: &Value) -> bool {
    if !matches!(
        channel,
        "kamin:webviewView:identity" | "kamin:webviewView:html"
    ) {
        return false;
    }
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !super::connect::webview_known(id) {
        return true;
    }
    let provider = payload.get("provider").and_then(Value::as_str);
    let generation = payload.get("generation").and_then(Value::as_str);
    if channel == "kamin:webviewView:identity" {
        if let (Some(provider), Some(generation)) = (provider, generation) {
            let (cache, jobs) = owner();
            if let Some(stamp) = cache.begin(id, provider, generation) {
                let _ = jobs.send(Job::Load(id.into(), stamp, tx.clone()));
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
        cache.accept(id, &stamp, || {
            // Queue and UI publication share the accepted revision order.
            let _ = jobs.send(Job::Save(id.into(), stamp.clone(), html.into()));
            if crate::host_link::view_resolution()
                .lock()
                .unwrap()
                .accept_html(id, html)
            {
                publish(tx, id, html.into());
            }
        });
    }
    true
}

#[cfg(test)]
#[path = "webview_html_tests.rs"]
mod tests;
#[cfg(test)]
pub(crate) use tests::verify_cache_revisions;
