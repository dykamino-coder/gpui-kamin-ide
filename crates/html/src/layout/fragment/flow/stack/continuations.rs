//! Drive an FC to completion, retaining its built fragments beside their placement.

use crate::layout::fragment::token::{Error, Space, TokenId, TokenStore};
use crate::layout::fragment::types::Frag;

pub(crate) struct Piece<F> {
    pub(crate) from: f32,
    pub(crate) block_size: f32,
    pub(crate) content: F,
}

pub(crate) struct Output<F> {
    pub(crate) fragment: Option<Piece<F>>,
    pub(crate) next: Option<TokenId>,
}

pub(crate) struct Placed<F> {
    pub(crate) geometry: Frag,
    pub(crate) space: Space,
    pub(crate) content: F,
}

/// `resume` resolves the current constraints and returns only the current fragment.
/// Source access and FC dispatch belong to the caller; this loop never rebuilds a
/// source tree or derives a continuation address from a painted slice.
pub(crate) fn fragment<F>(
    kid: usize,
    mut col: usize,
    mut offset: f32,
    space_at: &dyn Fn(usize) -> Space,
    mut resume: impl FnMut(Space, f32, Option<TokenId>, &mut TokenStore) -> Result<Output<F>, Error>,
) -> Result<Vec<Placed<F>>, Error> {
    if !offset.is_finite() {
        return Err(Error::InvalidGeometry);
    }
    let mut store = TokenStore::default();
    let mut input = None;
    let mut fragments = Vec::new();
    loop {
        let space = space_at(col);
        if space
            .block_size
            .is_none_or(|size| !size.is_finite() || size < 0.0)
            || space
                .inline_size
                .is_some_and(|size| !size.is_finite() || size < 0.0)
        {
            return Err(Error::InvalidGeometry);
        }
        let output = resume(space, offset, input, &mut store)?;
        if let Some(next) = output.next {
            let next = store.get(next).ok_or(Error::InvalidToken)?;
            if !next.consumed.is_finite() || next.consumed < 0.0 {
                return Err(Error::InvalidToken);
            }
            if let Some(input) = input {
                let previous = store.get(input).ok_or(Error::InvalidToken)?;
                if next.seq < previous.seq
                    || (output.fragment.is_some() && next.seq == previous.seq)
                {
                    return Err(Error::NoProgress);
                }
            } else if output.fragment.is_some() && next.seq == 0 {
                return Err(Error::NoProgress);
            }
            // A box can defer from a partially occupied fragmentainer. At an
            // empty start its FC must either produce a fragment or finish.
            if output.fragment.is_none() && offset <= 0.0 && space.at_start(col) {
                return Err(Error::NoProgress);
            }
        }
        if let Some(piece) = output.fragment {
            if ![piece.from, piece.block_size]
                .into_iter()
                .all(|value| value.is_finite() && value >= 0.0)
                || !(offset + piece.block_size).is_finite()
            {
                return Err(Error::InvalidGeometry);
            }
            fragments
                .try_reserve(1)
                .map_err(|_| Error::ResourceExhausted)?;
            fragments.push(Placed {
                geometry: Frag {
                    kid,
                    copy: fragments.len(),
                    col,
                    y: offset,
                    from: piece.from,
                    h: piece.block_size,
                    head: 0.0,
                    foot: 0.0,
                },
                space,
                content: piece.content,
            });
        }
        let Some(next) = output.next else {
            return Ok(fragments);
        };
        input = Some(next);
        col = col.checked_add(1).ok_or(Error::ResourceExhausted)?;
        offset = 0.0;
    }
}

#[cfg(test)]
mod tests;
