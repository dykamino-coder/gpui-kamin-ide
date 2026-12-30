//! The left end of a session tab: its mark, and the pin under the pointer.

use crate::host_link::ShellEvent;
use crate::ui::session_tabs::Tx;
use crate::ui::sessions::status_dot::{Activity, activity};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;

pub(crate) fn leading(
    s: &Session,
    p: &Palette,
    ink: gpui::Rgba,
    switching: bool,
    group: &SharedString,
    tx: &Tx,
) -> AnyElement {
    let pin_tip = if s.pinned {
        "Unpin session"
    } else {
        "Pin session"
    };
    // Hover still offers the pin action, whatever the chat is doing.
    let state = activity(s);
    let pin_shown = s.pinned && state == Activity::Idle;
    let pin_id = s.id.clone();
    let pinned = s.pinned;
    let pin_tx = tx.clone();
    div()
        .relative()
        .size_full()
        .flex()
        .items_center()
        .justify_center()
        .child({
            let dot = div()
                .when(pin_shown, |d| d.invisible())
                .group_hover(group.clone(), |st| st.invisible())
                .child(crate::ui::sessions::mark::mark(s, state, ink, p));
            // Под RDP «дыхание» точки гонит кадры по сети — статичная точка.
            // Мигание 1 → 0.25 раз в полсекунды по общему такту `anim_tick`:
            // два кадра окна в секунду вместо кадра на каждую развёртку.
            if switching && !crate::win_integration::reduce_motion() {
                crate::web::diag_why::tick("animation/chip-leading");
                let dim = crate::ui::anim_tick::step(500) % 2 == 1;
                dot.opacity(if dim { 0.25 } else { 1.0 }).into_any_element()
            } else {
                dot.into_any_element()
            }
        })
        .child(
            div()
                .id(SharedString::from(format!("lead-pin-{}", s.id)))
                .absolute()
                .inset_0()
                .flex()
                .items_center()
                .justify_center()
                .rounded(px(m::RADIUS_XS))
                .cursor_pointer()
                .when(!pin_shown, |d| {
                    d.invisible().group_hover(group.clone(), |st| st.visible())
                })
                .tooltip(crate::ui::tooltip::tooltip(pin_tip))
                .on_mouse_down(gpui::MouseButton::Left, move |_, _, cx| {
                    cx.stop_propagation();
                    let _ =
                        pin_tx.try_send(ShellEvent::LocalSessionPinned(pin_id.clone(), !pinned));
                    let id = pin_id.clone();
                    let _ = pin_tx.try_send(ShellEvent::HostRpc(
                        "kamin:sessions:setPinned",
                        vec![serde_json::json!(id), serde_json::json!(!pinned)],
                        None,
                    ));
                })
                .child(crate::ui::sessions::mark::pin(s, ink, p)),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use gpui::prelude::*;
    use gpui::{SharedString, div, px};

    struct Pinned(bool);

    impl Render for Pinned {
        fn render(
            &mut self,
            _: &mut gpui::Window,
            _: &mut gpui::Context<Self>,
        ) -> impl IntoElement {
            let chat = serde_json::from_value(serde_json::json!({
                "id":"p","projectId":"test","name":"Pinned","open":true,"pinned":true,
                "lastOpened":0,"createdAt":0,"metadata":{"bridgeWorking":self.0}
            }))
            .unwrap();
            let group = SharedString::from("pinned");
            let (tx, _) = smol::channel::bounded(1);
            let leading = super::leading(
                &chat,
                kamin_theme::current_palette(),
                gpui::rgb(0),
                false,
                &group,
                &tx,
            );
            div()
                .p(px(64.0))
                .child(div().group(group).size(px(16.)).child(leading))
        }
    }

    #[gpui::test]
    fn a_pinned_tab_shows_the_working_dot_until_done(cx: &mut gpui::TestAppContext) {
        cx.update(crate::startup::configure);
        let (view, cx) = cx.add_window_view(|_, _| Pinned(true));
        for busy in [true, false] {
            cx.update(|window, cx| {
                view.update(cx, |view, cx| {
                    view.0 = busy;
                    cx.notify();
                });
                window.draw(cx).clear(cx);
                let accent = crate::colors::rgba(kamin_theme::current_palette().accent_primary);
                let dot = window.painted_quads().iter().any(|q| {
                    q.background.as_solid() == Some(accent.into())
                        && q.bounds.size.width.0 == 8.0 * window.scale_factor()
                });
                assert_eq!(dot, busy);
            });
        }
    }
}
