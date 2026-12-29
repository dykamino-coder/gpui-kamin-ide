//! QuickPickModal (B8 1:1, ядро): vscode.window.showQuickPick от exthost.
//! Top-center бокс (стиль палитры): title? + фильтр-инпут + список; single —
//! клик резолвит [index]; canPickMany — чекбоксы + OK. Esc/скрим → null.
//! Ответ хосту — отложенный respond(req_id) (kamin_ws HostReply::Later).

pub use crate::ui::qp_state::QuickPickState;

use gpui::prelude::*;
use gpui::{AnyElement, Entity, Pixels, div, px};
use gpui_component::Sizable as _;
use gpui_component::input::{Input, InputState};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::picker_frame::{self, Style};

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// Рендер модалки (в overlay). `view` — та, что рисует слой; filter —
/// значение фильтр-инпута.
pub fn quick_pick<V: Render>(
    view: Entity<V>,
    st: &QuickPickState,
    input: Option<&Entity<InputState>>,
    // Каретка в поле? `.input:focus { border-color: accent-primary }`,
    // иначе рамка `bg-surface 70 %` (CSS:42,48) — у нас была всегда accent
    input_focused: bool,
    filter: &str,
    reveal: &crate::ui::row_reveal::RowReveal,
    vw: f32,
    vh: f32,
    scale: f32,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let req_id = st.req_id;
    let rows = crate::ui::qp_row::QpRows::new(st, filter, tx, p);
    let shown = st.shown(filter);
    if reveal.take() {
        st.show_active(filter);
    }
    let gaps = shown.heights.len().saturating_sub(1) as f32;
    let content = shown.heights.iter().map(|row| row.height).sum::<Pixels>() + px(gaps);
    // Whole pixels of the screen: less than one missing would show a scrollbar.
    let content = (content * scale).ceil() / scale;
    let mut list = div()
        .relative()
        .flex()
        .flex_col()
        // Высота списка — по содержимому; при упоре панели в потолок он
        // сжимается (`flex-shrink`, `min-height: 0`) и прокручивается, а ряд
        // Cancel/OK остаётся под ним. Своего `max-height` у `.list` нет
        // (CSS:50-59), потолок один — у панели
        .min_h(px(0.))
        .child(
            gpui_component::v_virtual_list(
                view,
                "qp-list",
                shown.heights.clone(),
                move |_, range, _, _| range.map(|row| rows.row(row)).collect(),
            )
            .h(content)
            .min_h(px(0.))
            .gap(px(1.0))
            .track_scroll(&st.scroll),
        )
        .vertical_scrollbar(&st.scroll);

    // `filtered.length === 0` (`QuickPickModal.tsx:91`): сепараторы входят в
    // `filtered`, значит пик с сепараторами и нулём совпадений подписи НЕ
    // показывает — мы считали только не-сепараторы
    if shown.rows.is_empty() {
        // `.empty`: 12/16, italic, text-muted
        list = list.child(
            div()
                .px(px(m::SPACE_4))
                .py(px(m::SPACE_3))
                .italic()
                .text_color(rgba(p.text_muted))
                .child("No matching items"),
        );
    }

    let mut boxx = picker_frame::panel(Style::Modal, p)
        .id("quick-pick")
        .occlude()
        .map(|panel| {
            picker_frame::placement([vw, vh], 640.0, 0.6 * vh, 84.0).apply(panel, [0.0; 2])
        });
    if let Some(t) = &st.title {
        boxx = boxx.child(
            div()
                // `.title`: 8/16 + border-bottom bg-surface 60%
                .px(px(m::SPACE_4))
                .py(px(m::SPACE_2))
                .border_b_1()
                .border_color(tint(rgba(p.bg_surface), 0.6))
                .text_size(px(m::FS_SM))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(rgba(p.text_primary))
                .child(t.clone()),
        );
    }
    if let Some(inp) = input {
        boxx = boxx.child(
            // `.input`: margin 8/12/0, padding 8/12, bg-base, рамка
            // bg-surface 70%, radius-sm, fs-md
            div()
                .flex()
                .items_center()
                .gap(px(m::SPACE_2))
                .mx(px(m::SPACE_3))
                .mt(px(m::SPACE_2))
                .px(px(m::SPACE_3))
                .py(px(m::SPACE_2))
                .rounded(px(m::RADIUS_SM))
                .bg(rgba(p.bg_base))
                .border_1()
                // `.input:focus { border-color: accent-primary }` — инпут пика
                // всегда сфокусирован
                .border_color(if input_focused {
                    rgba(p.accent_primary)
                } else {
                    tint(rgba(p.bg_surface), 0.7)
                })
                .text_size(px(m::FS_MD))
                .child(
                    div().flex_1().child(
                        Input::new(inp)
                            .appearance(false)
                            // `--fs-md` 13 и НУЛЕВОЙ собственный бокс: свои
                            // `px 8 / py 2 / h 24` Input ставит до
                            // `refine_style`, отступы даёт ряд
                            .with_size(gpui_component::Size::Size(px(m::FS_MD / 0.875)))
                            .px_0()
                            .py_0()
                            .h_full(),
                    ),
                ),
        );
    }
    if let Some(prompt) = &st.prompt {
        // `.prompt`: 4/16/0, fs-sm, text-secondary
        boxx = boxx.child(
            div()
                .px(px(m::SPACE_4))
                .pt(px(m::SPACE_1))
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_secondary))
                .child(prompt.clone()),
        );
    }
    // Обёртка сжимается вместе со списком, когда панель упирается в потолок;
    // растягивать её незачем — панель больше не выше содержимого
    boxx = boxx.child(
        div()
            .min_h(px(0.))
            .flex()
            .flex_col()
            .p(px(m::SPACE_1))
            .child(list),
    );
    if st.can_pick_many {
        boxx = boxx.child(crate::ui::qp_actions::actions(st, req_id, tx, p));
    }
    // `.overlay`: inset 0, `--overlay-modal`, центрирование по горизонтали,
    // отступ сверху `--layout-palette-top-offset` = 84. Клик по скриму
    // закрывает пикер, если расширение не запросило `ignoreFocusOut`.
    let tx_scrim = tx.clone();
    let ignore_focus_out = st.ignore_focus_out;
    picker_frame::keys(
        picker_frame::backdrop(Style::Modal),
        tx,
        ShellEvent::QuickPickResolve(req_id, None),
        Vec::new(),
    )
    .on_mouse_down(gpui::MouseButton::Left, move |_, _, _| {
        if !ignore_focus_out {
            let _ = tx_scrim.try_send(ShellEvent::QuickPickResolve(req_id, None));
        }
    })
    .child(boxx)
    .into_any_element()
}

#[cfg(test)]
#[path = "quick_pick_tests.rs"]
mod tests;
