//! The window of a search: a field with the results under it. Quick Open, Go to
//! Symbol and Find in Files differ in what they find and in how large they are.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::probe::registry::{bounds_of, probe_area};
use crate::ui::picker_frame::{self, Style};
use crate::ui::row_reveal::RowReveal;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, MouseButton, MouseUpEvent, Rgba, div, px};
use gpui_component::Sizable as _;
use gpui_component::input::{Input, InputState};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;

/// `.list { max-height: min(50vh, 480px) }`
pub(crate) fn list_height(viewport_h: f32) -> f32 {
    (0.5 * viewport_h).min(480.0)
}

pub(crate) struct SearchPanel<'a> {
    /// The name of the panel among the measured areas of the window.
    pub name: &'static str,
    pub width: f32,
    pub height: f32,
    /// The part of the window above the panel.
    pub top: f32,
    pub close: ShellEvent,
    /// What Enter does.
    pub accept: Vec<ShellEvent>,
    pub input: &'a Entity<InputState>,
    pub viewport: [f32; 2],
    pub tx: &'a smol::channel::Sender<ShellEvent>,
    pub p: &'a Palette,
}

impl SearchPanel<'_> {
    /// The window with `parts` under its field.
    pub(crate) fn around(self, parts: impl IntoIterator<Item = AnyElement>) -> AnyElement {
        let (name, top) = (self.name, self.top * self.viewport[1]);
        let (tx, close) = (self.tx.clone(), self.close.clone());
        // Клик мимо коробки: ловим на СВОЁМ абсолютном слое, а не на скриме
        // (mouse-down скрима до него не доходил, баг найден юзером).
        // Закрываем на ОТПУСКАНИИ и только если обе точки вне коробки
        // — то же правило `target === currentTarget`, что у модалки.
        // Коробка гасит своё mouse-down, поэтому «нажал внутри,
        // отпустил снаружи» сюда не доходит вовсе
        let beside = div().absolute().inset_0().on_mouse_up(
            MouseButton::Left,
            move |ev: &MouseUpEvent, _, _| {
                let (ux, uy) = (f32::from(ev.position.x), f32::from(ev.position.y));
                let inside = bounds_of(name)
                    .is_some_and(|[x, y, w, h]| ux >= x && ux <= x + w && uy >= y && uy <= y + h);
                if !inside {
                    let _ = tx.try_send(close.clone());
                }
            },
        );
        let panel = picker_frame::panel(Style::Soft, self.p)
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .id(name)
            .map(|panel| {
                picker_frame::placement(self.viewport, self.width, self.height, top)
                    .apply(panel, [0.0; 2])
            })
            .child(probe_area(name))
            .child(field(self.input, self.p))
            .children(parts);
        picker_frame::keys(
            picker_frame::backdrop(Style::Soft),
            self.tx,
            self.close,
            self.accept,
        )
        .flex()
        .justify_center()
        .items_start()
        .pt(px(top))
        .child(beside)
        .child(panel)
        .into_any_element()
    }
}

fn field(input: &Entity<InputState>, p: &Palette) -> impl IntoElement {
    div()
        .w_full()
        .px(px(14.0))
        // Оригинал: ряд 40 лог. px. `Input` несёт собственную
        // высоту, поэтому фиксируем ряд, а не паддинг
        // (замер цикла 5: было 55-56 против 39-40).
        .h(px(40.0))
        .flex_shrink_0()
        .flex()
        .items_center()
        .border_b_1()
        .border_color(tint(rgba(p.bg_surface), 0.5))
        .child(
            Input::new(input)
                .appearance(false)
                // `--fs-md` 13 и НУЛЕВОЙ собственный бокс: свои
                // `px 8 / py 2 / h 24` Input ставит до
                // `refine_style`, отступы даёт ряд
                .with_size(gpui_component::Size::Size(px(m::FS_MD / 0.875)))
                .px_0()
                .py_0()
                .h_full(),
        )
}

/// The rows, or `none` when a query found nothing. An empty query says nothing (`QuickOpen.tsx:105`).
pub(crate) fn list(
    rows: Vec<AnyElement>,
    none: Option<&'static str>,
    viewport_h: f32,
    reveal: &RowReveal,
    p: &Palette,
) -> AnyElement {
    let none = none.filter(|_| rows.is_empty());
    div()
        .flex()
        .flex_col()
        .py(px(m::SPACE_1))
        .max_h(px(list_height(viewport_h)))
        .overflow_y_scrollbar_with(&reveal.scroll)
        .children(none.map(|text| {
            div()
                .px(px(14.0))
                .py(px(12.0))
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_muted))
                .flex()
                .justify_center()
                .child(text)
        }))
        .children(rows)
        .into_any_element()
}

/// A row: its fill, its name and its path. In the light theme the active row is filled with the
/// accent and its text follows (`QuickOpen.module.css:66-68,80-82`).
pub(crate) fn row_colors(active: bool, light: bool, p: &Palette) -> [Rgba; 3] {
    if active && light {
        let text = rgba(p.accent_action_fg);
        return [rgba(p.accent_primary), text, tint(text, 0.8)];
    }
    let fill = if active {
        tint(rgba(p.accent_primary), 0.14)
    } else {
        gpui::transparent_black().into()
    };
    [fill, rgba(p.text_primary), rgba(p.text_muted)]
}
