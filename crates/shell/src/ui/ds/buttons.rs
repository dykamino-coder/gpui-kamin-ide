//! Buttons for panels and glass. A disabled button has neither focus nor input handlers.

use crate::colors::{rgba, tint};
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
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
    focusable(b, &id, RADIUS, rgba(p.accent_primary))
}

type Face = gpui::Stateful<gpui::Div>;

/// A button whose content determines its geometry, including preview tiles.
/// The same id owns the pointer, keyboard activation and focus outline.
pub(crate) fn custom(
    id: impl Into<SharedString>,
    radius: f32,
    p: &Palette,
    press: impl Fn(&mut gpui::Window, &mut gpui::App) + 'static,
    content: impl FnOnce(Face) -> Face,
) -> AnyElement {
    let id = id.into();
    let body = content(div().id(id.clone()).rounded(px(radius)));
    action(body, &id, radius, p, press)
}

/// Bind a shaped button to its existing focus key. The element ID may
/// belong to a gliding strip, and need not be the keyboard navigation ID.
pub(crate) fn action(
    body: Face,
    key: &str,
    radius: f32,
    p: &Palette,
    press: impl Fn(&mut gpui::Window, &mut gpui::App) + 'static,
) -> AnyElement {
    focusable(bind(body, press), key, radius, rgba(p.accent_primary)).into_any_element()
}

/// `action` for what cannot be taken back: the mouse acts on release.
pub(crate) fn release(
    body: Face,
    key: &str,
    radius: f32,
    p: &Palette,
    act: impl Fn(&mut gpui::Window, &mut gpui::App) + 'static,
) -> AnyElement {
    let body = enabled(body).on_release(act);
    focusable(body, key, radius, rgba(p.accent_primary)).into_any_element()
}
/// `release` for a button that may appear under the pointer after a click.
pub(crate) fn first_release(
    body: Face,
    key: &str,
    radius: f32,
    p: &Palette,
    act: impl Fn(&mut gpui::Window, &mut gpui::App) + 'static,
) -> AnyElement {
    let body = enabled(body).on_first_release(act);
    focusable(body, key, radius, rgba(p.accent_primary)).into_any_element()
}
/// For a strip cell that receives its focus ring after its icon and text,
/// or an inline affordance whose keyboard target is the containing row.
pub(crate) fn bind(
    body: Face,
    press: impl Fn(&mut gpui::Window, &mut gpui::App) + 'static,
) -> Face {
    enabled(body).on_press(press)
}

/// Mouse down commits the action. Give immediate feedback without a timer.
fn enabled(b: Face) -> Face {
    b.cursor_pointer().active(|s| s.opacity(0.82))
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
    enabled(b.hover(move |s| s.bg(over)))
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
