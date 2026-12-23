//! WS фиксирует адрес документа до очереди CEF; неизвестный/закрытый адресат получает отказ.
use serde_json::{Value, json};

pub(crate) fn route(payload: &Value) {
    let Some(batch) = payload.get("batch").and_then(Value::as_array) else {
        return;
    };
    for group in batch {
        let (Some(ids), Some(msg), Some(targets)) = (
            group.get("ids").and_then(Value::as_array),
            group.get("msg"),
            group.get("targets"),
        ) else {
            continue;
        };
        for id in ids.iter().filter_map(Value::as_str) {
            let Some(target) = targets.get(id) else {
                continue;
            };
            let envelope = json!({"owner":target["owner"], "document":target["document"], "sequence":target["sequence"], "msg":msg});
            let valid = target["owner"]
                .as_str()
                .zip(target["document"].as_str())
                .is_some_and(|(owner, document)| {
                    super::webview_owner::view_id(owner) == id
                        && super::webview_page::accepts(owner, document)
                });
            if !valid || !crate::web::enabled() {
                super::webview_page::reject(id, &envelope, "unavailable-document");
                continue;
            }
            crate::web::reveal::posted(id);
            crate::web::deliver(
                id,
                target["owner"].as_str().unwrap(),
                target["document"].as_str().unwrap(),
                json!([envelope]).to_string(),
            );
        }
    }
}
