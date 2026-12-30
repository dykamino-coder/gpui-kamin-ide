//! Buttons for panels and glass. A disabled button has neither focus nor input handlers.

use crate::colors::{rgba, tint};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use m::controls::{BUTTON_HEIGHT, BUTTON_PADDING, BUTTON_RADIUS as RADIUS};

/// Quiet buttons on glass use its track and ink.
#[derive(Clone, Copy, PartialEq)]
pub enum DsBtn {
    Primary,
    Secondary,
    Quiet,
    Danger,
    Ghost,
}

pub fn ds_btn(
    kind: DsBtn,
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    p: &Palette,
) -> impl IntoElement + StatefulInteractiveElement + ParentElement + Styled {
    let id = id.into();
    let b = face(kind, id.clone(), label.into(), false, p);
    crate::ui::focus_ring::focusable(b, &id, RADIUS, rgba(p.accent_primary))
}

pub(crate) fn disabled(
    kind: DsBtn,
    id: SharedString,
    label: SharedString,
    p: &Palette,
) -> AnyElement {
    face(kind, id, label, true, p).into_any_element()
}

fn face(
    kind: DsBtn,
    id: SharedString,
    label: SharedString,
    disabled: bool,
    p: &Palette,
) -> gpui::Stateful<gpui::Div> {
    let clear = tint(rgba(p.pill), 0.0);
    let [fill, over, ink] = match kind {
        DsBtn::Primary => [rgba(p.pill), tint(rgba(p.pill), 0.86), rgba(p.pill_ink)],
        DsBtn::Quiet => [rgba(p.glass.track), rgba(p.glass.fill_2), rgba(p.glass.ink)],
        DsBtn::Secondary => [rgba(p.raise), rgba(p.bg_surface), rgba(p.text_primary)],
        DsBtn::Danger => {
            let red = rgba(p.accent_red);
            [tint(red, 0.16), tint(red, 0.26), red]
        }
        DsBtn::Ghost => [clear, rgba(p.raise), rgba(p.text_secondary)],
    };
    let b = div()
        .id(id)
        .flex_shrink_0()
        .h(px(BUTTON_HEIGHT))
        .px(px(BUTTON_PADDING))
        .flex()
        .items_center()
        .rounded(px(RADIUS))
        .bg(fill)
        .text_size(px(m::FS_LINE))
        .font_weight(gpui::FontWeight::MEDIUM)
        .text_color(ink)
        .when(!label.is_empty(), |b| b.child(label));
    if disabled {
        return b
            .opacity(m::controls::DISABLED_OPACITY)
            .cursor(gpui::CursorStyle::OperationNotAllowed);
    }
    b.cursor_pointer()
        .hover(move |s| s.bg(over))
        .active(move |s| s.opacity(0.82))
}

/// One of each.
pub fn sample_buttons(p: &Palette) -> AnyElement {
    div()
        .flex()
        .flex_wrap()
        .gap(px(m::SPACE_2))
        .child(ds_btn(DsBtn::Primary, "ds-btn-primary", "Primary", p))
        .child(ds_btn(DsBtn::Secondary, "ds-btn-secondary", "Secondary", p))
        .child(ds_btn(DsBtn::Danger, "ds-btn-danger", "Danger", p))
        .child(ds_btn(DsBtn::Ghost, "ds-btn-ghost", "Ghost", p))
        .into_any_element()
}
