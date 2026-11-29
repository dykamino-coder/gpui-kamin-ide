//! Execute nested block FCs on a heap stack, keeping source access outside layout state.

use super::{Child, ChildSpace, Error, Frame, Output, TokenId, TokenStore};

/// A source FC either executes directly or suspends while its children execute.
pub(crate) enum Start<F> {
    Complete(Child<F>),
    Block { children: u32 },
}

/// Source handles remain stable for one layout; they never identify a paint copy.
/// Implementations resolve child constraints and build each returned fragment.
pub(crate) trait Source {
    type Node: Copy;
    type Fragment;

    fn start(
        &mut self,
        node: Self::Node,
        space: &ChildSpace,
        token: Option<TokenId>,
        store: &mut TokenStore,
    ) -> Result<Start<Self::Fragment>, Error>;

    /// `index` always addresses the original source children, including completed ones.
    fn child(
        &mut self,
        parent: Self::Node,
        index: u32,
        space: ChildSpace,
    ) -> Result<(Self::Node, ChildSpace), Error>;

    /// Wrap already executed children without traversing their source again.
    fn finish(
        &mut self,
        node: Self::Node,
        space: &ChildSpace,
        output: Output<Self::Fragment>,
    ) -> Result<Child<Self::Fragment>, Error>;
}

struct Suspended<N, F> {
    node: N,
    space: ChildSpace,
    frame: Frame<F>,
}

/// Only pending and unstarted children reach `Source::start` on continuation.
pub(crate) fn resume<S: Source>(
    source: &mut S,
    root: S::Node,
    space: &ChildSpace,
    token: Option<TokenId>,
    store: &mut TokenStore,
) -> Result<Child<S::Fragment>, Error> {
    let children = match source.start(root, space, token, store)? {
        Start::Complete(output) => return Ok(output),
        Start::Block { children } => children,
    };
    let mut stack = Vec::new();
    stack.try_reserve(1).map_err(|_| Error::ResourceExhausted)?;
    stack.push(Suspended {
        node: root,
        space: space.clone(),
        frame: Frame::new(children, space, token, store)?,
    });
    loop {
        let parent = stack.last_mut().ok_or(Error::InvalidToken)?;
        if let Some((input, at)) = parent.frame.next()? {
            let (node, space) = source.child(parent.node, input.child.index, at)?;
            match source.start(node, &space, input.child.token, store)? {
                Start::Complete(output) => parent.frame.accept(output, store)?,
                Start::Block { children } => {
                    let frame = Frame::new(children, &space, input.child.token, store)?;
                    stack.try_reserve(1).map_err(|_| Error::ResourceExhausted)?;
                    stack.push(Suspended { node, space, frame });
                }
            }
        } else {
            let completed = stack.pop().ok_or(Error::InvalidToken)?;
            let output = completed.frame.finish(store)?;
            let output = source.finish(completed.node, &completed.space, output)?;
            let Some(parent) = stack.last_mut() else {
                return Ok(output);
            };
            parent.frame.accept(output, store)?;
        }
    }
}

#[cfg(test)]
mod tests;
