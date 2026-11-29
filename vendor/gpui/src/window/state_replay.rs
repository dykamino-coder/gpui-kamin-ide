//! Transfers the state table when replay has preserved every remaining key.
//!
//! Ranges identify accesses in the previous frame and their copied destinations.
//! A gap is allowed only after its states have been removed, so a deleted
//! subtree cannot survive in the state table of a subsequent frame.

use std::ops::Range;

#[derive(Default)]
pub(super) struct StateReplay {
    copies: Vec<(Range<usize>, usize)>,
}

impl StateReplay {
    pub(super) fn clear(&mut self) {
        self.copies.clear();
    }

    pub(super) fn copied(&mut self, source: Range<usize>, destination: usize) {
        if !source.is_empty() {
            self.copies.push((source, destination));
        }
    }

    pub(super) fn truncate(&mut self, end: usize) {
        self.copies.retain_mut(|(source, destination)| {
            source.end = source
                .end
                .min(source.start + end.saturating_sub(*destination));
            !source.is_empty()
        });
    }

    /// Every remaining key of the old table belongs to a copied range.
    pub(super) fn covers(
        &self,
        length: usize,
        mut absent: impl FnMut(Range<usize>) -> bool,
    ) -> bool {
        if self.copies.is_empty() {
            return length == 0;
        }
        let mut ranges: Vec<_> = self.copies.iter().map(|(range, _)| range.clone()).collect();
        ranges.sort_unstable_by_key(|range| range.start);
        let mut end = 0;
        for range in ranges {
            if range.start > end && !absent(end..range.start) {
                return false;
            }
            end = end.max(range.end);
        }
        end >= length || absent(end..length)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{ElementStateBox, Frame};
    use super::*;
    use crate::{ActionRegistry, DispatchTree, ElementId, GlobalElementId, Keymap};
    use std::{any::TypeId, cell::RefCell, rc::Rc};

    fn frame() -> Frame {
        Frame::new(DispatchTree::new(
            Rc::new(RefCell::new(Keymap::new(Vec::new()))),
            Rc::new(ActionRegistry::default()),
        ))
    }

    fn state(frame: &mut Frame, id: u64, value: u64) {
        let key = (
            GlobalElementId(vec![ElementId::from(id)].into()),
            TypeId::of::<u64>(),
        );
        frame.accessed_element_states.push(key.clone());
        frame.element_states.insert(
            key,
            ElementStateBox {
                inner: Box::new(value),
                #[cfg(debug_assertions)]
                type_name: "u64",
            },
        );
    }

    fn values(frame: &Frame) -> Vec<u64> {
        let mut values: Vec<_> = frame
            .element_states
            .values()
            .map(|state| *state.inner.downcast_ref::<u64>().unwrap())
            .collect();
        values.sort_unstable();
        values
    }

    #[test]
    fn the_retained_table_moves_with_new_and_updated_states() {
        let mut old = frame();
        state(&mut old, 1, 10);
        state(&mut old, 2, 20);
        let mut next = frame();
        next.state_replay.copied(0..1, 0);
        next.accessed_element_states
            .push(old.accessed_element_states[0].clone());
        old.element_states.remove(&old.accessed_element_states[1]);
        state(&mut next, 2, 21);
        state(&mut next, 3, 30);
        next.finish(&mut old);
        assert_eq!(values(&next), vec![10, 21, 30]);
        assert!(old.element_states.is_empty());
    }

    #[test]
    fn a_dropped_subtree_and_an_abandoned_layout_state_do_not_survive() {
        for abandoned in [false, true] {
            let mut old = frame();
            state(&mut old, 1, 10);
            state(&mut old, 2, 20);
            if abandoned {
                old.accessed_element_states.pop();
                old.state_keys_exact = false;
            }
            let mut next = frame();
            next.state_replay.copied(0..1, 0);
            next.accessed_element_states
                .push(old.accessed_element_states[0].clone());
            next.finish(&mut old);
            assert_eq!(values(&next), vec![10]);
            assert_eq!(values(&old), vec![20]);
        }
    }

    #[test]
    fn reordered_overlapping_copies_cover_without_visiting_their_keys() {
        let mut replay = StateReplay::default();
        replay.copied(8..20, 0);
        replay.copied(0..10, 12);
        assert!(replay.covers(20, |_| panic!("every key was copied")));
    }

    #[test]
    fn an_unreplayed_state_prevents_the_table_transfer() {
        let mut replay = StateReplay::default();
        replay.copied(1..20, 0);
        assert!(!replay.covers(20, |gap| gap.is_empty()));
        assert!(replay.covers(20, |gap| gap == (0..1)));
    }

    #[test]
    fn rolled_back_copies_cannot_keep_dropped_states() {
        let mut replay = StateReplay::default();
        replay.copied(0..20, 3);
        replay.truncate(13);
        replay.copied(15..20, 13);
        assert!(!replay.covers(20, |gap| gap.is_empty()));
        assert!(replay.covers(20, |gap| gap == (10..15)));
    }
}
