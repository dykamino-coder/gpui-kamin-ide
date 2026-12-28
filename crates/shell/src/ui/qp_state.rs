//! Состояние QuickPick: элементы, фильтр, выбор.

use gpui::{Pixels, ScrollStrategy, Size};
use gpui_component::VirtualListScrollHandle;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;

const SEPARATOR_KIND: i64 = -1;
/// Элемент пика (QuickPickItemDto, плоско).
#[derive(Clone)]
pub struct QpItem {
    pub label: String,
    pub description: String,
    pub detail: String,
    pub picked: bool,
    pub separator: bool,
    /// `alwaysShow` — пункт обходит фильтр (`QuickPickModal.tsx:42`).
    pub always_show: bool,
}
/// What the typed text leaves in the list.
pub(super) struct Shown {
    query: String,
    /// The items, in order.
    pub rows: Rc<[usize]>,
    /// The rows that are not separators.
    selectable: Rc<[usize]>,
    /// Only the rows on screen become elements; the list needs the heights of all.
    pub heights: Rc<Vec<Size<Pixels>>>,
}
/// Открытый пик: запрос хоста + выбор.
pub struct QuickPickState {
    pub req_id: u64,
    pub title: Option<String>,
    pub placeholder: Option<String>,
    /// `prompt` из options — строка-пояснение над списком (`.prompt`).
    pub prompt: Option<String>,
    pub can_pick_many: bool,
    pub ignore_focus_out: bool,
    pub items: Rc<[QpItem]>,
    pub checked: Rc<HashSet<usize>>,
    /// Position of the highlighted item among `selectable`.
    pub active: usize,
    /// The list for the text typed last: a frame does not match it again.
    shown: RefCell<Option<Rc<Shown>>>,
    pub(super) scroll: VirtualListScrollHandle,
    /// Гейты фильтра (`QuickPickOptions`): без них описание и детали
    /// в поиске НЕ участвуют.
    pub match_on_description: bool,
    pub match_on_detail: bool,
}
impl QuickPickState {
    /// Индексы ОТФИЛЬТРОВАННЫХ пунктов при запросе `query`
    /// (`QuickPickModal.tsx:36-49`): сепараторы и `alwaysShow` фильтр
    /// обходят, описание и детали участвуют только по своим гейтам.
    /// Один источник правды для списка и для Enter — раньше Enter
    /// резолвил `[0]` мимо фильтра и мимо чекбоксов.
    pub(super) fn shown(&self, query: &str) -> Rc<Shown> {
        let mut last = self.shown.borrow_mut();
        if let Some(shown) = last.as_ref().filter(|shown| shown.query == query) {
            return shown.clone();
        }
        let q = crate::text_filter::Query::new(query.trim());
        let passes = |it: &QpItem| {
            it.separator
                || it.always_show
                || q.matches(
                    std::iter::once(it.label.as_str())
                        .chain(self.match_on_description.then_some(it.description.as_str()))
                        .chain(self.match_on_detail.then_some(it.detail.as_str())),
                )
        };
        let rows: Rc<[usize]> = (0..self.items.len())
            .filter(|i| passes(&self.items[*i]))
            .collect();
        let separator = |row: usize| self.items[rows[row]].separator;
        let height = |row| super::qp_row::height(separator(row), row == 0, self.can_pick_many);
        let shown = Rc::new(Shown {
            query: query.to_string(),
            selectable: (0..rows.len()).filter(|row| !separator(*row)).collect(),
            heights: Rc::new((0..rows.len()).map(height).collect()),
            rows,
        });
        *last = Some(shown.clone());
        shown
    }

    /// The rows the highlight can stand on: the shown ones except separators.
    pub fn selectable(&self, query: &str) -> Rc<[usize]> {
        self.shown(query).selectable.clone()
    }

    /// The highlighted row; the last one when the list became shorter.
    pub(super) fn active_row(&self, query: &str) -> Option<usize> {
        let shown = self.shown(query);
        let rows = &shown.selectable;
        rows.get(self.active).or(rows.last()).copied()
    }

    pub fn active_item(&self, query: &str) -> Option<usize> {
        self.active_row(query)
            .map(|row| self.shown(query).rows[row])
    }

    /// Keeps the highlighted row on screen; the first one with the heading above it.
    pub(super) fn show_active(&self, query: &str) {
        let row = self.active_row(query).filter(|_| self.active > 0);
        self.scroll
            .scroll_to_item(row.unwrap_or(0), ScrollStrategy::Nearest);
    }

    /// Marks an item, or takes the mark back.
    pub fn toggle(&mut self, item: usize) {
        let checked = Rc::make_mut(&mut self.checked);
        if !checked.remove(&item) {
            checked.insert(item);
        }
    }

    /// Marks the highlighted item of an unfiltered multiple choice, or takes the mark back.
    pub fn toggle_active(&mut self) -> bool {
        let Some(item) = self.active_item("").filter(|_| self.can_pick_many) else {
            return false;
        };
        self.toggle(item);
        true
    }

    /// The answer to Enter: the marked items, or the highlighted one of a single choice.
    pub fn enter_pick(&self, query: &str) -> Option<Vec<usize>> {
        if self.can_pick_many {
            return Some(marked(&self.checked));
        }
        self.active_item(query).map(|i| vec![i])
    }

    /// Из shell.showQuickPick params: (items, options).
    pub fn from_request(req_id: u64, items: &Value, options: &Value) -> QuickPickState {
        let parsed: Vec<QpItem> = items
            .as_array()
            .map(|arr| {
                arr.iter()
                    .map(|v| QpItem {
                        label: one_line(v, "label"),
                        description: one_line(v, "description"),
                        detail: one_line(v, "detail"),
                        picked: v.get("picked").and_then(Value::as_bool).unwrap_or(false),
                        separator: v.get("kind").and_then(Value::as_i64) == Some(SEPARATOR_KIND),
                        always_show: v
                            .get("alwaysShow")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let checked = (0..parsed.len()).filter(|i| parsed[*i].picked).collect();
        let get_s = |k: &str| options.get(k).and_then(Value::as_str).map(String::from);
        QuickPickState {
            req_id,
            title: get_s("title"),
            placeholder: get_s("placeHolder"),
            prompt: get_s("prompt"),
            match_on_description: options
                .get("matchOnDescription")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            match_on_detail: options
                .get("matchOnDetail")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            can_pick_many: options
                .get("canPickMany")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            ignore_focus_out: options
                .get("ignoreFocusOut")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            items: parsed.into(),
            checked: Rc::new(checked),
            active: 0,
            shown: RefCell::default(),
            scroll: VirtualListScrollHandle::new(),
        }
    }
}

/// A row is one line high, so a line break in the text becomes a space.
fn one_line(item: &Value, field: &str) -> String {
    let text = item.get(field).and_then(Value::as_str).unwrap_or("");
    text.replace("\r\n", " ").replace(['\r', '\n'], " ")
}

/// The marked items in the order of the list.
pub(super) fn marked(checked: &HashSet<usize>) -> Vec<usize> {
    let mut marked: Vec<usize> = checked.iter().copied().collect();
    marked.sort_unstable();
    marked
}

#[cfg(test)]
mod tests {
    use super::QuickPickState;
    use serde_json::json;

    fn pick(many: bool) -> QuickPickState {
        let items = json!([
            {"label": "Files", "kind": -1}, {"label": "open"}, {"label": "Git", "kind": -1},
            {"label": "push"}, {"label": "pull"},
        ]);
        QuickPickState::from_request(1, &items, &json!({ "canPickMany": many }))
    }

    #[test]
    fn enter_takes_the_highlighted_item_and_never_a_separator() {
        let mut state = pick(false);
        assert_eq!(state.enter_pick(""), Some(vec![1]));
        state.active = 1;
        assert_eq!(state.enter_pick(""), Some(vec![3]));
        assert_eq!(state.enter_pick("pu"), Some(vec![4]));
        state.active = 9;
        assert_eq!(state.enter_pick(""), Some(vec![4]));
        assert_eq!(state.enter_pick("nothing"), None);
        assert!(!state.toggle_active());
    }

    #[test]
    fn space_marks_the_highlighted_item_of_a_multiple_choice() {
        let mut state = pick(true);
        state.active = 2;
        assert!(state.toggle_active());
        assert_eq!(state.enter_pick(""), Some(vec![4]));
        assert!(state.toggle_active());
        assert_eq!(state.enter_pick(""), Some(vec![]));
    }
}
