//! Граница CEF для тестов жизненного цикла: JS исполняется отдельным renderer fixture.
//! Перехват локален потоку и не меняет диспетчер соседнего теста.
use std::cell::Cell;

thread_local! {
    static INTERCEPT: Cell<bool> = const { Cell::new(false) };
}

pub(super) fn intercept() -> bool {
    INTERCEPT.get()
}

pub(crate) struct Guard;

pub(crate) fn capture() -> Guard {
    assert!(!INTERCEPT.replace(true));
    Guard
}

impl Drop for Guard {
    fn drop(&mut self) {
        INTERCEPT.set(false);
    }
}
