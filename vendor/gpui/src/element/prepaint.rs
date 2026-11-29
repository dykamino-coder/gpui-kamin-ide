//! Heap-backed prepaint continuations and restoring traversal scopes.
// KaminIDE patch: descendant visits yield to one explicit stack rather than
// retaining every adapter and its window callbacks on the thread stack.

use crate::{App, Window};
use std::{cell::RefCell, future::Future, pin::Pin, rc::Rc};

pub use reblessive::Stk as PrepaintStack;
/// A suspended prepaint continuation stored on the heap.
pub type PrepaintFuture<'a, T> = Pin<Box<dyn Future<Output = T> + 'a>>;

/// Access to the current pass between descendant visits. A window borrow cannot
/// escape `with`, so suspended continuations never retain a mutable window borrow.
#[derive(Clone)]
pub struct PrepaintContext<'env>(Rc<RefCell<(&'env mut Window, &'env mut App)>>);

/// Restores a traversal scope when its descendant visit completes or unwinds.
#[must_use]
pub struct PrepaintScope<'a>(Option<Box<dyn FnOnce() + 'a>>);

impl Drop for PrepaintScope<'_> {
    fn drop(&mut self) {
        if let Some(restore) = self.0.take() {
            restore();
        }
    }
}

impl<'env> PrepaintContext<'env> {
    /// Start a prepaint traversal with exclusive access to its window and app.
    pub fn new(window: &'env mut Window, app: &'env mut App) -> Self {
        Self(Rc::new(RefCell::new((window, app))))
    }

    /// Borrow the window and application between descendant visits.
    pub fn with<R>(&self, f: impl FnOnce(&mut Window, &mut App) -> R) -> R {
        let mut state = self.0.borrow_mut();
        let (window, app) = &mut *state;
        f(window, app)
    }

    /// Enter a scope whose restoration runs after descendants, including unwind.
    pub fn scope<'a, S: 'a>(
        &self,
        enter: impl FnOnce(&mut Window, &mut App) -> S,
        restore: impl FnOnce(&mut Window, &mut App, S) + 'a,
    ) -> PrepaintScope<'a>
    where
        'env: 'a,
    {
        let state = self.with(enter);
        let context = self.clone();
        PrepaintScope(Some(Box::new(move || {
            context.with(|window, app| {
                restore(window, app, state);
                if std::thread::panicking() {
                    window.invalidate_prepaint_continuation();
                }
            });
        })))
    }
}
