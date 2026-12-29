//! The tools that extensions add: their containers of the activity bar and of
//! the right column, each with all its views.

use serde_json::Value;

pub(super) fn dyn_tools(snap: &Value) -> Vec<crate::activity::DynTool> {
    snap.get("viewContainers")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let loc = c.get("location").and_then(Value::as_str)?;
                    if loc != "activitybar" && loc != "auxiliarybar" {
                        return None;
                    }
                    let cid = c.get("id").and_then(Value::as_str)?;
                    // ВСЕ вью контейнера, в порядке манифеста:
                    // тело панели рисует их стопкой
                    let mut views: Vec<crate::activity::DynView> = snap
                        .get("views")
                        .and_then(Value::as_array)
                        .map(|vs| {
                            vs.iter()
                                .filter(|v| {
                                    v.get("containerId").and_then(Value::as_str) == Some(cid)
                                })
                                .filter_map(|v| {
                                    Some(crate::activity::DynView {
                                        id: v.get("id").and_then(Value::as_str)?.to_string(),
                                        name: v
                                            .get("name")
                                            .and_then(Value::as_str)
                                            .unwrap_or("")
                                            .to_string(),
                                        webview: v.get("type").and_then(Value::as_str)
                                            == Some("webview"),
                                        own_head: v.get("head").and_then(Value::as_str)
                                            == Some("page"),
                                    })
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let one = views.len() == 1;
                    for view in &mut views {
                        view.own_head &= one && view.webview;
                    }
                    Some(crate::activity::DynTool {
                        id: cid.to_string(),
                        label: c
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or(cid)
                            .to_string(),
                        icon: c
                            .get("icon")
                            .and_then(Value::as_str)
                            .unwrap_or("extensions")
                            .to_string(),
                        location: loc.to_string(),
                        views,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}
