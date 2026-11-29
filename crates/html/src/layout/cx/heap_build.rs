//! The one synchronous entry into the heap-continued box builder.
//!
//! The builder keeps its own recursion on a `reblessive` heap stack, but some
//! boxes (floats, tables, MathML, out-of-flow and margin-collapse preparation)
//! start a nested build from synchronous code. Each such entry descends like any
//! other recursive tree phase (`gpui::descend`), so nested entries at any
//! document depth continue on new stack segments instead of the thread stack.

/// Run a synchronous build entry on a fresh heap stack.
pub(crate) fn on_heap<R>(build: impl FnOnce(&mut reblessive::Stack) -> R) -> R {
    gpui::descend(|| build(&mut reblessive::Stack::new()))
}
