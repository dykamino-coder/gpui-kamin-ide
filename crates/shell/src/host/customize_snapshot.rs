//! Страницы Customize из снапшота реестра вью.

use crate::events::{CzContainer, CzPage};
use crate::host::connect::register_dynamic_webview;
use serde_json::Value;

/// Contributed-страницы Customize из снапшота реестра: вью, чей контейнер
/// объявлен с `location = "customize"`. Каждый id сразу регистрируется как
/// известный вебвью — иначе `webview_known` отсеет и его HTML, и сообщения.
pub(crate) fn customize_pages_from(snap: &Value) -> Vec<CzContainer> {
    let empty: Vec<Value> = Vec::new();
    let views = snap
        .get("views")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let mut out: Vec<CzContainer> = Vec::new();
    let Some(containers) = snap.get("viewContainers").and_then(Value::as_array) else {
        return out;
    };
    // Оригинал (`CustomizeMode.tsx:82`) рисует УЗЕЛ НА КАЖДЫЙ customize-контейнер
    for c in containers
        .iter()
        .filter(|c| c.get("location").and_then(Value::as_str) == Some("customize"))
    {
        out.extend(container(c, |id| {
            let own = |v: &&Value| v.get("containerId").and_then(Value::as_str) == Some(id);
            views.iter().filter(own).collect()
        }));
    }
    out
}

/// Контейнер Customize, как его объявляют и манифест, и реестр. `views` — вью
/// контейнера по его id; каждое сразу становится известным вебвью.
pub(super) fn container<'a>(
    declared: &Value,
    views: impl FnOnce(&str) -> Vec<&'a Value>,
) -> Option<CzContainer> {
    let text = |from: &Value, key: &str, absent: &str| {
        let text = from.get(key).and_then(Value::as_str);
        text.unwrap_or(absent).to_string()
    };
    let id = declared.get("id").and_then(Value::as_str)?;
    let page = |view: &Value| {
        let id = view.get("id").and_then(Value::as_str)?;
        register_dynamic_webview(id);
        Some(CzPage {
            id: id.to_string(),
            name: text(view, "name", id),
            icon: text(view, "icon", "circle-small"),
        })
    };
    Some(CzContainer {
        id: id.to_string(),
        title: text(declared, "title", id),
        icon: text(declared, "icon", "circle-small"),
        views: views(id).into_iter().filter_map(page).collect(),
    })
}
