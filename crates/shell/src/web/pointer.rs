//! Мышь над страницами: последнее положение, уход курсора и захват кнопки.
//!
//! Страница живёт без своего окна, поэтому о мыши знает только то, что ей
//! передали. Здесь держится то, что в обычном окне делает система:
//! - движение прореживается, но ПОСЛЕДНЕЕ положение доходит всегда;
//! - курсор ушёл на другую страницу, на наш интерфейс или из окна — страница
//!   получает уход, иначе её подсветка остаётся навсегда;
//! - кнопка нажата на странице — движение и отпускание идут ей и за её краем,
//!   иначе выделение текста и перетаскивание залипают.

use super::pointer_state::{At, Pointer};
use cef::ImplBrowserHost;
use gpui::{DispatchPhase, Hitbox, MouseButton, MouseMoveEvent, MouseUpEvent};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

static POINTER: Mutex<Pointer> = Mutex::new(Pointer::new());

fn pointer() -> MutexGuard<'static, Pointer> {
    POINTER.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn send_move(id: &str, at: At, leave: bool) {
    super::input::on_browser(id, move |host| {
        host.send_mouse_move_event(Some(&at.event()), leave as i32);
    });
}

fn moved(id: &str, at: At) {
    let step = pointer().moved(id, at, Instant::now());
    if let Some((view, last)) = step.leave {
        send_move(&view, last, true);
    }
    let Some((serial, wait)) = step.send else {
        return;
    };
    super::input::run_on_cef_after(wait, move || {
        let Some((id, at)) = pointer().due(serial, Instant::now()) else {
            return;
        };
        if let Some(token) = super::browsers::token(&id) {
            super::input::with_host(&id, token, |host| {
                host.send_mouse_move_event(Some(&at.event()), 0);
            });
        }
    });
}

fn left(id: &str) {
    let last = pointer().leave(id);
    if let Some(at) = last {
        send_move(id, at, true);
    }
}

/// Кнопку нажали на странице.
pub(super) fn pressed(id: &str, ev: &gpui::MouseDownEvent) {
    let (x, y) = super::element_registry::local(ev.position, id);
    let mods = super::input::modifiers(&ev.modifiers, Some(ev.button));
    let before = pointer().press(id, ev.button, At::new(x, y, mods));
    if let Some(at) = before {
        send_move(id, at, false);
    }
    super::input::click(id, x, y, ev.button, false, ev.click_count as i32, mods);
}

fn released(
    id: &str,
    position: gpui::Point<gpui::Pixels>,
    button: MouseButton,
    clicks: usize,
    modifiers: &gpui::Modifiers,
) {
    let Some(before) = pointer().release(id, button) else {
        return;
    };
    if let Some(at) = before {
        send_move(id, at, false);
    }
    let (x, y) = super::element_registry::local(position, id);
    let mods = super::input::modifiers(modifiers, None);
    super::input::click(id, x, y, button, true, clicks as i32, mods);
}

/// Слушать мышь всего окна для страницы `id`. Зовётся из отрисовки: слушатели
/// GPUI живут один кадр.
pub(super) fn track(id: String, hitbox: Hitbox, window: &mut gpui::Window) {
    if !window.is_window_hovered() {
        let outside = pointer().window_left();
        if let Some(view) = outside {
            left(&view);
        }
    }
    window.on_mouse_event({
        let (id, hitbox) = (id.clone(), hitbox.clone());
        move |ev: &MouseMoveEvent, phase, window, cx| {
            if phase != DispatchPhase::Capture || cx.has_active_drag() {
                return;
            }
            // Отпускание потерялось (система забрала захват мыши): кнопка уже
            // не нажата, а страница всё ещё ждёт.
            if ev.pressed_button.is_none() {
                let lost = pointer().held_buttons(&id);
                for button in lost {
                    released(&id, ev.position, button, 1, &ev.modifiers);
                }
            }
            if hitbox.is_hovered(window) || pointer().holds(&id) {
                let (x, y) = super::element_registry::local(ev.position, &id);
                let mods = super::input::modifiers(&ev.modifiers, ev.pressed_button);
                moved(&id, At::new(x, y, mods));
            } else {
                left(&id);
            }
        }
    });
    window.on_mouse_event(move |ev: &MouseUpEvent, phase, window, _cx| {
        if phase != DispatchPhase::Capture {
            return;
        }
        released(&id, ev.position, ev.button, ev.click_count, &ev.modifiers);
        if !hitbox.is_hovered(window) {
            left(&id);
        }
    });
}

/// The program takes over what the person began on the page: the page gets the
/// release outside of itself, so it is no click there.
pub(crate) fn let_go(id: &str) {
    let held = pointer().held_buttons(id);
    for button in held {
        let far = gpui::point(gpui::px(-9999.), gpui::px(-9999.));
        released(id, far, button, 1, &gpui::Modifiers::default());
    }
    left(id);
}

/// Страница закрыта: её положение и кнопки больше никому не принадлежат.
pub(super) fn forget(id: &str) {
    pointer().forget(id);
}

#[cfg(test)]
mod tests {
    use gpui::{Context, IntoElement, Modifiers, MouseButton, Render, Styled, Window};
    use gpui::{TestAppContext, canvas, point, px};

    const ID: &str = "pointer-capture-page";

    struct Page;
    impl Render for Page {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            canvas(
                |bounds, window, _| window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal),
                |_, hitbox, window, _| super::track(ID.into(), hitbox, window),
            )
            .w(px(100.))
            .h(px(100.))
        }
    }

    #[gpui::test]
    fn a_release_outside_the_page_reaches_it(cx: &mut TestAppContext) {
        let _cef = crate::web::input::test_dispatch::capture();
        let (_, cx) = cx.add_window_view(|_, _| Page);
        let (inside, outside) = (point(px(20.), px(20.)), point(px(300.), px(20.)));
        let none = Modifiers::default();

        cx.simulate_mouse_move(inside, None, none);
        assert!(super::pointer().leave(ID).is_some());

        super::pressed(
            ID,
            &gpui::MouseDownEvent {
                button: MouseButton::Left,
                position: inside,
                click_count: 1,
                ..Default::default()
            },
        );
        cx.simulate_mouse_move(outside, Some(MouseButton::Left), none);
        assert!(super::pointer().holds(ID));
        cx.simulate_mouse_up(outside, MouseButton::Left, none);
        assert!(!super::pointer().holds(ID));
        assert!(super::pointer().leave(ID).is_none(), "уход уже отправлен");

        // Отпускание потерялось: первое же движение без кнопки его возвращает.
        super::pressed(ID, &gpui::MouseDownEvent::default());
        cx.simulate_mouse_move(outside, None, none);
        assert!(!super::pointer().holds(ID));
    }
}
