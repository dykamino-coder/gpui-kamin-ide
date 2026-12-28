//! Строка QuickPick: сепаратор, иконка, метка, описание, выделение.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::codicon_text;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Ground;
use crate::ui::popover::menu::{Menu, PAD, ROW_H, ROW_RADIUS};
use crate::ui::qp_state::{QpItem, QuickPickState};
use gpui::prelude::*;
use gpui::{AnyElement, Pixels, SharedString, Size, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
use std::collections::HashSet;
use std::rc::Rc;

/// The list knows the height of a row without building it.
pub(super) fn height(separator: bool, first: bool) -> Size<Pixels> {
    let height = match (separator, first) {
        (true, true) => HEADING_H,
        // The line above it and the space around the line.
        (true, false) => HEADING_H + 1.0 + 2.0 * PAD,
        (false, _) => ROW_H,
    };
    gpui::size(px(0.), px(height))
}
const HEADING_H: f32 = 26.0;

/// What the rows of one list need, without copying the items.
pub(super) struct QpRows {
    menu: Menu,
    items: Rc<[QpItem]>,
    rows: Rc<[usize]>,
    checked: Rc<HashSet<usize>>,
    active: Option<usize>,
    many: bool,
    req_id: u64,
    tx: Sender<ShellEvent>,
}

impl QpRows {
    pub(super) fn new(
        menu: Menu,
        st: &QuickPickState,
        query: &str,
        tx: &Sender<ShellEvent>,
    ) -> Self {
        Self {
            menu,
            items: st.items.clone(),
            rows: st.shown(query).rows.clone(),
            checked: st.checked.clone(),
            active: st.active_row(query),
            many: st.can_pick_many,
            req_id: st.req_id,
            tx: tx.clone(),
        }
    }

    /// A row of exactly the height the list was told; a line stays inside it.
    pub(super) fn row(&self, pos: usize) -> gpui::Div {
        let i = self.rows[pos];
        let it = &self.items[i];
        let row = div().h(height(it.separator, pos == 0).height);
        if !it.separator {
            return row.child(self.item(it, i, self.active == Some(pos)));
        }
        let heading = self
            .menu
            .heading(SharedString::from(it.label.to_uppercase()));
        row.when(pos > 0, |row| row.child(self.menu.rule()))
            .child(heading)
    }

    fn item(&self, it: &QpItem, i: usize, active: bool) -> AnyElement {
        let (multi, req_id, p) = (self.many, self.req_id, self.menu.p);
        let g = &p.glass;
        let tx = self.tx.clone();
        let id: SharedString = format!("qp-{i}").into();
        let ground = Ground::of(active, rgba(g.fill_2), rgba(g.fill));
        let ink = rgba(g.ink);
        let row = (self.menu.strip)
            .cell(div().id(id.clone()), id.clone(), ground)
            .h_full()
            .flex()
            .items_center()
            .gap(px(11.0))
            .px(px(10.0))
            .overflow_hidden()
            .whitespace_nowrap()
            .rounded(px(ROW_RADIUS))
            .text_size(px(m::FS_LINE))
            .text_color(if active { ink } else { rgba(g.ink_2) })
            .cursor_pointer()
            .hover(move |s| s.text_color(ink))
            .on_press(move |_, _| {
                let event = if multi {
                    ShellEvent::QuickPickToggle(i)
                } else {
                    ShellEvent::QuickPickResolve(req_id, Some(vec![i]))
                };
                let _ = tx.try_send(event);
            })
            .when(multi, |row| {
                row.child(tick_box(self.checked.contains(&i), p))
            })
            // `$(icon)` in a label, a description and a detail is a glyph.
            .child(
                div()
                    .flex_shrink_0()
                    .child(codicon_text::render(&it.label, m::FS_LINE)),
            )
            .when(!it.description.is_empty(), |row| {
                // A description longer than the row is cut; the hint has all of it.
                let hint = codicon_text::words(&it.description);
                row.tooltip(crate::ui::tooltip::tooltip(hint)).child(
                    div()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .text_size(px(m::FS_XS))
                        .text_color(rgba(g.ink_3))
                        .child(codicon_text::render(&it.description, m::FS_XS)),
                )
            })
            .when(!it.detail.is_empty(), |row| {
                row.child(
                    div()
                        .ml_auto()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .font_family(crate::ui::design_panel::MONO)
                        .text_size(px(11.0))
                        .text_color(rgba(g.ink_3))
                        .child(codicon_text::render(&it.detail, m::FS_XS)),
                )
            });
        let accent = rgba(p.accent_primary);
        crate::ui::focus_ring::focusable(row, &id, ROW_RADIUS, accent).into_any_element()
    }
}

/// Whether an answer of several is among the chosen.
fn tick_box(on: bool, p: &Palette) -> impl IntoElement {
    let tick = ui_icon("check", 12.0).text_color(rgba(p.pill_ink));
    div()
        .flex_shrink_0()
        .size(px(16.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(5.0))
        .map(|tick_box| {
            if on {
                tick_box.bg(rgba(p.pill)).child(tick)
            } else {
                tick_box.border_1().border_color(rgba(p.glass.ink_3))
            }
        })
}
