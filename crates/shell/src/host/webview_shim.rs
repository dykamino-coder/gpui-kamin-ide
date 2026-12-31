//! Общий транспорт документа: один экземпляр шима для публикации и схемы.
pub fn vscode_api_shim(view_id: &str) -> String {
    include_str!("webview_transport.js")
        .replace("/*__TAKES__*/", include_str!("webview_takes.js"))
        .replace("__VIEW__", &serde_json::json!(view_id).to_string())
        .replace(
            "__STATE_LIMIT__",
            &crate::host::webview_state::MAX_SNAPSHOT_BYTES.to_string(),
        )
}
