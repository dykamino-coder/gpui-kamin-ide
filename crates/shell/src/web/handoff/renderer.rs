//! Run the two ends of a state handoff on the owning CEF thread.
use super::{PENDING, pending};

// A throttled page must be able to post its final snapshot. Wake Chromium only:
// the panel stays hidden for the extension and never starts a catch-up.
pub(super) fn request(id: String, incarnation: u64, token: u64, evict: bool) {
    crate::web::input::run_on_cef(move || {
        if PENDING
            .lock()
            .unwrap()
            .get(&id)
            .is_none_or(|p| p.token != token)
        {
            return;
        }
        crate::web::input::with_host(&id, incarnation, |host| {
            use cef::{ImplBrowser, ImplBrowserHost, ImplFrame};
            if !crate::web::visibility::is_awake(&id) {
                host.was_hidden(0);
            }
            if let Some(frame) = host.browser().and_then(|b| b.main_frame()) {
                let js = format!("window.__kaminHandoff({token},{evict})");
                frame.execute_java_script(
                    Some(&js.as_str().into()),
                    Some(&"kamin://deliver".into()),
                    0,
                );
            }
        });
    });
}

pub(super) fn cancel(id: &str, incarnation: u64, token: u64) {
    crate::web::browsers::execute_script(id, &format!("window.__kaminCancelHandoff({token})"));
    let id = id.to_owned();
    crate::web::input::run_on_cef(move || {
        crate::web::input::with_host(&id, incarnation, |host| {
            use cef::ImplBrowserHost;
            if !pending(&id)
                && !crate::web::visibility::is_awake(&id)
                && !crate::host::webview_page::retained(&id)
            {
                host.was_hidden(1);
            }
        });
    });
}
