//! Owned buffers of continuation values kept by document fragments.

use super::{Token, fc::FcState};
use kamin_heap::Ops;

fn buffer<T>(items: &Vec<T>, ops: &mut Ops) -> usize {
    ops.buffer(items.as_ptr(), items.capacity())
}

impl Token {
    pub(crate) fn heap(&self, ops: &mut Ops) -> usize {
        buffer(&self.oof, ops)
            + match &self.fc {
                FcState::Block(state) => {
                    buffer(&state.float_exclusions, ops) + buffer(&state.parallel, ops)
                }
                FcState::Flex(state) => buffer(&state.items, ops),
                FcState::Grid(state) => buffer(&state.items, ops),
                FcState::Table(state) => buffer(&state.cells, ops),
                FcState::Inline(_) | FcState::Multicol(_) => 0,
            }
    }
}
