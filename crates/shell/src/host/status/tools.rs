//! The tools that extensions add: their containers of the activity bar and of
//! the right column, each with all its views.

use serde_json::Value;

pub(super) fn dyn_tools(snap: &Value) -> Vec<crate::activity::DynTool> {
    let views = super::registry::rows(&snap["views"]);
    super::registry::rows(&snap["viewContainers"])
        .iter()
        .filter_map(|container| {
            let loc = container["location"].as_str()?;
            if loc != "activitybar" && loc != "auxiliarybar" {
                return None;
            }
            let id = container["id"].as_str()?;
            // All views in manifest order. Only a lone webview can own the header.
            let mut children: Vec<_> = views
                .iter()
                .filter(|view| view["containerId"].as_str() == Some(id))
                .filter_map(|view| {
                    Some(crate::activity::DynView {
                        id: view["id"].as_str()?.into(),
                        name: view["name"].as_str().unwrap_or_default().into(),
                        webview: view["type"].as_str() == Some("webview"),
                        own_head: view["head"].as_str() == Some("page"),
                    })
                })
                .collect();
            let one = children.len() == 1;
            for view in &mut children {
                view.own_head &= one && view.webview;
            }
            Some(crate::activity::DynTool {
                id: id.into(),
                label: container["title"].as_str().unwrap_or(id).into(),
                icon: container["icon"].as_str().unwrap_or("extensions").into(),
                location: loc.into(),
                views: children,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::dyn_tools;
    use serde_json::json;

    #[test]
    fn only_a_single_valid_webview_can_supply_its_header() {
        let mut snap = json!({
            "viewContainers": [{"id":"a","location":"activitybar"},{"id":"b","location":"panel"}],
            "views": [
                {"containerId":"a","head":"page"},
                {"containerId":"a","id":"first","head":"page","type":"webview"}
            ]
        });
        let tools = dyn_tools(&snap);
        assert_eq!(tools.len(), 1);
        assert!(tools[0].views[0].own_head);
        snap["views"][0]["id"] = json!("second");
        let views = &dyn_tools(&snap)[0].views;
        assert_eq!(views[0].id, "second");
        assert_eq!(views[1].id, "first");
        assert!(!views.iter().any(|view| view.own_head));
    }
}
