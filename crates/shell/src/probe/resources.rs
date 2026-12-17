//! Снимок ресурсов для проверки плато без накопления истории измерений.
use serde_json::{Value, json};

#[cfg(windows)]
#[path = "resources_process.rs"]
mod process;

pub(crate) fn snapshot() -> Value {
    let (retained, visited) = crate::ui::focus_ring::debug_counts();
    let [pages, retained_pages, editors] = crate::host::webview_page::resource_counts();
    let [states] = crate::host::webview_state::resource_counts();
    #[cfg(windows)]
    let process = match process::snapshot() {
        Ok(value) => value,
        Err(error) => json!({"error": error.to_string()}),
    };
    #[cfg(not(windows))]
    let process = json!({"error": "windows only"});
    json!({
        "ok": true,
        "process": process,
        "focus": {
            "retained": retained, "visited": visited,
            "begin_frame_ns": crate::ui::focus_ring::begin_frame_ns()
        },
        "host": {
            "pages": pages, "retained_pages": retained_pages,
            "editors": editors, "states": states
        },
        "web": crate::web::resource_counts::snapshot()
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn resources_command_routes_to_the_snapshot_without_a_window() {
        let result =
            crate::probe::cmds::inspect::handle_inspect("resources", &serde_json::json!({}))
                .expect("recognized command");
        assert_eq!(result["ok"], true);
        assert!(result["host"]["pages"].is_number());
        assert!(result["web"]["frames"].is_number());
        assert!(result["focus"]["visited"].is_number());
    }
}
