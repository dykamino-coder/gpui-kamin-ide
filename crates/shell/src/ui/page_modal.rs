//! Карточка страницы расширения. Область отказа лежит под ней и не сдвигает её.
use super::popover::{
    button::{Kind, button},
    place::{Place, Width},
    sheet::{RADIUS, Sheet},
};
use crate::events::ShellEvent;
use gpui::{Corners, MouseButton, div, prelude::*, px};
use smol::channel::Sender;

pub(crate) fn dialog(
    id: String,
    owner: String,
    [w, h]: [f32; 2],
    force: bool,
    p: &'static kamin_theme::Palette,
    tx: Sender<ShellEvent>,
) -> impl IntoElement {
    let page = div()
        .relative()
        .w(px(w))
        .h(px(h))
        .child(
            gpui::canvas(
                |bounds, _, _| crate::web::modal::reveal(&bounds),
                |_, _, _, _| {},
            )
            .absolute()
            .inset_0(),
        )
        .child(crate::web::web_view(&id, Corners::all(px(RADIUS))))
        .child(crate::probe::registry::probe_area(id.clone()));
    let sheet = Sheet::new(format!("page-modal-{id}"), Place::Centre, Width::Of(w), p)
        .veil(crate::ui::scrim::veil())
        .child(page);
    let dismiss = tx.clone();
    let close_owner = owner.clone();
    div()
        .absolute()
        .inset_0()
        .child(
            div()
                .absolute()
                .inset_0()
                .on_mouse_down(MouseButton::Left, move |_, _, cx| {
                    cx.stop_propagation();
                    let _ = dismiss.try_send(ShellEvent::PageDismiss(close_owner.clone(), false));
                }),
        )
        .child(sheet)
        .when(force, |el| {
            el.child(
                div()
                    .absolute()
                    .bottom(px(8.))
                    .w_full()
                    .flex()
                    .justify_center()
                    .child(button(
                        "force-page-close",
                        "Close anyway",
                        Kind::Quiet,
                        false,
                        p,
                        move |_, _| {
                            let _ = tx.try_send(ShellEvent::PageDismiss(owner.clone(), true));
                        },
                    )),
            )
        })
}
