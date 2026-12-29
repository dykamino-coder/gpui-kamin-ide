//! The tree as a flat list of lines: what is shown, in order, and how the
//! keyboard walks over it. Only the lines on screen become elements.

use super::types::{EXPANDED, NONE, TreeNodeDto, TreeViewState};
use gpui::ScrollStrategy;
use std::rc::Rc;

/// Height of every line, in px.
pub(crate) const LINE_H: f32 = 22.0;

pub enum TreeLine {
    /// «Loading…» or «(empty)».
    Note { text: &'static str, depth: usize },
    Node {
        level: Rc<[TreeNodeDto]>,
        at: usize,
        depth: usize,
        expanded: bool,
    },
}

impl TreeLine {
    pub fn node(&self) -> Option<&TreeNodeDto> {
        match self {
            TreeLine::Node { level, at, .. } => Some(&level[*at]),
            TreeLine::Note { .. } => None,
        }
    }

    fn depth(&self) -> usize {
        match self {
            TreeLine::Node { depth, .. } | TreeLine::Note { depth, .. } => *depth,
        }
    }
}

/// What a key does to the tree.
#[derive(Debug, PartialEq)]
pub enum TreeStep {
    Focus(usize),
    Expand(usize, bool),
}

impl TreeViewState {
    /// The children of `parent` arrived.
    pub fn set_level(&mut self, parent: String, nodes: Vec<TreeNodeDto>) {
        self.levels.insert(parent, Some(nodes.into()));
        self.lines = None;
    }

    /// True when nobody has asked for the children of `parent`; the caller asks.
    pub fn ask_level(&mut self, parent: &str) -> bool {
        let new = !self.levels.contains_key(parent);
        if new {
            self.levels.insert(parent.to_string(), None);
        }
        new
    }

    pub fn level_loaded(&self, parent: &str) -> bool {
        self.levels.get(parent).is_some_and(Option::is_some)
    }

    /// Parents of all the levels asked for so far.
    pub fn parents(&self) -> impl Iterator<Item = &String> {
        self.levels.keys()
    }

    pub fn set_expanded(&mut self, handle: &str, expanded: bool) {
        self.expanded.insert(handle.to_string(), expanded);
        self.lines = None;
    }

    /// The node was expanded by a click, a key or the extension.
    pub fn was_expanded(&self, handle: &str) -> bool {
        self.expanded.get(handle).copied().unwrap_or(false)
    }

    /// Уровень раскрыт? Первое появление handle берёт состояние из узла.
    fn is_expanded(&self, node: &TreeNodeDto) -> bool {
        node.collapsible != NONE
            && (self.expanded.get(&node.handle).copied()).unwrap_or(node.collapsible == EXPANDED)
    }

    /// Scrolls to the node now, or as soon as it is among the lines.
    pub fn reveal(&mut self, handle: String) {
        self.reveal = Some(handle);
        if let Some(lines) = self.lines.clone() {
            self.reveal_in(&lines);
        }
    }

    fn reveal_in(&mut self, lines: &[TreeLine]) {
        let Some(handle) = &self.reveal else { return };
        if let Some(at) = position(lines, handle) {
            self.scroll.scroll_to_item(at, ScrollStrategy::Nearest);
            self.reveal = None;
        }
    }

    pub fn lines(&mut self) -> Rc<[TreeLine]> {
        if let Some(lines) = &self.lines {
            return lines.clone();
        }
        let mut lines = Vec::new();
        self.unasked.clear();
        self.collect("", 0, &mut lines);
        let lines: Rc<[TreeLine]> = lines.into();
        self.lines = Some(lines.clone());
        self.reveal_in(&lines);
        lines
    }

    fn collect(&mut self, parent: &str, depth: usize, out: &mut Vec<TreeLine>) {
        let Some(level) = self.levels.get(parent).cloned().flatten() else {
            let text = "Loading…";
            out.push(TreeLine::Note { text, depth });
            return;
        };
        if level.is_empty() && depth == 0 {
            let text = "(empty)";
            out.push(TreeLine::Note { text, depth });
        }
        for (at, node) in level.iter().enumerate() {
            let expanded = self.is_expanded(node);
            out.push(TreeLine::Node {
                level: level.clone(),
                at,
                depth,
                expanded,
            });
            if expanded {
                if !self.levels.contains_key(&node.handle) {
                    self.unasked.push(node.handle.clone());
                }
                self.collect(&node.handle, depth + 1, out);
            }
        }
    }

    /// Узел, пришедший УЖЕ раскрытым (collapsibleState == Expanded), в
    /// оригинале монтирует свой уровень и тянет детей сам. The caller asks for
    /// the returned ones.
    pub fn take_unasked(&mut self) -> Vec<String> {
        self.lines();
        let mut unasked = std::mem::take(&mut self.unasked);
        unasked.retain(|handle| self.ask_level(handle));
        unasked
    }

    /// Lines that fit on screen, for Page Up and Page Down.
    pub fn page(&self) -> usize {
        let height = self.scroll.0.borrow().base_handle.bounds().size.height;
        ((f32::from(height) / LINE_H) as usize).max(2) - 1
    }
}

pub fn position(lines: &[TreeLine], handle: &str) -> Option<usize> {
    lines
        .iter()
        .position(|line| line.node().is_some_and(|node| node.handle == handle))
}

/// The keys of a tree: the arrows, Home, End and the pages, from the line `at`.
pub fn step(lines: &[TreeLine], at: usize, key: &str, page: usize) -> Option<TreeStep> {
    let is_node = |i: &usize| lines[*i].node().is_some();
    let down = |from: usize| (from..lines.len()).find(is_node);
    let up = |from: usize| (0..=from).rev().find(is_node);
    let last = lines.len().checked_sub(1)?;
    let TreeLine::Node {
        level,
        at: own,
        depth,
        expanded,
    } = lines.get(at)?
    else {
        return None;
    };
    let to = match key {
        "down" => down(at + 1),
        "up" => up(at.checked_sub(1)?),
        "home" => down(0),
        "end" => up(last),
        "pagedown" => up((at + page).min(last)),
        "pageup" => down(at.saturating_sub(page)),
        "left" if *expanded => return Some(TreeStep::Expand(at, false)),
        "left" => (0..at).rev().find(|i| lines[*i].depth() < *depth),
        "right" if level[*own].collapsible == NONE => None,
        "right" if !expanded => return Some(TreeStep::Expand(at, true)),
        "right" => down(at + 1).filter(|i| lines[*i].depth() > *depth),
        _ => None,
    };
    to.filter(|to| *to != at).map(TreeStep::Focus)
}

#[cfg(test)]
#[path = "lines_tests.rs"]
mod tests;
