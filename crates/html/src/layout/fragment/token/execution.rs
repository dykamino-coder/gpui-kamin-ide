//! Execute pending children in source order without visiting completed children.

use crate::layout::fragment::token::cursor::{Child, ChildCursor};
use crate::layout::fragment::token::fc::{BlockState, ChildToken};
use crate::layout::fragment::token::{Error, TokenId};

/// A normal-flow box may finish before its continuing overflow.
pub(crate) struct ChildOutput<F> {
    pub(crate) fragment: Option<F>,
    pub(crate) next: Option<TokenId>,
    pub(crate) parallel: bool,
    /// A boundary before an unstarted child: its FC has not executed yet.
    pub(crate) break_before: bool,
}

pub(crate) struct ChildrenOutput<F> {
    pub(crate) fragments: Vec<(u32, F)>,
    pub(crate) state: BlockState,
    pub(crate) seen_all: bool,
}

#[derive(Clone, Copy)]
pub(crate) struct ChildInput {
    pub(crate) child: Child,
    pub(crate) parallel: bool,
}

/// A suspended parent lives on the heap while the driver executes its child.
/// The session is movable and never calls a child recursively.
pub(crate) struct Session<F> {
    cursor: ChildCursor<'static>,
    state: BlockState,
    fragments: Vec<(u32, F)>,
    current: Option<ChildInput>,
    main_idx: Option<u32>,
    count: u32,
    seen_all: bool,
    finished: bool,
}

impl<F> Session<F> {
    pub(crate) fn new(count: u32, mut state: BlockState, seen_all: bool) -> Result<Self, Error> {
        let cursor = ChildCursor::owned(count, &mut state, seen_all)?;
        let main_idx = state.child.map(|_| state.child_idx);
        state.child = None;
        Ok(Self {
            cursor,
            state,
            fragments: Vec::new(),
            current: None,
            main_idx,
            count,
            seen_all,
            finished: false,
        })
    }

    pub(crate) fn next(&mut self) -> Result<Option<ChildInput>, Error> {
        if self.current.is_some() {
            return Err(Error::InvalidToken);
        }
        if self.finished {
            return Ok(None);
        }
        let Some(child) = self.cursor.next() else {
            self.finished = true;
            self.seen_all = true;
            return Ok(None);
        };
        let input = ChildInput {
            child,
            parallel: child.token.is_some() && self.main_idx != Some(child.index),
        };
        self.current = Some(input);
        Ok(Some(input))
    }

    pub(crate) fn accept(&mut self, output: ChildOutput<F>) -> Result<(), Error> {
        let ChildInput { child, parallel } = self.current.take().ok_or(Error::InvalidToken)?;
        if output.break_before {
            if child.token.is_some()
                || output.fragment.is_some()
                || output.next.is_some()
                || output.parallel
            {
                return Err(Error::InvalidToken);
            }
            self.state.child_idx = child.index;
            self.seen_all = false;
            self.finished = true;
            return Ok(());
        }
        if let Some(fragment) = output.fragment {
            self.fragments
                .try_reserve(1)
                .map_err(|_| Error::ResourceExhausted)?;
            self.fragments.push((child.index, fragment));
        }
        if let Some(token) = output.next {
            if !(parallel || output.parallel) {
                self.state.child_idx = child.index;
                self.state.child = Some(token);
                self.seen_all = child.index + 1 == self.count;
                self.finished = true;
                return Ok(());
            }
            self.state
                .parallel
                .try_reserve(1)
                .map_err(|_| Error::ResourceExhausted)?;
            self.state.parallel.push(ChildToken {
                idx: child.index,
                token,
            });
        }
        // An earlier parallel continuation cannot rewind the normal-flow cursor.
        self.state.child_idx = self.state.child_idx.max(child.index + 1);
        Ok(())
    }

    pub(crate) fn finish(self) -> Result<ChildrenOutput<F>, Error> {
        if !self.finished || self.current.is_some() {
            return Err(Error::InvalidToken);
        }
        Ok(ChildrenOutput {
            fragments: self.fragments,
            state: self.state,
            seen_all: self.seen_all,
        })
    }
}

/// Source child count and order are stable throughout one layout.
/// The callback owns geometry and margins; this adapter owns cursor transitions.
pub(crate) fn execute<F>(
    count: u32,
    previous: &BlockState,
    seen_all: bool,
    mut resume: impl FnMut(ChildInput) -> Result<ChildOutput<F>, Error>,
) -> Result<ChildrenOutput<F>, Error> {
    let mut session = Session::new(count, previous.clone(), seen_all)?;
    while let Some(input) = session.next()? {
        session.accept(resume(input)?)?;
    }
    session.finish()
}

#[cfg(test)]
mod tests;
