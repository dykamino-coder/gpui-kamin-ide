//! Жизненный цикл редакторской страницы: короткий id никогда не заменяет владельца.
use crate::host_link::ShellEvent;
use serde_json::Value;
use smol::channel::Sender;

pub(crate) fn handle(tx: &Sender<ShellEvent>, channel: &str, value: &Value) -> bool {
    if !matches!(
        channel,
        "kamin:webview:create"
            | "kamin:webview:modal"
            | "kamin:webview:html"
            | "kamin:webview:title"
            | "kamin:webview:reveal"
            | "kamin:webview:dispose"
            | "kamin:webview:options"
    ) {
        return false;
    }
    let Some(id) = value["id"].as_str() else {
        return true;
    };
    let Some(owner) = value["owner"].as_str() else {
        return true;
    };
    if channel == "kamin:webview:create" {
        if !matches!(value["kind"].as_str(), Some("editor" | "modal"))
            || !super::webview_page::register_editor(id, owner)
        {
            return true;
        }
        super::webview_state::bind(owner, value["provider"].as_str().unwrap_or("anonymous"));
        super::webview_page::retain(id, value["retainContextWhenHidden"] == true);
        super::webview_state::seed(owner, value.get("initialState").cloned());
    } else if super::webview_page::editor_owner(id).as_deref() != Some(owner) {
        return true;
    }
    let roots = value["localResourceRoots"]
        .as_array()
        .map(|v| {
            v.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    match channel {
        "kamin:webview:html" => {
            let Some(document) = value["document"].as_str() else {
                return true;
            };
            super::webview_page::publish(owner, document, roots);
            let html = super::webview_html::prepare(id, value["html"].as_str().unwrap_or_default());
            crate::host::webview_documents::stage_html(owner, html);
        }
        "kamin:webview:create" | "kamin:webview:options" => {
            super::webview_page::grant(owner, roots);
            if value["kind"] == "modal" {
                super::webview_page::mark_modal(owner);
            }
        }
        "kamin:webview:dispose" => close(id),
        _ => {}
    }
    let _ = tx.try_send(ShellEvent::HostEvent(channel.into(), value.clone()));
    true
}

pub(crate) fn close(id: &str) {
    let owner = super::webview_owner::key(id);
    VIEW_STATES.lock().unwrap().remove(&owner);
    // У одноразового диалога нет повторного resolve. Ожидание снимка
    // от уже скрытой страницы может навсегда удержать её renderer.
    if super::webview_page::is_modal(id) {
        crate::web::modal::dispose(id, &owner);
        crate::host::webview_documents::drop_html(&owner);
        super::webview_state::forget(&owner);
        return;
    }
    crate::web::dispose_then(id, move || {
        crate::host::webview_documents::drop_html(&owner);
        super::webview_state::forget(&owner);
    });
}

type ViewStates = std::collections::HashMap<String, (bool, bool, i64)>;
static VIEW_STATES: std::sync::LazyLock<std::sync::Mutex<ViewStates>> =
    std::sync::LazyLock::new(Default::default);
pub(crate) fn view_state(id: &str, active: bool, visible: bool, column: i64) {
    let owner = super::webview_owner::key(id);
    if VIEW_STATES
        .lock()
        .unwrap()
        .insert(owner, (active, visible, column))
        == Some((active, visible, column))
    {
        return;
    }
    if let Some(c) = crate::host_link::client() {
        c.send(
            "kamin:webview:viewState",
            vec![
                serde_json::json!(id),
                serde_json::json!(active),
                serde_json::json!(visible),
                serde_json::json!(column),
            ],
        );
    }
}
