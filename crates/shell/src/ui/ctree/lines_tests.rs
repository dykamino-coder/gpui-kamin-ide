use super::{TreeLine, TreeStep, position, step};
use crate::ui::contributed_tree::{TreeNodeDto, TreeViewState};
use serde_json::json;

fn nodes(prefix: &str, count: usize, state: i64) -> Vec<TreeNodeDto> {
    (0..count)
        .map(|i| json!({"handle": format!("{prefix}{i}"), "label": "x", "collapsibleState": state}))
        .filter_map(|node| TreeNodeDto::from_value(&node))
        .collect()
}

fn shown(tree: &mut TreeViewState) -> Vec<String> {
    let line = |line: &TreeLine| match line {
        TreeLine::Note { text, depth } => format!("{depth} {text}"),
        TreeLine::Node { depth, .. } => format!("{depth} {}", line.node().unwrap().handle),
    };
    tree.lines().iter().map(line).collect()
}

#[test]
fn every_child_of_a_level_is_a_line() {
    let mut tree = TreeViewState::default();
    assert_eq!(shown(&mut tree), ["0 Loading…"]);
    tree.set_level(String::new(), vec![]);
    assert_eq!(shown(&mut tree), ["0 (empty)"]);
    tree.set_level(String::new(), nodes("a", 5_000, 0));
    let lines = shown(&mut tree);
    assert_eq!(lines.len(), 5_000);
    assert_eq!(lines[4_999], "0 a4999");
}

#[test]
fn an_expanded_node_asks_for_its_children_once() {
    let mut tree = TreeViewState::default();
    tree.set_level(String::new(), nodes("a", 2, 2));
    assert_eq!(tree.take_unasked(), ["a0", "a1"]);
    assert!(tree.take_unasked().is_empty());
    assert_eq!(
        shown(&mut tree),
        ["0 a0", "1 Loading…", "0 a1", "1 Loading…"]
    );
    tree.set_level("a0".into(), nodes("b", 1, 0));
    tree.set_expanded("a1", false);
    assert_eq!(shown(&mut tree), ["0 a0", "1 b0", "0 a1"]);
    // Nothing is shown under an expanded node without children.
    tree.set_level("a0".into(), vec![]);
    assert_eq!(shown(&mut tree), ["0 a0", "0 a1"]);
}

#[test]
fn a_revealed_node_is_scrolled_to_when_it_appears() {
    let target = |tree: &TreeViewState| {
        let scroll = tree.scroll.0.borrow();
        scroll.deferred_scroll_to_item.map(|to| to.item_index)
    };
    let mut tree = TreeViewState::default();
    tree.reveal("a900".into());
    tree.lines();
    assert_eq!(target(&tree), None);
    tree.set_level(String::new(), nodes("a", 1_000, 0));
    tree.lines();
    assert_eq!(target(&tree), Some(900));
    tree.reveal("a7".into());
    assert_eq!(target(&tree), Some(7));
}

#[test]
fn the_keys_walk_over_nodes_and_open_them() {
    let mut tree = TreeViewState::default();
    tree.set_level(String::new(), nodes("a", 3, 1));
    tree.set_expanded("a1", true);
    // a0, a1, «Loading…», a2
    let lines = tree.lines();
    let at = |handle: &str| position(&lines, handle).unwrap();
    let go = |from: &str, key| step(&lines, at(from), key, 2);
    let to = |handle: &str| Some(TreeStep::Focus(at(handle)));
    assert_eq!(go("a0", "down"), to("a1"));
    assert_eq!(go("a1", "down"), to("a2"));
    assert_eq!(go("a2", "down"), None);
    assert_eq!(go("a2", "up"), to("a1"));
    assert_eq!(go("a0", "up"), None);
    assert_eq!(go("a0", "end"), to("a2"));
    assert_eq!(go("a2", "home"), to("a0"));
    assert_eq!(go("a0", "pagedown"), to("a1"));
    assert_eq!(go("a2", "pageup"), to("a1"));
    assert_eq!(go("a0", "right"), Some(TreeStep::Expand(0, true)));
    assert_eq!(go("a0", "left"), None);
    assert_eq!(go("a1", "left"), Some(TreeStep::Expand(1, false)));
    assert_eq!(go("a1", "right"), None);

    tree.set_level("a1".into(), nodes("b", 1, 0));
    let lines = tree.lines();
    assert_eq!(step(&lines, 1, "right", 2), Some(TreeStep::Focus(2)));
    assert_eq!(step(&lines, 2, "left", 2), Some(TreeStep::Focus(1)));
    assert_eq!(step(&lines, 2, "right", 2), None);
}
