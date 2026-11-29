//! Исполнение leaf до завершения: число фрагментов определяется токенами, не запасом копий.

use super::continuations::{self, Output, Piece};
use crate::layout::fragment::flow::blocks::leaf::{Fragment, Leaf};
use crate::layout::fragment::token::{Error, Space};
use crate::layout::fragment::types::Frag;

pub(crate) fn fragment_leaf(
    leaf_at: &dyn Fn(Space) -> Leaf,
    kid: usize,
    col: usize,
    offset: f32,
    space_at: &dyn Fn(usize) -> Space,
) -> Result<Vec<Frag>, Error> {
    fragment_leaf_with_space(leaf_at, kid, col, offset, space_at).map(|fragments| {
        fragments
            .into_iter()
            .map(|fragment| fragment.geometry)
            .collect()
    })
}

/// Preserve the FC output and the exact constraints used to produce it.
pub(crate) fn fragment_leaf_with_space(
    leaf_at: &dyn Fn(Space) -> Leaf,
    kid: usize,
    col: usize,
    offset: f32,
    space_at: &dyn Fn(usize) -> Space,
) -> Result<Vec<continuations::Placed<Fragment>>, Error> {
    continuations::fragment(kid, col, offset, space_at, |space, offset, input, store| {
        let output = leaf_at(space).resume(space, offset, input, store)?;
        Ok(Output {
            fragment: output.fragment.map(|fragment| Piece {
                from: fragment.from,
                block_size: fragment.block_size,
                content: fragment,
            }),
            next: output.next,
        })
    })
}
