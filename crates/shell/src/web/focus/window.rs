//! The keyboard while no page has it: the root of the window owns it then.

use gpui::{App, FocusHandle, Global, IntoElement, Styled, Window, canvas};

struct Root(FocusHandle);

impl Global for Root {}

pub(crate) fn own_keys(root: &FocusHandle, cx: &mut App) {
    cx.set_global(Root(root.clone()));
}

/// Takes the keyboard from the page or the element that has it.
pub(crate) fn give_back_keys(window: &mut Window, cx: &mut App) {
    super::blur_all();
    if let Some(root) = cx.try_global::<Root>().map(|root| root.0.clone()) {
        window.focus(&root, cx);
    }
}

/// A press beside the pages took the keyboard from the page that still has the
/// focus of the window. It was no reason to: the page goes on where it was.
pub(crate) fn keep_page_keys(window: &Window) {
    if let Some(view) = crate::web::element::view_with_focus(window) {
        super::focus_view(&view);
    }
}

/// Hears the text that comes without a key while nothing on the screen has the
/// keyboard: the window has it, or a page that has left the screen.
/// `calls`: what nobody hears is for the active chat all the same.
pub(crate) fn own_text(root: &FocusHandle, calls: bool) -> impl IntoElement {
    let root = root.clone();
    canvas(
        |_, _, _| (),
        move |bounds, (), window, cx| {
            super::held::calls(calls);
            if let Some(at) = window.focused(cx)
                && (at == root || !root.contains(&at, window))
            {
                crate::web::ime::register("", &at, bounds, window, cx);
            }
        },
    )
    .absolute()
}
