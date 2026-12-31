//! A chat in the list of the sidebar.

use crate::colors::rgba;
use crate::host_link::{HoverPillSource, ShellEvent};
use crate::ui::activate::Activate;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use crate::ui::sessions::actions::menu_data;
use crate::ui::sessions::choose::choose;
use crate::ui::sessions::mark::mark;
use crate::ui::sessions::pill::pin_btn;
use crate::ui::sessions::status_dot::{Activity, activity, elapsed};
use gpui::prelude::*;
use gpui::{AnyElement, Entity, FontWeight, SharedString, div, px};
use gpui_component::input::InputState;
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The projects and their chats share the highlight and the ground of the
/// chosen chat.
pub(crate) const CHATS: Strip = Strip::new("chats", Axis::Down, m::SIDEBAR_ROW_RADIUS);

pub(crate) fn session_row(
    s: &Session,
    is_active: bool,
    gap: f32,
    rename: Option<&Entity<InputState>>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let state = activity(s);
    let waits = state == Activity::Waiting;
    let quiet = rgba(p.text_muted);
    let ink = rgba(if is_active || waits {
        p.text_primary
    } else {
        p.text_secondary
    });
    let hover_group: SharedString = format!("srow-{}", s.id).into();
    let (open, bright) = (s.open, rgba(p.text_primary));
    let spacing = m::chat_gap(gap);
    let row = div()
        .id(SharedString::from(s.id.clone()))
        .debug_selector(|| format!("session-row:{}", s.id))
        .group(hover_group.clone())
        .flex()
        .items_center()
        .gap(px(spacing))
        .w_full()
        .min_w(px(0.))
        .h(px(m::SIDEBAR_ROW_HEIGHT))
        .pl(px(m::chat_indent(gap)))
        .pr(px(m::SIDEBAR_ROW_PAD_X))
        .rounded(px(m::SIDEBAR_ROW_RADIUS))
        .text_size(px(m::SIDEBAR_FONT_SIZE))
        .text_color(ink)
        .overflow_hidden()
        // A closed chat is quieter until the pointer comes
        .when(!open && !is_active, |el| el.opacity(0.82))
        .hover(move |st| st.text_color(bright).opacity(1.0));
    let sign = mark(s, state, if is_active { ink } else { quiet }, p);

    let ground = Ground::of(is_active, rgba(p.bg_surface), rgba(p.raise));
    let tail = trailing(s, state, quiet, p);
    let pin = pin_btn(s, hover_group, quiet, ink, spacing);
    if let Some(input) = rename {
        let row = CHATS.cell(row, s.id.clone(), ground);
        // Keep the trailing slots in layout so the name clips at the same edge.
        return super::rename_row::rename_row(input, row, sign, tx, waits)
            .child(div().flex_shrink_0().invisible().child(tail))
            .child(div().flex_shrink_0().invisible().child(pin))
            .into_any_element();
    }

    let id = s.id.clone();
    // The release opens the chat: a press that is moved away does nothing. A
    // double click renames it.
    let row = CHATS
        .cell_with(row, s.id.clone(), ground, {
            let (tx, id) = (tx.clone(), id.clone());
            move |hovered| {
                let _ = tx.try_send(ShellEvent::HoverPill {
                    id: id.clone(),
                    source: HoverPillSource::Anchor,
                    hovered,
                });
            }
        })
        .map(|row| selectable(row, s, tx))
        .on_mouse_up(gpui::MouseButton::Left, {
            let tx = tx.clone();
            move |ev: &gpui::MouseUpEvent, window, cx| {
                if window.default_prevented() {
                    return;
                }
                if ev.click_count >= 2 {
                    let _ = tx.try_send(ShellEvent::BeginRename(id.clone()));
                    return;
                }
                let chosen = ShellEvent::ActivateSession(id.clone());
                choose(&tx, &id, chosen, window, cx);
            }
        })
        .child(sign)
        .child(
            crate::ui::inline_name::slot(m::SIDEBAR_FONT_SIZE)
                .debug_selector(|| format!("session-label:{}", s.id))
                .when(waits, |el| el.font_weight(FontWeight::SEMIBOLD))
                // The ellipsis needs a text of a definite width
                .child(div().w_full().truncate().child(s.name.clone())),
        )
        .child(tail)
        .child(pin);
    crate::ui::focus_ring::focusable(
        row,
        &format!("srow:{}", s.id),
        m::SIDEBAR_ROW_RADIUS,
        rgba(p.accent_primary),
    )
    .into_any_element()
}

/// The right end of the row: the chat asks for an answer, how long it has been
/// working, or when it was opened.
fn trailing(s: &Session, state: Activity<'_>, quiet: gpui::Rgba, p: &Palette) -> AnyElement {
    let end = div()
        .id(SharedString::from(format!("srow-time:{}", s.id)))
        .debug_selector(|| format!("session-time:{}", s.id))
        .flex_shrink_0()
        .text_size(px(m::FS_XS))
        .text_color(quiet);
    if state == Activity::Waiting {
        return end
            .h(px(22.0))
            .px(px(9.0))
            .flex()
            .items_center()
            .rounded(px(11.0))
            .bg(rgba(p.pill))
            .text_color(rgba(p.pill_ink))
            .font_weight(FontWeight::SEMIBOLD)
            .child("Reply")
            .into_any_element();
    }
    if state == Activity::Working {
        return end.child(elapsed(s, quiet)).into_any_element();
    }
    end.tooltip(crate::ui::tooltip::tooltip(
        crate::ui::time_fmt::absolute_ms(s.last_opened),
    ))
    .child(crate::ui::time_fmt::relative_ms(s.last_opened))
    .into_any_element()
}

/// The list and the strip open a chat on release. The strip may turn that
/// press into a drag instead. Both share keys and the secondary action.
pub(crate) fn selectable(
    row: gpui::Stateful<gpui::Div>,
    chat: &Session,
    tx: &Sender<ShellEvent>,
) -> gpui::Stateful<gpui::Div> {
    let (open, id) = (tx.clone(), chat.id.clone());
    context(row, chat, tx, false)
        .cursor_pointer()
        .on_keyboard_activate(move |window, cx| {
            choose(
                &open,
                &id,
                ShellEvent::ActivateSession(id.clone()),
                window,
                cx,
            );
        })
}

/// A context menu opened from the list of hidden tabs replaces that list.
pub(crate) fn context(
    row: gpui::Stateful<gpui::Div>,
    chat: &Session,
    tx: &Sender<ShellEvent>,
    from_overflow: bool,
) -> gpui::Stateful<gpui::Div> {
    let (tx, data) = (tx.clone(), menu_data(chat));
    row.on_pointer_press(gpui::MouseButton::Right, move |e, _, _| {
        if from_overflow {
            let _ = tx.try_send(ShellEvent::ToggleTabsOverflow(0.0, 0.0));
        }
        let (x, y) = (e.position.x.into(), e.position.y.into());
        let _ = tx.try_send(ShellEvent::OpenSessionMenu(data.clone(), x, y));
    })
}

/// The pin and the plug take the down event. Mark their release as handled
/// too, without swallowing the window's end-of-drag listener.
pub(crate) fn shortcut(button: gpui::Stateful<gpui::Div>) -> gpui::Stateful<gpui::Div> {
    button.on_mouse_up(gpui::MouseButton::Left, |_, window, _| {
        window.prevent_default()
    })
}
