//! Элемент страницы владеет строками своих обработчиков до удаления из дерева GPUI.
use super::drag::AcceptDrag as _;
pub(crate) use super::element_registry::has_window_focus;
pub(super) use super::element_registry::view_with_focus;
use super::element_registry::*;
pub use super::element_registry::{ensure_focus_handles, focus_mounted_view};
pub(crate) use super::element_registry::{
    hit_any_view, last_size, screen_point, view_point, window_point,
};
use gpui::prelude::*;
use gpui::{Bounds, Corners, Pixels, canvas, px};
/// `corners` are of the page: those of its panel where it ends together with it.
pub fn web_view(id: impl Into<String>, corners: Corners<Pixels>) -> impl IntoElement {
    let id = id.into();
    let fh = focus_handle_of(&id);
    let frame = canvas(
        {
            let id = id.clone();
            move |bounds: Bounds<Pixels>, window, _cx| {
                let id = id.as_str();
                let w = f32::from(bounds.size.width).round() as i32;
                let h = f32::from(bounds.size.height).round() as i32;
                if !kamin_metrics::layout_moving() {
                    super::browsers::resize(id, w, h, window.scale_factor());
                }
                window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal)
            }
        },
        {
            let (id, fh) = (id.clone(), fh.clone());
            move |bounds: Bounds<Pixels>, hitbox, window, cx| {
                if let Some(fh) = &fh {
                    super::ime::register(&id, fh, bounds, window, cx);
                }
                super::element_paint::paint(&id, corners, bounds, window);
                super::pointer::track(id, hitbox, window);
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
        .key_context(if id == crate::host::webview_documents::CHAT_VIEW_ID {
            "webview Chat"
        } else {
            "webview"
        })
        .when_some(fh, |el, fh| el.track_focus(&fh))
        .cursor(super::cursors::style(&id))
        .child(frame)
        .on_any_mouse_down({
            let id = id.clone();
            move |ev: &gpui::MouseDownEvent, window, cx| {
                if ev.button == gpui::MouseButton::Left {
                    if let Some(fh) = &fh_click {
                        window.focus(fh, cx);
                    }
                    super::focus::focus_view(&id);
                    super::held::turned_to(&id);
                }
                super::pointer::pressed(&id, ev);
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
                if ks.modifiers.control
                    && ks.modifiers.shift
                    && ks.key == "p"
                    && !crate::host::webview_page::is_modal(id)
                {
                    return;
                }
                if crate::dead_key::left_to_system(ev) {
                    super::keyboard::code(id, ks, false);
                    return;
                }
                super::keyboard::key(id, ks, false);
                cx.stop_propagation();
            }
        })
        .on_key_up({
            let id = id.clone();
            move |ev: &gpui::KeyUpEvent, _w, cx| {
                let id = id.as_str();
                super::keyboard::key(id, &ev.keystroke, true);
                cx.stop_propagation();
            }
        })
        .on_scroll_wheel({
            let id = id.clone();
            move |ev: &gpui::ScrollWheelEvent, _, _| {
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
            }
        })
}
