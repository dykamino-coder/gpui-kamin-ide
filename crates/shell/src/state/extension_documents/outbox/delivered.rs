//! The snapshot of a document the host was given last.
use super::Stamp;
use gpui_component::input::Rope;
use kamin_ws::WsClient;
use serde_json::{Value, json};

pub(super) struct Delivered {
    pub stamp: Stamp,
    pub text: Rope,
    pub writable: Option<bool>,
    pub acknowledged: bool,
    pub saved: bool,
}

impl Delivered {
    pub fn publish(&mut self, client: &WsClient, uri: &str, retry: bool) -> bool {
        if self.acknowledged {
            return true;
        }
        let attempt = || {
            let doc = json!({
                "uri":uri,
                "version":self.stamp.version,
                "languageId":crate::file_names::editor_lang(uri),
                "dirty":self.stamp.dirty,
                "complete":self.writable.unwrap_or(false),
                "content":self.text.to_string(),
            });
            client
                .request("kamin:doc:open", vec![doc, json!(self.stamp.owner)])
                .is_ok_and(|value| !matches!(value, Value::Bool(false)))
        };
        self.acknowledged = attempt() || (retry && attempt());
        self.acknowledged
    }
}
