//! What the mouse and the keyboard do with a tool, wherever it is shown: a tile
//! of a rail or the sidebar, or a tab of a strip.

use gpui::prelude::*;
use gpui::{Div, MouseButton, MouseDownEvent, MouseMoveEvent, Pixels, Point, Stateful};
use smol::channel::Sender;

use crate::activity::PanelSlot;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;

/// A press may begin a drag: the tool opens when the button is released
/// without one. `past_middle` tells whether a dragged tool goes after this one.
pub(crate) fn tool_gestures(
    el: Stateful<Div>,
    slot: PanelSlot,
    id: &str,
    index: usize,
    tx: &Sender<ShellEvent>,
    past_middle: impl Fn(Point<Pixels>) -> bool + 'static,
) -> Stateful<Div> {
    let send = |event: fn(PanelSlot, String, f32, f32) -> ShellEvent| {
        let (tx, id) = (tx.clone(), id.to_string());
        move |e: &MouseDownEvent| {
            let (x, y) = (e.position.x.into(), e.position.y.into());
            let _ = tx.try_send(event(slot, id.clone(), x, y));
        }
    };
    let (press, menu) = (
        send(ShellEvent::ToolPress),
        send(ShellEvent::OpenToolTabMenu),
    );
    let (by_key, key_id) = (tx.clone(), id.to_string());
    let (clicked, clicked_id) = (tx.clone(), id.to_string());
    let over = tx.clone();
    el.on_keyboard_activate(move |_, _| {
        let _ = by_key.try_send(ShellEvent::ShowTool(slot, key_id.clone()));
    })
    .on_mouse_down(MouseButton::Left, move |e, _, _| press(e))
    .on_mouse_down(MouseButton::Right, move |e, _, cx| {
        cx.stop_propagation();
        menu(e);
    })
    // It is told before the end of the press, which shows the tool.
    .on_click(move |e, window, cx| {
        if !matches!(e, gpui::ClickEvent::Keyboard(_))
            && let Some(press) = crate::state::tool_keys::clicked(&clicked_id, window, cx)
        {
            let _ = clicked.try_send(ShellEvent::ToolClicked(press));
        }
    })
    .on_mouse_move(move |e: &MouseMoveEvent, _, _| {
        if e.pressed_button == Some(MouseButton::Left) {
            let at = index + usize::from(past_middle(e.position));
            let _ = over.try_send(ShellEvent::ToolDragOverTab(slot, at));
        }
    })
}
