//! The address of the web panel follows the page: links, redirects, Back and
//! `history.pushState`. A half-typed address is not taken away.

use gpui::{Context, Focusable, Window};

use crate::root::RootView;

#[derive(Default)]
pub(crate) struct PageAddress {
    /// What the page has open; `None` until the first page.
    pub(crate) page: Option<String>,
    /// What the field got last: other text there is the user's.
    shown: String,
    pending: bool,
}

impl PageAddress {
    pub(crate) fn changed(&mut self, url: String) {
        self.page = Some(url);
        self.pending = true;
    }

    /// New text for the field, once per navigation.
    fn take(&mut self, text: &str, focused: bool) -> Option<String> {
        if !std::mem::take(&mut self.pending) {
            return None;
        }
        let typing = focused && text != self.shown;
        self.shown = self.page.clone()?;
        (!typing && text != self.shown).then(|| self.shown.clone())
    }
}

impl RootView {
    pub(crate) fn show_page_address(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.browser_input.clone() else {
            return;
        };
        let state = input.read(cx);
        let focused = state.focus_handle(cx).is_focused(window);
        if let Some(url) = self.page_address.take(&state.value(), focused) {
            crate::state::input_value::set_value_emit(&input, url, window, cx);
        }
    }

    /// Open the page of another session.
    pub(crate) fn restore_page(&mut self, url: String) {
        if self.page_address.page.as_ref() != Some(&url) {
            crate::web::navigate("browser", &url);
            self.page_address.changed(url);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::PageAddress;

    #[test]
    fn the_field_follows_the_page_but_keeps_what_is_being_typed() {
        let mut address = PageAddress::default();
        assert_eq!(address.take("https://start/", false), None);
        address.changed("https://a/".into());
        assert_eq!(address.take("start", false).as_deref(), Some("https://a/"));
        assert_eq!(address.take("https://a/", false), None);
        // Focused and untouched: still follows.
        address.changed("https://a/#x".into());
        assert_eq!(
            address.take("https://a/", true).as_deref(),
            Some("https://a/#x")
        );
        address.changed("https://b/".into());
        assert_eq!(address.take("exam", true), None);
        // Enter gives the focus to the page.
        address.changed("https://example.org/".into());
        assert_eq!(
            address.take("example.org", false).as_deref(),
            Some("https://example.org/")
        );
    }
}
