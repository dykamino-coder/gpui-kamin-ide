//! Light or dark for the sites: they ask the browser what the person prefers
//! (`prefers-color-scheme`), and it answers with the theme of the program, not
//! with that of Windows. The browser has no setting for it that its windowless
//! views heed (`set_chrome_color_scheme` changes nothing there), so every site
//! is told by the call the developer tools have for it. It holds over loads.
//! The pages of extensions are not told: they get the colours themselves.

use cef::{BrowserHost, ImplBrowserHost};

/// A site that was just opened. On the thread of the browser.
pub(super) fn tell(id: &str, host: &BrowserHost) {
    if super::is_clear(id) {
        return;
    }
    let scheme = if kamin_theme::current_is_light() {
        "light"
    } else {
        "dark"
    };
    let message = serde_json::json!({
        "id": 1,
        "method": "Emulation.setEmulatedMedia",
        "params": { "features": [{ "name": "prefers-color-scheme", "value": scheme }] },
    });
    host.send_dev_tools_message(Some(message.to_string().as_bytes()));
}

/// The theme of the program has changed.
pub(crate) fn follow_theme() {
    for id in super::browsers::ids() {
        let site = id.clone();
        super::input::on_browser(&id, move |host| tell(&site, host));
    }
}
