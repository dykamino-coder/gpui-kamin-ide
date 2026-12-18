//! Layout-pass validity belongs to an owner box, independently of frame time.

use super::BoxTree;
use crate::dom::BoxId;

/// Inputs of one fragment owner. A later pass may replace only this owner's subtree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LayoutOwnerKey {
    pub owner: BoxId,
    pub layout: u32,
    pub child: u32,
    pub intrinsic: u32,
}

impl BoxTree {
    pub(crate) fn layout_owner_key(&self, owner: BoxId) -> Option<LayoutOwnerKey> {
        let epochs = self.get(owner)?.epochs;
        Some(LayoutOwnerKey {
            owner,
            layout: epochs.layout,
            child: epochs.child,
            intrinsic: epochs.intrinsic,
        })
    }

    /// Root owners in document order. No clock, scroll or paint epoch participates.
    pub fn layout_root_keys(&self) -> Vec<LayoutOwnerKey> {
        let mut roots = Vec::new();
        let mut owner = self.first;
        while let Some(record) = self.get(owner) {
            roots.push(self.layout_owner_key(owner).expect("live root owner"));
            owner = record.next;
        }
        roots
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dom::Node;

    #[test]
    fn layout_validity_uses_owner_inputs_and_ignores_clock_and_paint() {
        let mut tree = BoxTree::default();
        tree.publish(&[Node::Text("one".into())]);
        let owner = tree.first;
        let key = tree.layout_owner_key(owner).unwrap();
        tree.clock += 1;
        tree.arena.record_mut(owner).unwrap().epochs.paint += 1;
        assert_eq!(tree.layout_root_keys(), [key]);
        for field in [0, 1, 2] {
            let epochs = &mut tree.arena.record_mut(owner).unwrap().epochs;
            match field {
                0 => epochs.layout += 1,
                1 => epochs.child += 1,
                _ => epochs.intrinsic += 1,
            }
            assert_ne!(tree.layout_owner_key(owner), Some(key));
            tree.arena.record_mut(owner).unwrap().epochs = super::super::Epochs {
                layout: key.layout,
                child: key.child,
                intrinsic: key.intrinsic,
                paint: 0,
            };
        }
        tree.publish(&[]);
        assert!(tree.layout_owner_key(owner).is_none());
    }
}
