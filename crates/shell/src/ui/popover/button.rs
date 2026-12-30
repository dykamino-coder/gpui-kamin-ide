//! The buttons with words of dialogs and notes.

use crate::ui::activate::Activate;
use crate::ui::ds::buttons::{DsBtn, disabled, ds_btn};
use gpui::{AnyElement, App, IntoElement, SharedString, Window};
use kamin_theme::Palette;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Quiet,
    /// What the person most likely came for.
    Main,
    /// It takes something away.
    Red,
}

/// `off`: it cannot be pressed now.
pub(crate) fn button(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    kind: Kind,
    off: bool,
    p: &Palette,
    act: impl Fn(&mut Window, &mut App) + 'static,
) -> AnyElement {
    let variant = match kind {
        Kind::Quiet => DsBtn::Quiet,
        Kind::Main => DsBtn::Primary,
        Kind::Red => DsBtn::Danger,
    };
    if off {
        return disabled(variant, id.into(), label.into(), p);
    }
    ds_btn(variant, id, label, p)
        .on_press(act)
        .into_any_element()
}
