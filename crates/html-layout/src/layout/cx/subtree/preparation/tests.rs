//! Подготовка снимка: полный обход, продолжение от прошлой ревизии и индексы краски.

use super::*;
use crate::layout::table::anon::anon_element;
use crate::style::computed::Position;

#[test]
fn stable_snapshot_reuses_preparation_until_computed_publication_changes() {
    let nodes = vec![Node::Element(anon_element("div", vec![]))];
    let cache = PreparationCache::default();
    let first = cache.get(&nodes, Some(1), true);
    assert!(Rc::ptr_eq(&first, &cache.get(&nodes, Some(1), false)));
    let changed = cache.get(&nodes, Some(1), true);
    assert!(!Rc::ptr_eq(&first, &changed));
    assert!(Rc::ptr_eq(&changed, &cache.get(&nodes, Some(1), false)));
}

#[test]
fn raw_tree_is_recomputed_even_if_its_address_does_not_change() {
    let mut nodes = vec![Node::Element(anon_element("div", vec![]))];
    let cache = PreparationCache::default();
    let first = cache.get(&nodes, None, false);
    assert!(!first.clearance_possible);
    let Node::Element(e) = &mut nodes[0] else {
        unreachable!()
    };
    e.style.used_mut().reset_box_layout.float = Some(1);
    let next = cache.get(&nodes, None, false);
    assert!(next.clearance_possible);
    assert!(!Rc::ptr_eq(&first, &next));
}

fn el(id: u64, children: Vec<Node>) -> Node {
    let mut e = anon_element("div", children);
    e.node_id = id;
    Node::Element(e)
}

fn lists<'a>(nodes: &'a [Node], out: &mut Vec<&'a crate::dom::Children>) {
    for node in nodes {
        if let Node::Element(e) = node {
            out.push(&e.children);
            lists(&e.children, out);
        }
    }
}

#[test]
fn continued_preparation_visits_only_the_copied_lists_and_equals_a_full_one() {
    let mut positioned = anon_element("span", vec![Node::Text("p".into())]);
    positioned.node_id = 3;
    positioned.style.used_mut().reset_positioned.position = Some(Position::Relative);
    let nodes = vec![el(
        1,
        vec![
            el(2, vec![Node::Text("a".into())]),
            Node::Element(positioned),
            el(4, vec![el(5, vec![Node::Text("x".into())])]),
        ],
    )];
    let cache = PreparationCache::default();
    cache.get(&nodes, Some(1), true);
    // Правка текста копирует только списки на пути: корня, 4 и 5.
    let mut next = nodes.clone();
    let Node::Element(root) = &mut next[0] else {
        unreachable!()
    };
    let Node::Element(four) = &mut root.children[2] else {
        unreachable!()
    };
    let Node::Element(five) = &mut four.children[0] else {
        unreachable!()
    };
    five.children[0] = Node::Text("y".into());
    // Прошлое дерево живо и не тронуто: копия при записи отделила пути.
    assert_ne!(format!("{nodes:?}"), format!("{next:?}"));
    let mut all = Vec::new();
    lists(&next, &mut all);
    assert_eq!(
        all.iter()
            .filter(|list| list.box_summary().is_none())
            .count(),
        3
    );
    let continued = PreparationCache::continuing(&cache).get(&next, Some(2), false);
    let summaries: Vec<_> = all.iter().map(|list| list.box_summary()).collect();
    assert!(summaries.iter().all(Option::is_some));
    let full = Preparation::new(&next);
    let places = |p: &Preparation| {
        all.iter()
            .flat_map(|list| list.iter())
            .filter_map(|node| match node {
                Node::Element(e) => Some(p.order.place(e)),
                Node::Text(_) => None,
            })
            .collect::<Vec<_>>()
    };
    assert!(places(&full).iter().all(Option::is_some));
    assert_eq!(places(&continued), places(&full));
    assert_eq!(continued.clearance_possible, full.clearance_possible);
    assert_eq!(
        summaries,
        all.iter()
            .map(|list| list.box_summary())
            .collect::<Vec<_>>()
    );
    // Пересчёт стиля (`changed`) готовит дерево полным обходом.
    let again = PreparationCache::continuing(&cache).get(&next, Some(2), true);
    assert!(!Rc::ptr_eq(&continued.order, &again.order));
}

#[cfg(feature = "work-counters")]
#[test]
fn prepared_cells_read_retained_facts_without_subtree_queries() {
    use crate::work::{Counter, Session};
    let nodes = vec![el(
        1,
        (2..1026)
            .map(|id| el(id, vec![el(id + 1024, vec![])]))
            .collect(),
    )];
    Preparation::new(&nodes);
    let Node::Element(table) = &nodes[0] else {
        unreachable!()
    };
    let session = Session::begin();
    for node in table.children.iter() {
        let Node::Element(cell) = node else {
            unreachable!()
        };
        assert!(
            !SubtreeFacts::default()
                .prepared_list(&cell.children)
                .expect("prepared cell")
                .margins
        );
    }
    let work = session.finish();
    let total = |counter: Counter| {
        work.0
            .iter()
            .map(|phase| phase[counter as usize])
            .sum::<u64>()
    };
    assert_eq!(total(Counter::SubtreeQueries), 0);
    assert_eq!(total(Counter::SubtreeNodesVisited), 1024);
}

#[test]
fn a_text_edit_at_the_old_root_address_does_not_take_the_old_preparation() {
    // A text edit gives a new tree whose root list may sit at the address of
    // the previous one; the tree number tells them apart, the address cannot.
    let mut nodes = vec![el(1, vec![el(2, vec![Node::Text("a".into())])])];
    let address = nodes.as_ptr();
    let cache = PreparationCache::default();
    let first = cache.get(&nodes, Some(1), false);
    let Node::Element(root) = &mut nodes[0] else {
        unreachable!()
    };
    let Node::Element(two) = &mut root.children[0] else {
        unreachable!()
    };
    two.children[0] = Node::Text("b".into());
    assert_eq!(nodes.as_ptr(), address, "the same root address");
    let next = cache.get(&nodes, Some(2), false);
    assert!(!Rc::ptr_eq(&first, &next), "the old tree's preparation");
    // The same tree number is the same tree: the preparation is kept.
    assert!(Rc::ptr_eq(&next, &cache.get(&nodes, Some(2), false)));
}
