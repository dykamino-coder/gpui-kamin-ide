//! The place of every element in tree order (CSS 2.1 Appendix E), known before
//! any box of the document is built.
//!
//! Boxes of one stack level paint in tree order, whatever the order they are
//! built in: a scroller, a float band and an anchored box build their content
//! during layout, after the boxes that follow them in the document.

use crate::dom::{Element, Node};
use crate::style::computed::stacking::may_have_level;
use std::cell::OnceCell;
use std::collections::HashMap;
use std::rc::Rc;

/// The identity of an element made of no markup node (`::before`), shared by
/// its clones (`Marks::state_id`).
type Made = Rc<OnceCell<String>>;

/// A place counts only the boxes that may be painted at a stack level: content
/// inserted before a box moves no place unless it brings such boxes.
#[derive(Default)]
pub struct TreeOrder {
    nodes: HashMap<u64, u64>,
    /// By the address of the identity, which the entry keeps alive.
    made: HashMap<usize, (u64, Made)>,
    last: u64,
}

impl TreeOrder {
    /// The order of `nodes`, for a build that no document prepared.
    pub fn of(nodes: &[Node]) -> Self {
        let mut order = Self::default();
        let mut pending: Vec<&Node> = nodes.iter().rev().collect();
        while let Some(node) = pending.pop() {
            if let Node::Element(e) = node {
                order.enter(e);
                pending.extend(e.children.iter().rev());
            }
        }
        order
    }

    /// The next element of the walk in tree order.
    pub(crate) fn enter(&mut self, e: &Element) {
        let (place, counts) = (self.last + 1, may_have_level(&e.style.used()));
        match e.source_key() {
            0 if counts => {
                let made = e.marks.state_id.clone();
                self.made.insert(address(&made), (place, made));
            }
            0 => {}
            node => {
                self.nodes.entry(node).or_insert(place);
            }
        }
        self.last += u64::from(counts);
    }

    /// The place of `e`, or of the element it is a copy of; none for a box
    /// that layout made.
    pub fn place(&self, e: &Element) -> Option<u64> {
        match e.source_key() {
            0 => self
                .made
                .get(&address(&e.marks.state_id))
                .map(|&(place, _)| place),
            node => self.nodes.get(&node).copied(),
        }
    }
}

fn address(made: &Made) -> usize {
    Rc::as_ptr(made).addr()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dom::Marks;
    use crate::style::computed::{Computed, Position};

    fn element(node_id: u64, children: Vec<Node>) -> Element {
        let mut style = Computed::default();
        style.reset_positioned.position = Some(Position::Relative);
        let mut e = Element::synthetic("div", style, Marks::default(), children);
        e.node_id = node_id;
        e
    }

    #[test]
    fn elements_and_generated_boxes_have_their_places_and_copies_keep_them() {
        let before = element(0, vec![]);
        let after = element(0, vec![]);
        let inner = element(7, vec![]);
        let nodes = [
            Node::Element(element(
                3,
                vec![
                    Node::Element(before.clone()),
                    Node::Element(inner.clone()),
                    Node::Element(after.clone()),
                ],
            )),
            Node::Text("skipped".into()),
            Node::Element(element(2, vec![])),
        ];
        let order = TreeOrder::of(&nodes);
        let place = |e: &Element| order.place(e);
        assert_eq!(place(&before), Some(2));
        assert_eq!(place(&inner), Some(3));
        assert_eq!(place(&after), Some(4));
        assert_eq!(place(&element(2, vec![])), Some(5));
        let mut copy = inner;
        copy.relabel(99);
        assert_eq!(place(&copy), Some(3), "a copy under a layout label");
        assert_eq!(place(&element(0, vec![])), None, "a box layout made");
    }

    #[test]
    fn a_box_without_a_level_takes_no_place() {
        let plain = |id: u64, children| {
            let mut e = Element::synthetic("p", Computed::default(), Marks::default(), children);
            e.node_id = id;
            Node::Element(e)
        };
        let after = element(9, vec![]);
        let last = Node::Element(after.clone());
        let few = TreeOrder::of(&[plain(1, vec![]), last.clone()]);
        let more = TreeOrder::of(&[plain(1, vec![plain(2, vec![])]), plain(3, vec![]), last]);
        assert_eq!(few.place(&after), Some(1));
        assert_eq!(more.place(&after), Some(1));
    }
}
