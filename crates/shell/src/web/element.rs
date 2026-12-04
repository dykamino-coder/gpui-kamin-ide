//! Элемент страницы владеет строками своих обработчиков до удаления из дерева GPUI.
use super::drag::AcceptDrag as _;
use super::element_registry::*;
pub use super::element_registry::{ensure_focus_handles, focus_mounted_view};
pub(crate) use super::element_registry::{
    hit_any_view, last_size, screen_point, view_point, window_point,
};
use gpui::prelude::*;
use gpui::{Bounds, Pixels, canvas, px};
pub fn web_view(id: impl Into<String>, radius: f32) -> impl IntoElement {
    let id = id.into();
    let fh = focus_handle_of(&id);
    let frame = canvas(
        {
            let id = id.clone();
            move |bounds: Bounds<Pixels>, window, _cx| {
                let id = id.as_str();
                let w = f32::from(bounds.size.width).round() as i32;
                let h = f32::from(bounds.size.height).round() as i32;
                super::browsers::resize(id, w, h, window.scale_factor());
                bounds
            }
        },
        {
            let id = id.clone();
            move |bounds: Bounds<Pixels>, _prepaint, window, _cx| {
                let id = id.as_str();
                super::element_paint::paint(id, radius, bounds, window);
            }
        },
    )
    .size_full();
    let fh_click = fh.clone();
    gpui::div()
        .id(gpui::SharedString::from(format!("webview:{id}")))
        .accept_drag(id.clone())
        .relative()
        .size_full()
        .key_context("webview")
        .when_some(fh, |el, fh| el.track_focus(&fh))
        .cursor(super::cursors::style(&id))
        .child(frame)
        .on_mouse_move({
            let id = id.clone();
            move |ev: &gpui::MouseMoveEvent, window, cx| {
                let id = id.as_str();
                if cx.has_active_drag() {
                    return;
                }
                let (x, y) = local(ev.position, id);
                super::input::mouse_move(
                    id,
                    x,
                    y,
                    super::input::modifiers(&ev.modifiers, ev.pressed_button),
                    false,
                );
                let _ = window;
            }
        })
        .on_mouse_down(gpui::MouseButton::Left, {
            let id = id.clone();
            move |ev: &gpui::MouseDownEvent, _w, _cx| {
                let id = id.as_str();
                let (x, y) = local(ev.position, id);
                if let Some(fh) = &fh_click {
                    _w.focus(fh, _cx);
                }
                super::focus::focus_view(id);
                super::input::click(
                    id,
                    x,
                    y,
                    ev.button,
                    false,
                    ev.click_count as i32,
                    super::input::modifiers(&ev.modifiers, Some(ev.button)),
                );
            }
        })
        .on_mouse_up(gpui::MouseButton::Left, {
            let id = id.clone();
            move |ev: &gpui::MouseUpEvent, _w, _cx| {
                let id = id.as_str();
                let (x, y) = local(ev.position, id);
                super::input::click(
                    id,
                    x,
                    y,
                    ev.button,
                    true,
                    ev.click_count as i32,
                    super::input::modifiers(&ev.modifiers, None),
                );
            }
        })
        .on_mouse_down(gpui::MouseButton::Right, {
            let id = id.clone();
            move |ev: &gpui::MouseDownEvent, _w, _cx| {
                let id = id.as_str();
                let (x, y) = local(ev.position, id);
                super::input::click(
                    id,
                    x,
                    y,
                    ev.button,
                    false,
                    ev.click_count as i32,
                    super::input::modifiers(&ev.modifiers, Some(ev.button)),
                );
            }
        })
        .on_mouse_up(gpui::MouseButton::Right, {
            let id = id.clone();
            move |ev: &gpui::MouseUpEvent, _w, _cx| {
                let id = id.as_str();
                let (x, y) = local(ev.position, id);
                super::input::click(
                    id,
                    x,
                    y,
                    ev.button,
                    true,
                    ev.click_count as i32,
                    super::input::modifiers(&ev.modifiers, None),
                );
            }
        })
        .on_mouse_down(gpui::MouseButton::Middle, {
            let id = id.clone();
            move |ev: &gpui::MouseDownEvent, _w, _cx| {
                let id = id.as_str();
                let (x, y) = local(ev.position, id);
                super::input::click(
                    id,
                    x,
                    y,
                    ev.button,
                    false,
                    ev.click_count as i32,
                    super::input::modifiers(&ev.modifiers, Some(ev.button)),
                );
            }
        })
        .on_mouse_up(gpui::MouseButton::Middle, {
            let id = id.clone();
            move |ev: &gpui::MouseUpEvent, _w, _cx| {
                let id = id.as_str();
                let (x, y) = local(ev.position, id);
                super::input::click(
                    id,
                    x,
                    y,
                    ev.button,
                    true,
                    ev.click_count as i32,
                    super::input::modifiers(&ev.modifiers, None),
                );
            }
        })
        .on_key_down({
            let id = id.clone();
            move |ev: &gpui::KeyDownEvent, _w, cx| {
                let id = id.as_str();
                if ev.keystroke.key == "escape" && super::menu_open() {
                    if let Some(tx) = crate::host_link::event_tx() {
                        let _ = tx.try_send(crate::host_link::ShellEvent::WebMenu(None));
                    }
                    cx.stop_propagation();
                    return;
                }
                let ks = &ev.keystroke;
                if ks.modifiers.control && ks.modifiers.shift && ks.key == "p" {
                    return;
                }
                super::input::key(id, ks, false);
                cx.stop_propagation();
            }
        })
        .on_key_up({
            let id = id.clone();
            move |ev: &gpui::KeyUpEvent, _w, cx| {
                let id = id.as_str();
                super::input::key(id, &ev.keystroke, true);
                cx.stop_propagation();
            }
        })
        .on_scroll_wheel({
            let id = id.clone();
            move |ev: &gpui::ScrollWheelEvent, window, _cx| {
                let id = id.as_str();
                let (x, y) = local(ev.position, id);
                let delta = ev.delta.pixel_delta(px(20.0));
                super::input::wheel(
                    id,
                    x,
                    y,
                    f32::from(delta.x),
                    f32::from(delta.y),
                    super::input::modifiers(&ev.modifiers, None),
                );
                let _ = window;
            }
        })
}
