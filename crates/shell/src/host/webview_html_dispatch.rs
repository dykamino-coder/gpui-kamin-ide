//! Протокол HTML использует общий ключ владельца для регистрации, публикации и удаления.
use super::*;
use crate::host;
use serde_json::Value;

pub(crate) fn handle(tx: &Sender<ShellEvent>, channel: &str, payload: &Value) -> bool {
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
            host::webview_owner::revoke(extension, provider, id);
            for key in host::webview_owner::owned_keys(extension, provider, id) {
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
            if let Err(error) = jobs.send(Job::ForgetOwner(host::webview_owner::ViewOwnerKey(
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
    if !host::connect::webview_known(id) {
        return true;
    }
    let Some(key) = host::webview_owner::identity(payload, channel == "kamin:webviewView:identity")
    else {
        return true;
    };
    let id = key.as_str();
    let generation = payload.get("generation").and_then(Value::as_str);
    let installation = payload.get("installation").and_then(Value::as_str);
    if channel == "kamin:webviewView:identity" {
        if let (Some(provider), Some(generation)) = (provider, generation) {
            host::webview_state::bind_project(
                id,
                provider,
                payload.get("project").cloned().unwrap_or(Value::Null),
            );
            let (cache, jobs) = owner();
            if let Some(stamp) = cache.begin_installation(id, provider, generation, installation) {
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
            installation: installation.map(str::to_owned),
            revision,
        };
        let shared: Arc<str> = Arc::from(html);
        let publication = prepare(id, html);
        cache.accept_shared(id, &stamp, shared.clone(), || {
            // Адрес документа меняется атомарно с принятой публикацией.
            let document = payload
                .get("document")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{generation}:{revision}"));
            let roots = payload
                .get("localResourceRoots")
                .and_then(Value::as_array)
                .map(|values| {
                    values
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            host::webview_page::publish(id, &document, roots);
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
