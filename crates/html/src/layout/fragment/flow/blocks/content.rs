//! Resume block FC content from child tokens without copying the source tree.

use crate::layout::fragment::token::child_space::ChildSpace;
use crate::layout::fragment::token::execution::{ChildInput, ChildOutput, Session};
use crate::layout::fragment::token::fc::{BlockState, FcState};
use crate::layout::fragment::token::{Error, Token, TokenId, TokenStore};

pub(crate) mod tree;

/// A child FC returns its built fragment and advance along the fragmentation axis.
/// The caller resolves margins, clearance and gaps before returning; the advance
/// can be negative after applying negative margins.
pub(crate) struct Child<F> {
    pub(crate) fragment: Option<F>,
    pub(crate) next: Option<TokenId>,
    pub(crate) advance: f32,
    pub(crate) parallel: bool,
    pub(crate) break_before: bool,
}

pub(crate) struct Fragment<F> {
    pub(crate) children: Vec<(u32, F)>,
    pub(crate) block_size: f32,
}

pub(crate) struct Output<F> {
    pub(crate) fragment: Option<Fragment<F>>,
    pub(crate) next: Option<TokenId>,
}

/// The driver can keep this frame on an explicit stack while executing a child FC.
pub(crate) struct Frame<F> {
    count: u32,
    space: ChildSpace,
    previous: Option<Token>,
    session: Session<F>,
    block_size: f32,
    parallel: Option<bool>,
}

impl<F> Frame<F> {
    /// `count` addresses source FC children, not children of a paint copy.
    /// The outer algorithm owns box decorations and out-of-flow descendants.
    pub(crate) fn new(
        count: u32,
        space: &ChildSpace,
        input: Option<TokenId>,
        store: &TokenStore,
    ) -> Result<Self, Error> {
        let previous = input
            .map(|id| store.get(id).cloned().ok_or(Error::InvalidToken))
            .transpose()?;
        let state = match previous.as_ref() {
            Some(token)
                if token.oof.is_empty()
                    && token.monolithic_overflow == 0.0
                    && token.consumed.is_finite()
                    && token.consumed >= 0.0
                    && (!token.flags.break_before || (token.seq == 0 && token.consumed == 0.0))
                    && !token.flags.repeated
                    && !token.flags.by_spanner =>
            {
                match &token.fc {
                    FcState::Block(state)
                        if state.content_block_size.is_none() && state.sliced_edges.is_none() =>
                    {
                        state.clone()
                    }
                    _ => return Err(Error::InvalidToken),
                }
            }
            None => BlockState::default(),
            _ => return Err(Error::InvalidToken),
        };
        let seen_all = previous.as_ref().is_some_and(|t| t.flags.seen_all_children);
        Ok(Self {
            count,
            space: space.clone(),
            previous,
            session: Session::new(count, state, seen_all)?,
            block_size: 0.0,
            parallel: None,
        })
    }

    pub(crate) fn next(&mut self) -> Result<Option<(ChildInput, ChildSpace)>, Error> {
        let Some(pending) = self.session.next()? else {
            return Ok(None);
        };
        self.parallel = Some(pending.parallel);
        Ok(Some((
            pending,
            self.space.at_offset(self.space.offset + self.block_size)?,
        )))
    }

    pub(crate) fn accept(&mut self, output: Child<F>, store: &TokenStore) -> Result<(), Error> {
        let parallel = self.parallel.take().ok_or(Error::InvalidToken)?;
        if !output.advance.is_finite()
            || (output.break_before && output.advance != 0.0)
            || (output.fragment.is_none() && output.advance != 0.0)
        {
            return Err(Error::InvalidGeometry);
        }
        if output.next.is_some_and(|id| store.get(id).is_none()) {
            return Err(Error::InvalidToken);
        }
        if !parallel {
            self.block_size += output.advance;
            if !self.block_size.is_finite() {
                return Err(Error::InvalidGeometry);
            }
        }
        self.session.accept(ChildOutput {
            fragment: output.fragment,
            next: output.next,
            parallel: output.parallel,
            break_before: output.break_before,
        })
    }

    pub(crate) fn finish(self, store: &mut TokenStore) -> Result<Output<F>, Error> {
        let output = self.session.finish()?;
        let block_size = self.block_size.max(0.0);
        let normal_complete = output.state.child_idx == self.count && output.state.child.is_none();
        let pending = !normal_complete || !output.state.parallel.is_empty();
        let has_fragment = !output.fragments.is_empty() || !pending;
        let next = if pending {
            let fc = FcState::Block(output.state);
            let mut token = match self.previous {
                Some(previous) if has_fragment => previous.advance(block_size, fc)?,
                Some(mut previous) => {
                    previous.fc = fc;
                    previous
                }
                None => {
                    let mut token = Token::new(fc);
                    token.seq = u32::from(has_fragment);
                    token.consumed = block_size;
                    token
                }
            };
            token.at_block_end = normal_complete;
            token.flags.break_before = token.seq == 0;
            token.flags.seen_all_children = output.seen_all;
            Some(store.push(token)?)
        } else {
            None
        };
        Ok(Output {
            fragment: has_fragment.then_some(Fragment {
                children: output.fragments,
                block_size,
            }),
            next,
        })
    }
}

/// Synchronous adapter; a nested driver uses `Frame` directly.
pub(crate) fn resume<F>(
    count: u32,
    space: &ChildSpace,
    input: Option<TokenId>,
    store: &mut TokenStore,
    mut child: impl FnMut(ChildInput, &ChildSpace, &mut TokenStore) -> Result<Child<F>, Error>,
) -> Result<Output<F>, Error> {
    let mut frame = Frame::new(count, space, input, store)?;
    while let Some((input, at)) = frame.next()? {
        let output = child(input, &at, store)?;
        frame.accept(output, store)?;
    }
    frame.finish(store)
}

#[cfg(test)]
mod tests;
