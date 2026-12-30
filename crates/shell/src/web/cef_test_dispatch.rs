//! Граница CEF для тестов жизненного цикла: JS исполняется отдельным renderer fixture.
//! Перехват локален потоку и не меняет диспетчер соседнего теста.
use std::cell::Cell;

thread_local! {
    static INTERCEPT: Cell<bool> = const { Cell::new(false) };
    static POSTS: Cell<usize> = const { Cell::new(0) };
}

pub(super) fn intercept() -> bool {
    if INTERCEPT.get() {
        POSTS.set(POSTS.get() + 1);
        return true;
    }
    false
}

pub(crate) struct Guard;

impl Guard {
    pub(in crate::web) fn count(&self) -> usize {
        POSTS.get()
    }
}

pub(crate) fn capture() -> Guard {
    assert!(!INTERCEPT.replace(true));
    POSTS.set(0);
    Guard
}

impl Drop for Guard {
    fn drop(&mut self) {
        INTERCEPT.set(false);
    }
}
