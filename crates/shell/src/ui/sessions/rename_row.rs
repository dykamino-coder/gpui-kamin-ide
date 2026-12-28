//! Строка сессии в режиме переименования: инпут вместо имени.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, div, px};
use gpui_component::Sizable as _;
use gpui_component::input::{Input, InputState};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The chosen or plain row with a field in place of the name.
pub(crate) fn rename_row(
    input: &Entity<InputState>,
    row: gpui::Stateful<gpui::Div>,
    sign: AnyElement,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let tx_key = tx.clone();
    row.bg(rgba(p.bg_surface))
        .child(sign)
        .child(
            div()
                .relative()
                .child(crate::probe::registry::probe_area("session-rename-input"))
                .flex_1()
                .min_w(px(0.))
                .px(px(4.0))
                .py(px(1.0))
                // Высота коробки НЕ фиксируется: у оригинала 18.4
                // (padding 1/1 + рамка 1/1 + строка 14.4), у нас 20 —
                // вендорный `Input` рисует строку со своим вертикальным
                // сдвигом, и жёсткие 18.4 срезали нижние выносные
                .rounded(px(m::RADIUS_XS))
                .text_color(rgba(p.text_primary))
                .border_1()
                .border_color(rgba(p.accent_primary))
                .on_key_down(
                    move |ev: &gpui::KeyDownEvent, _, _| match ev.keystroke.key.as_str() {
                        "enter" => {
                            let _ = tx_key.try_send(ShellEvent::CommitRename);
                        }
                        "escape" => {
                            let _ = tx_key.try_send(ShellEvent::CancelRename);
                        }
                        _ => {}
                    },
                )
                .child(
                    Input::new(input)
                        .appearance(false)
                        // `font-size: var(--fs-sm)`; Input берёт кегль из
                        // своего Size (×0.875)
                        .with_size(gpui_component::Size::Size(px(m::SIDEBAR_FONT_SIZE / 0.875)))
                        // Свои паддинги (px 8) и высоту (h 24) Input
                        // ставит ДО `refine_style`, поэтому гасим их:
                        // отступ и рамку даёт обёртка `.renameInput`
                        // (padding 1/4), а поле высотой 24 срезало
                        // горизонтальные кромки строки 24
                        .px_0()
                        .py_0()
                        .h(px(16.0)),
                ),
        )
        .into_any_element()
}
