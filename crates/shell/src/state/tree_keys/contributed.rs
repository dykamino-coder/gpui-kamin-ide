//! The keyboard in a tree of an extension: the arrows, Home, End and the
//! pages reach every node, also the ones that are not on screen.

use crate::state::model::RootView;
use crate::ui::ctree::lines::{TreeStep, position, step};
use crate::ui::ctree::row::row_id;
use crate::ui::focus_ring;
use gpui::{Context, ScrollStrategy, Window};

const KEYS: [&str; 8] = [
    "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
];

impl RootView {
    pub(in crate::state) fn contributed_tree_key(
        &mut self,
        ev: &gpui::KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let key = ev.keystroke.key.as_str();
        if ev.keystroke.modifiers.modified() || !KEYS.contains(&key) || self.trees.is_empty() {
            return false;
        }
        let Some(focused) = focus_ring::focused_now(window, cx) else {
            return false;
        };
        let Some((view, lines, at, page)) = self.trees.iter_mut().find_map(|(view, tree)| {
            let handle = focused.strip_prefix(&row_id(view, ""))?;
            let lines = tree.lines();
            let at = position(&lines, handle)?;
            Some((view.clone(), lines, at, tree.page()))
        }) else {
            return false;
        };
        if !crate::overlay::diag_states::open_overlays(self).is_empty() {
            return false;
        }
        let node = |at: usize| lines[at].node().map(|node| node.handle.as_str());
        match step(&lines, at, key, page) {
            Some(TreeStep::Focus(to)) => {
                if let (Some(tree), Some(handle)) = (self.trees.get(&view), node(to)) {
                    tree.scroll.scroll_to_item(to, ScrollStrategy::Nearest);
                    window.show_focus();
                    focus_ring::focus_id(&row_id(&view, handle), window, cx);
                }
            }
            Some(TreeStep::Expand(at, expanded)) => {
                if let Some(handle) = node(at) {
                    self.expand_tree_node(&view, handle, expanded);
                }
            }
            None => {}
        }
        cx.notify();
        true
    }
}

#[cfg(test)]
#[path = "contributed_tests.rs"]
mod tests;
