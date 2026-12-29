//! Семплы: строка списка, поле ввода.

use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::design_samples::{DesignAction, DesignState};
use crate::ui::motion::glide::{Axis, Ground, Strip};
use smol::channel::Sender;

pub(crate) fn sample_list_item(
    st: &DesignState,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let strip = Strip::new("design-list", Axis::Down, m::RADIUS_ITEM);
    let mut items = div().flex().flex_col().gap(px(m::SPACE_1));
    for (i, label) in ["Sessions", "Settings", "Extensions", "Disabled"]
        .into_iter()
        .enumerate()
    {
        let tx = tx.clone();
        let selected = st.row == i;
        let ink = if i == 3 {
            p.text_disabled
        } else if selected {
            p.text_primary
        } else {
            p.text_secondary
        };
        let item = div()
            .id(label)
            .px(px(m::SPACE_3))
            .py(px(m::SPACE_2))
            .text_size(px(m::FS_LINE))
            .text_color(rgba(ink))
            .child(label);
        items = items.child(if i == 3 {
            item.cursor(gpui::CursorStyle::OperationNotAllowed)
        } else {
            let ground = Ground::of(selected, rgba(p.bg_surface), rgba(p.raise));
            strip
                .cell(item, label, ground)
                .cursor_pointer()
                .on_press(move |_, _| {
                    let _ =
                        tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(DesignAction::Row(i))));
                })
        });
    }
    strip
        .around(items)
        .w_full()
        .max_w(px(280.0))
        .into_any_element()
}

pub(crate) fn sample_input(
    input: Option<&gpui::Entity<gpui_component::input::InputState>>,
    focused: bool,
    p: &Palette,
) -> AnyElement {
    let box_ = div()
        .w_full()
        .max_w(px(360.0))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(10.0))
        .bg(rgba(p.raise))
        .border_1()
        .border_color(rgba(if focused { p.accent_primary } else { p.line }))
        .text_size(px(m::FS_MD))
        // `color: var(--text-primary)` — цвет НАБРАННОГО текста
        .text_color(rgba(p.text_primary));
    match input {
        Some(state) => box_
            .child({
                use gpui_component::Sizable as _;
                gpui_component::input::Input::new(state)
                    .appearance(false)
                    // Input берёт кегль из своего Size (×0.875)
                    .with_size(gpui_component::Size::Size(px(m::FS_MD / 0.875)))
            })
            .into_any_element(),
        // До первого кадра страницы состояния ещё нет — рисуем плейсхолдер
        // цветом UA (`::placeholder` = currentColor 54 %)
        None => box_
            .text_color({
                let mut c = rgba(p.text_primary);
                c.a = 0.54;
                c
            })
            .child("Sample input")
            .into_any_element(),
    }
}
