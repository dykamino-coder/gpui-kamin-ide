//! Строка QuickPick: сепаратор, иконка, метка, описание, выделение.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::icon::codicon;
use crate::ui::qp_state::{QpItem, QuickPickState};
use gpui::prelude::*;
use gpui::{AnyElement, Pixels, SharedString, Size, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
use std::collections::HashSet;
use std::rc::Rc;

/// The list knows the height of a row without building it.
pub(super) fn height(separator: bool, first: bool, many: bool) -> Size<Pixels> {
    let height = match (separator, first) {
        (true, true) => HEADING_H,
        // The line above it and the space before the line.
        (true, false) => HEADING_H + 1.0 + m::SPACE_1,
        (false, _) if many => CHECK_ROW_H,
        (false, _) => ROW_H,
    };
    gpui::size(px(0.), px(height))
}
/// As high as the content is in the fonts of the application.
const HEADING_H: f32 = 22.5;
const ROW_H: f32 = 32.0;
const CHECK_ROW_H: f32 = 35.4;

/// What the rows of one list need, without copying the items.
pub(super) struct QpRows {
    items: Rc<[QpItem]>,
    rows: Rc<[usize]>,
    checked: Rc<HashSet<usize>>,
    active: Option<usize>,
    many: bool,
    req_id: u64,
    tx: Sender<ShellEvent>,
    p: &'static Palette,
}

impl QpRows {
    pub(super) fn new(
        st: &QuickPickState,
        query: &str,
        tx: &Sender<ShellEvent>,
        p: &'static Palette,
    ) -> Self {
        Self {
            items: st.items.clone(),
            rows: st.shown(query).rows.clone(),
            checked: st.checked.clone(),
            active: st.active_row(query),
            many: st.can_pick_many,
            req_id: st.req_id,
            tx: tx.clone(),
            p,
        }
    }

    /// A row of exactly the height the list was told; a margin stays inside it.
    pub(super) fn row(&self, pos: usize) -> gpui::Div {
        let separator = self.items[self.rows[pos]].separator;
        div()
            .h(height(separator, pos == 0, self.many).height)
            .child(self.content(pos))
    }

    fn content(&self, pos: usize) -> AnyElement {
        let i = self.rows[pos];
        let it = &self.items[i];
        if it.separator {
            heading(it, pos == 0, self.p).into_any_element()
        } else {
            let active = self.active == Some(pos);
            self.item(it, i, active).into_any_element()
        }
    }

    fn item(&self, it: &QpItem, i: usize, active: bool) -> impl IntoElement + use<> {
        let (multi, req_id, p) = (self.many, self.req_id, self.p);
        // `.item:hover { background: accent 18% }` (было text-primary 8%)
        let hover_bg = tint(rgba(p.accent_primary), 0.18);
        let tx_row = self.tx.clone();
        let on = self.checked.contains(&i);
        let mut row = div()
            .id(SharedString::from(format!("qp-{i}")))
            .when(active, |row| row.bg(tint(rgba(p.accent_primary), 0.12)))
            .h_full()
            .flex()
            // `.item`: baseline, 8/12, fs-md, text-primary
            .items_baseline()
            .gap(px(m::SPACE_2))
            .px(px(m::SPACE_3))
            .py(px(m::SPACE_2))
            .overflow_hidden()
            .whitespace_nowrap()
            .rounded(px(m::RADIUS_SM))
            .text_size(px(m::FS_MD))
            .text_color(rgba(p.text_primary))
            .cursor_pointer()
            .hover(move |s| s.bg(hover_bg).text_color(rgba(p.text_primary)))
            .on_press(move |_, _| {
                if multi {
                    let _ = tx_row.try_send(ShellEvent::QuickPickToggle(i));
                } else {
                    let _ = tx_row.try_send(ShellEvent::QuickPickResolve(req_id, Some(vec![i])));
                }
            });
        if multi {
            row = row.child(
                // `.check{font-size:13px}` стоит на самом `.codicon` → проигрывает
                // вендорной базе: эффективный кегль 16. Цвет `accent-primary`
                // у ОБОИХ состояний
                codicon(if on { "\u{eab2}" } else { "\u{ebb5}" }, 16.0)
                    // `.check { color: var(--accent-primary) }` — ОБА состояния
                    // (невыбранный красился text-muted)
                    .text_color(rgba(p.accent_primary))
                    // `.check { align-self: center }`: у `Div` в gpui нет
                    // `self_center()`, поэтому центрируем боксом строки —
                    // глиф иначе садится на базовую линию (`items_baseline`)
                    .flex()
                    .items_center()
                    .flex_shrink_0(),
            );
        }
        // `renderCodiconText` (`QuickPickModal.tsx:107-108,113`): `$(icon)`
        // в подписи, описании и детали — это ГЛИФ, а не текст
        row = row
            .child(
                div()
                    .flex_shrink_0()
                    .child(crate::ui::codicon_text::render(&it.label, m::FS_MD)),
            )
            .when(!it.description.is_empty(), |r| {
                // A description longer than the row is cut; the hint has all of it.
                let hint = crate::ui::codicon_text::words(&it.description);
                // `.description { color: text-muted; font-size: fs-sm }`
                r.tooltip(crate::ui::tooltip::tooltip(hint)).child(
                    div()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .text_size(px(m::FS_SM))
                        .text_color(rgba(p.text_muted))
                        .child(crate::ui::codicon_text::render(&it.description, m::FS_SM)),
                )
            })
            .when(!it.detail.is_empty(), |r| {
                // `.detail`: ml auto, моно fs-xs, эллипсис
                r.child(
                    div()
                        .ml_auto()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .font_family(crate::ui::design_panel::MONO)
                        .text_size(px(m::FS_XS))
                        .text_color(rgba(p.text_muted))
                        .child(crate::ui::codicon_text::render(&it.detail, m::FS_XS)),
                )
            });
        crate::ui::focus_ring::focusable(
            row,
            &format!("qp-{i}"),
            m::RADIUS_SM,
            rgba(p.accent_primary),
        )
    }
}

fn heading(it: &QpItem, is_first: bool, p: &Palette) -> gpui::Div {
    // `.separator`: 4/12, mt 4, fs-xs uppercase muted, border-top
    // bg-surface 60% (у первого — без линии и без mt)
    // `.separator:first-child` — первый ребёнок СПИСКА, то есть
    // первый ОТФИЛЬТРОВАННЫЙ (CSS:123), а не первый в исходном
    // массиве: отфильтровали хвост — у нас появлялась лишняя
    // линия и `margin-top`
    div()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_1))
        .when(!is_first, |d| {
            d.mt(px(m::SPACE_1))
                .border_t_1()
                .border_color(tint(rgba(p.bg_surface), 0.6))
        })
        .text_size(px(m::FS_XS))
        .letter_spacing(px(m::FS_XS * 0.04))
        .text_color(rgba(p.text_muted))
        .child(SharedString::from(it.label.to_uppercase()))
}
