//! Модель редакторских вкладок. Выбор вкладки и фокус группы — разные состояния.
use serde_json::Value;
use std::collections::BTreeMap;
#[derive(Clone, Debug)]
pub(crate) struct Panel {
    pub id: String,
    pub owner: String,
    pub title: String,
    pub column: i64,
    pub retained: bool,
}
#[derive(Default)]
pub(crate) struct Panels {
    pub tabs: Vec<Panel>,
    pub selected: BTreeMap<i64, String>,
    pub focused: Option<i64>,
}
impl Panels {
    pub fn apply(&mut self, channel: &str, v: &Value) {
        let Some(id) = v["id"].as_str() else { return };
        if channel == "kamin:webview:create" {
            let Some(owner) = v["owner"].as_str() else {
                return;
            };
            if self.tabs.iter().any(|p| p.id == id) {
                return;
            }
            let column = self.column(v["viewColumn"].as_i64());
            self.tabs.push(Panel {
                id: id.into(),
                owner: owner.into(),
                title: v["title"].as_str().unwrap_or("").into(),
                column,
                retained: v["retainContextWhenHidden"] == true,
            });
            self.select(id, v["preserveFocus"] == true);
            return;
        }
        let Some(i) = self
            .tabs
            .iter()
            .position(|p| p.id == id && Some(p.owner.as_str()) == v["owner"].as_str())
        else {
            return;
        };
        match channel {
            "kamin:webview:title" => self.tabs[i].title = v["title"].as_str().unwrap_or("").into(),
            "kamin:webview:reveal" => {
                let old = self.tabs[i].column;
                let column = self.column(v["viewColumn"].as_i64());
                self.tabs[i].column = column;
                if self.selected.get(&old).is_some_and(|s| s == id) {
                    self.selected.remove(&old);
                }
                self.select(id, v["preserveFocus"] == true);
                self.fill(old);
            }
            "kamin:webview:dispose" => self.remove(id),
            _ => {}
        }
    }
    fn column(&self, requested: Option<i64>) -> i64 {
        match requested {
            Some(-2) => self.selected.keys().next_back().copied().unwrap_or(0) + 1,
            Some(n) if n > 0 => n,
            _ => self.focused.unwrap_or(1),
        }
    }
    fn fill(&mut self, column: i64) {
        if !self.selected.contains_key(&column)
            && let Some(p) = self.tabs.iter().find(|p| p.column == column)
        {
            self.selected.insert(column, p.id.clone());
        }
    }
    pub fn select(&mut self, id: &str, preserve_focus: bool) {
        if let Some(p) = self.tabs.iter().find(|p| p.id == id) {
            self.selected.insert(p.column, id.into());
            if !preserve_focus {
                self.focused = Some(p.column);
            }
        }
    }
    pub fn remove(&mut self, id: &str) {
        let Some(p) = self.tabs.iter().find(|p| p.id == id) else {
            return;
        };
        let col = p.column;
        self.tabs.retain(|p| p.id != id);
        if self.selected.get(&col).is_some_and(|s| s == id) {
            self.selected.remove(&col);
        }
        self.fill(col);
        if self.focused == Some(col) && !self.selected.contains_key(&col) {
            self.focused = self.selected.keys().next().copied();
        }
    }
    pub fn states(&self, shown: bool) -> Vec<(String, bool, bool)> {
        self.tabs
            .iter()
            .map(|p| {
                let visible = shown && self.selected.get(&p.column) == Some(&p.id);
                (
                    p.id.clone(),
                    visible && self.focused == Some(p.column),
                    visible,
                )
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn host_audit_editor_panel_placement_visibility_and_owner() {
        let mut p = Panels::default();
        let create = "kamin:webview:create";
        p.apply(create, &json!({"id":"a", "owner":"one", "title":"A", "viewColumn":1, "retainContextWhenHidden":true}));
        p.apply(
            create,
            &json!({"id":"b", "owner":"two", "title":"B", "viewColumn":-2, "preserveFocus":true}),
        );
        assert_eq!(
            p.tabs.iter().map(|p| p.column).collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(
            p.states(true),
            vec![("a".into(), true, true), ("b".into(), false, true)]
        );
        p.apply(
            "kamin:webview:reveal",
            &json!({"id":"b", "owner":"two", "viewColumn":1}),
        );
        assert_eq!(
            p.states(true),
            vec![("a".into(), false, false), ("b".into(), true, true)]
        );
        assert!(p.tabs[0].retained);
        p.apply("kamin:webview:dispose", &json!({"id":"b", "owner":"one"}));
        assert_eq!(p.tabs.len(), 2);
        p.apply("kamin:webview:dispose", &json!({"id":"b", "owner":"two"}));
        assert_eq!(p.states(true), vec![("a".into(), true, true)]);
        assert_eq!(p.states(false), vec![("a".into(), false, false)]);
    }
}

#[cfg(test)]
mod ws_route_tests {
    use crate::{host::ws_events::dispatch, host_link::ShellEvent};
    use serde_json::json;

    #[test]
    fn host_audit_editor_panel_ws_route_updates_tabs_and_html() {
        let (tx, rx) = smol::channel::unbounded();
        let id = "host-audit-editor-ws";
        let owner = json!(["editor", "test.extension", "lifetime", id, false]).to_string();
        let mut panels = super::Panels::default();
        for (channel, value) in [
            (
                "kamin:webview:create",
                json!({"id":id,"owner":owner,"kind":"editor","title":"Preview","viewColumn":2}),
            ),
            (
                "kamin:webview:html",
                json!({"id":id,"owner":owner,"document":"document-1","html":"<button id='reply'>Reply</button>"}),
            ),
            (
                "kamin:webview:title",
                json!({"id":id,"owner":owner,"title":"Updated"}),
            ),
        ] {
            dispatch(&tx, channel, &value);
            let ShellEvent::HostEvent(actual, payload) = rx.try_recv().unwrap() else {
                panic!("editor event was discarded")
            };
            assert_eq!(actual, channel);
            panels.apply(&actual, &payload);
        }
        assert_eq!(panels.tabs[0].title, "Updated");
        assert_eq!(panels.tabs[0].column, 2);
        assert_eq!(
            crate::host::webview_page::editor_owner(id),
            Some(owner.clone())
        );
        dispatch(
            &tx,
            "kamin:webview:dispose",
            &json!({"id":id,"owner":owner}),
        );
        let ShellEvent::HostEvent(channel, value) = rx.try_recv().unwrap() else {
            panic!("dispose was discarded")
        };
        panels.apply(&channel, &value);
        assert!(panels.tabs.is_empty());
        assert!(crate::host::webview_page::editor_owner(id).is_none());
    }
}
