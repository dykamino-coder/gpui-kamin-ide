//! KaminIDE patch: unwind-safe temporary line-cache policies for layout passes.

use std::cell::Cell;

thread_local! {
    static RELEASED: Cell<bool> = const { Cell::new(false) };
    static SEALED: Cell<bool> = const { Cell::new(false) };
}

pub(crate) fn layouts_released() -> bool { RELEASED.with(Cell::get) }
pub(super) fn layouts_sealed() -> bool { SEALED.with(Cell::get) }

/// Exchange the release scope with a deferred paint's captured scope.
pub(crate) fn swap_layouts_released(released: &mut bool) {
    *released = RELEASED.with(|scope| scope.replace(*released));
}

fn enter<R>(scope: &'static std::thread::LocalKey<Cell<bool>>, f: impl FnOnce() -> R) -> R {
    struct Restore(&'static std::thread::LocalKey<Cell<bool>>, bool);
    impl Drop for Restore {
        fn drop(&mut self) { self.0.with(|scope| scope.set(self.1)); }
    }
    let _restore = Restore(scope, scope.with(|scope| scope.replace(true)));
    f()
}

/// Keep frame caches unchanged during a pass: a miss is uncached, a hit stays
/// in its existing frame. Restore this policy even when a pass unwinds.
pub(crate) fn with_layouts_sealed<R>(f: impl FnOnce() -> R) -> R { enter(&SEALED, f) }

/// Release looked-up lines from frame caches, without caching new lines.
pub(crate) fn with_layouts_released<R>(f: impl FnOnce() -> R) -> R { enter(&RELEASED, f) }
