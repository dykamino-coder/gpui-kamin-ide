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
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Selection {
    Files,
    Panel(String),
}
pub(crate) struct Panels {
    pub tabs: Vec<Panel>,
    pub selected: BTreeMap<i64, Selection>,
    pub focused: Option<i64>,
    pub tabs_scroll: gpui::ScrollHandle,
    pub tabs_revealed: Option<Selection>,
    pub tabs_overflow_open: bool,
}
impl Default for Panels {
    fn default() -> Self {
        Self {
            tabs: Vec::new(),
            selected: BTreeMap::from([(1, Selection::Files)]),
            focused: Some(1),
            tabs_scroll: gpui::ScrollHandle::new(),
            tabs_revealed: None,
            tabs_overflow_open: false,
        }
    }
}
impl Panels {
    pub fn apply(&mut self, channel: &str, v: &Value) {
        if channel == "kamin:exthost:respawned" {
            *self = Self::default();
            return;
        }
        let Some(id) = v["id"].as_str() else { return };
        if channel == "kamin:webview:create" {
            if v["kind"] == "modal" {
                return;
            }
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
                if self.selected.get(&old) == Some(&Selection::Panel(id.into())) {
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
        if !self.selected.contains_key(&column) {
            if let Some(p) = self.tabs.iter().find(|p| p.column == column) {
                self.selected.insert(column, Selection::Panel(p.id.clone()));
            } else if column == 1 {
                self.selected.insert(column, Selection::Files);
            }
        }
    }
    pub fn select_files(&mut self) {
        self.selected.insert(1, Selection::Files);
        self.focused = Some(1);
    }
    pub fn select(&mut self, id: &str, preserve_focus: bool) {
        if let Some(p) = self.tabs.iter().find(|p| p.id == id) {
            self.selected.insert(p.column, Selection::Panel(id.into()));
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
        if self.selected.get(&col) == Some(&Selection::Panel(id.into())) {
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
                let visible =
                    shown && self.selected.get(&p.column) == Some(&Selection::Panel(p.id.clone()));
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
#[path = "editor_panels_tests.rs"]
mod tests;
