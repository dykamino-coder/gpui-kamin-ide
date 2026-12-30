//! Finish CEF creation before retiring a browser that arrived too late.

use crate::web::{input, process};
use cef::{ImplBrowser, ImplBrowserHost};

pub(super) fn accept(number: i32, register: impl FnOnce() -> Option<bool>) -> Option<bool> {
    let live = process::exit::opened(number);
    finish(live, register, move || {
        // A retry may already own the view. Address only the original CEF
        // instance, and do nothing if the exit sweep has already closed it.
        if let Some(host) =
            cef::browser_host_get_browser_by_identifier(number).and_then(|browser| browser.host())
        {
            crate::web::diag_sink::emit_line(format!(
                "[webview] closing late creation after callback, live={live}"
            ));
            host.close_browser(1);
        }
    })
}

fn finish(
    live: bool,
    register: impl FnOnce() -> Option<bool>,
    retire: impl FnOnce() + Send + 'static,
) -> Option<bool> {
    if live && let Some(pending_resize) = register() {
        return Some(pending_resize);
    }
    // Alloy still calls NotifyBrowserCreated on the platform delegate after
    // OnAfterCreated returns. Closing a windowless browser inline can destroy
    // that delegate on this very stack. Post even when already on TID_UI.
    input::run_on_cef(retire);
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web::runtime::{DEADLINE, Runtime};
    use std::time::Instant;

    #[test]
    fn late_completion_cannot_close_synchronously_or_replace_the_retry() {
        let posted = input::test_dispatch::capture();
        let mut views = Runtime::default();
        let start = Instant::now();
        let old = views.request("chat", "owner", None, false, start).unwrap();
        let expired = start + DEADLINE;
        views.failure("chat", old, expired);
        let now = expired + DEADLINE;
        let new = views.request("chat", "owner", None, false, now).unwrap();
        let result = finish(
            true,
            || views.created("chat", old, 11, now).ok(),
            || panic!("reentrant close"),
        );
        assert_eq!(result, None);
        assert_eq!(posted.count(), 1);
        assert_eq!(
            finish(
                true,
                || views.created("chat", new, 22, now).ok(),
                || unreachable!()
            ),
            Some(false)
        );
        assert_eq!(posted.count(), 1);
        assert_eq!(views.entries["chat"].browser, Some(22));
    }

    #[test]
    fn creation_during_exit_is_retired_without_registration() {
        let posted = input::test_dispatch::capture();
        assert_eq!(
            finish(false, || unreachable!(), || panic!("reentrant close")),
            None
        );
        assert_eq!(posted.count(), 1);
    }
}
