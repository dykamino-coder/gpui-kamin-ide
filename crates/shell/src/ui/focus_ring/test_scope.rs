//! Isolate the process-wide focus registry until the test's windows are gone.

use std::cell::Cell;
use std::sync::{Mutex, MutexGuard};

static SERIAL: Mutex<()> = Mutex::new(());
thread_local! {
    static ACTIVE: Cell<bool> = const { Cell::new(false) };
}

pub(crate) struct Scope {
    cx: gpui::TestAppContext,
    _guard: MutexGuard<'static, ()>,
}

pub(crate) fn isolate(cx: &gpui::TestAppContext) -> Scope {
    assert!(!ACTIVE.get(), "focus test scopes must not nest");
    let guard = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    super::reset_for_tests();
    ACTIVE.set(true);
    Scope {
        cx: cx.clone(),
        _guard: guard,
    }
}

pub(crate) fn assert_isolated() {
    assert!(
        ACTIVE.get(),
        "focus UI tests must hold test_scope::isolate(cx)"
    );
}

impl Drop for Scope {
    fn drop(&mut self) {
        // The macro's App::quit is a no-op on the test platform. Explicit
        // TestAppContext shutdown clears window element leases before unlock.
        self.cx.quit();
        ACTIVE.set(false);
    }
}

#[gpui::test]
fn isolation_outlives_windows_even_when_the_test_context_is_retained(
    cx: &mut gpui::TestAppContext,
) {
    use gpui::{IntoElement, Render, div, prelude::*, px};
    struct Row;
    impl Render for Row {
        fn render(
            &mut self,
            _: &mut gpui::Window,
            _: &mut gpui::Context<Self>,
        ) -> impl IntoElement {
            super::focusable(
                div().id("scope-row").size(px(20.)),
                "scope-row",
                2.,
                gpui::red().into(),
            )
        }
    }
    let scope = isolate(cx);
    let (_, visual) = cx.add_window_view(|_, _| Row);
    visual.update(|window, cx| window.draw(cx).clear(cx));
    assert_eq!(super::debug_counts().0, 1);
    let lease =
        visual.update(|_, cx| std::sync::Arc::downgrade(&super::registry::own("scope-row", cx)));
    assert!(SERIAL.try_lock().is_err());
    drop(scope);
    assert!(
        lease.upgrade().is_none(),
        "shutdown drops window leases first"
    );
    let _guard = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
}
