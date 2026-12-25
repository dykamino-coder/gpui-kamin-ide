//! Inline nodes belong to live paragraph records. Ambiguous nodes keep
//! their exact memberships; removing the last record leaves no tombstone.
use std::collections::HashMap;

pub(super) const SEVERAL: u64 = u64::MAX;

#[derive(Default)]
pub(super) struct NodeIndex {
    one: HashMap<u64, u64>,
    several: HashMap<u64, Vec<u64>>,
}

impl NodeIndex {
    pub(super) fn get(&self, node: &u64) -> Option<&u64> {
        self.one.get(node)
    }

    pub(super) fn insert(&mut self, id: u64, nodes: &[u64]) {
        for &node in nodes {
            let at = self.one.entry(node).or_insert(id);
            if *at == id {
                continue;
            }
            let members = self.several.entry(node).or_insert_with(|| vec![*at]);
            if !members.contains(&id) {
                members.push(id);
            }
            *at = SEVERAL;
        }
    }

    pub(super) fn remove(&mut self, id: u64, nodes: &[u64]) {
        for node in nodes {
            if self.one.get(node) == Some(&id) {
                self.one.remove(node);
            } else if let Some(members) = self.several.get_mut(node) {
                members.retain(|member| *member != id);
                if members.len() == 1 {
                    self.one.insert(*node, members[0]);
                    self.several.remove(node);
                }
            }
        }
    }

    /// The index tables and the member lists of shared nodes.
    #[cfg(feature = "heap-report")]
    pub(super) fn heap_size(&self, ops: &mut kamin_heap::Ops) -> usize {
        let mut total = ops.table::<(u64, u64)>(self.one.capacity());
        total += ops.table::<(u64, Vec<u64>)>(self.several.capacity());
        for members in self.several.values() {
            total += ops.buffer(members.as_ptr(), members.capacity());
        }
        total
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removed_split_paragraphs_leave_no_node_index_entries() {
        let mut index = NodeIndex::default();
        for round in 0..1000 {
            let nodes = [1000 + round];
            index.insert(1, &nodes);
            index.insert(2, &nodes);
            index.insert(2, &nodes);
            assert_eq!(index.get(&nodes[0]), Some(&SEVERAL));
            index.remove(1, &nodes);
            assert_eq!(index.get(&nodes[0]), Some(&2));
            index.remove(2, &nodes);
            assert!(
                index.one.is_empty() && index.several.is_empty(),
                "round {round}"
            );
        }
    }

    #[test]
    fn replacing_a_paragraph_removes_its_previous_nodes() {
        let mut index = NodeIndex::default();
        index.insert(7, &[1, 2]);
        index.insert(8, &[2]);
        index.remove(7, &[1, 2]);
        index.insert(7, &[3]);
        assert_eq!(index.get(&1), None);
        assert_eq!(index.get(&2), Some(&8));
        assert_eq!(index.get(&3), Some(&7));
    }
}
