//! Навигация Customize: список панелей и иконки.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::codicon_map::codicon_by_name;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::{codicon, ui_icon};
use crate::ui::motion::glide::{Axis, Ground, Strip};
use crate::ui::motion::turn::folding;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The pages share a highlight and the ground of the shown one.
const NAV: Strip = Strip::new("cz-nav", Axis::Down, m::RADIUS_ITEM);
/// Пункты навигации (CustomizeMode.tsx PANELS).
pub const PANELS: [(&str, &str, &str); 5] = [
    ("settings", "settings-gear", "Settings"),
    ("design", "symbol-color", "Design"),
    ("extensions", "extensions", "Extensions"),
    ("logs", "output", "Logs"),
    ("system", "pulse", "System"),
];
/// `NavIcon` оригинала: путь/URL → картинка 16×16, иначе codicon 14.
pub fn nav_icon(icon: &str) -> AnyElement {
    let is_img = icon.starts_with("data:")
        || icon.starts_with("http:")
        || icon.starts_with("https:")
        || icon.starts_with("file:")
        || icon.starts_with('/');
    if is_img {
        return gpui::img(icon.to_string())
            .w(px(16.0))
            .h(px(16.0))
            .flex_shrink_0()
            .into_any_element();
    }
    // Неизвестное имя: оригинал ставит класс `codicon-<name>`, глифа нет —
    // рисуем пустой бокс той же ширины, а не подменяем шестерёнкой
    match codicon_by_name(icon) {
        Some(g) => codicon(g, 14.0).flex_shrink_0().into_any_element(),
        None => div().w(px(14.0)).flex_shrink_0().into_any_element(),
    }
}
/// Сайдбар-навигация Customize.
pub fn customize_nav(
    active: &str,
    contrib: &[crate::host_link::CzContainer],
    active_contrib: Option<&str>,
    collapsed: &std::collections::HashSet<String>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    // Оригинал CustomizeMode.module.css: `.root` = padding space-3 0 + gap
    // space-2; `.header` = padding 8px 12px; `.list` = padding 0 space-2, gap 2
    let col = div()
        .relative()
        .child(crate::probe::registry::probe_area("customize-nav"))
        .flex()
        .flex_col()
        .size_full()
        .gap(px(m::SPACE_2))
        .py(px(m::SPACE_3))
        .child(
            div()
                .flex()
                .items_center()
                .px(px(20.0))
                .h(px(26.0))
                .text_size(px(11.0))
                .letter_spacing(px(11.0 * 0.075))
                .font(crate::ui::typo::ss01(gpui::FontWeight::MEDIUM))
                .text_color(rgba(p.text_muted))
                .child("Customize"),
        );
    let mut list = div().flex().flex_col().gap(px(2.0)).px(px(m::SPACE_2));
    let send = |events: Vec<CzEvent>| {
        let tx = tx.clone();
        move || {
            for event in &events {
                let _ = tx.try_send(ShellEvent::Cz(event.clone()));
            }
        }
    };
    for (id, icon, label) in PANELS {
        // The icon has no colour of its own: it follows the row.
        let glyph = codicon(codicon_by_name(icon).unwrap_or("\u{eb51}"), 14.0);
        let open = send(vec![CzEvent::SetCustomizePanel(id)]);
        let row = nav_row(format!("cz-{id}"), active == id, p, open);
        list = list.child(row.child(glyph).child(label));
    }
    // A container that an extension adds to Customize: a row that folds, and
    // its pages under it.
    for c in contrib {
        let shown = |view: &str| active == "contrib" && active_contrib == Some(view);
        let folded = collapsed.contains(&c.id);
        let child_shown = c.views.iter().any(|v| shown(&v.id));
        // The row also opens the first page when none of its pages is open.
        let first = c.views.first().filter(|_| !child_shown);
        let mut events = vec![CzEvent::ToggleCustomizeContribGroup(c.id.clone())];
        events.extend(first.map(|v| CzEvent::SetCustomizeContribPage(v.id.clone())));
        let id = format!("cz-contrib-{}", c.id);
        let arrow = if folded {
            "chevron-right"
        } else {
            "chevron-down"
        };
        let arrow = ui_icon(arrow, 14.0).text_color(rgba(p.text_muted));
        let chevron = folding("arrow", !folded, arrow);
        // The ground is of the page; its group only answers when it hides it.
        let row = nav_row(id, folded && child_shown, p, send(events));
        list = list.child(
            row.child(chevron)
                .child(nav_icon(&c.icon))
                .child(SharedString::from(c.title.clone())),
        );
        for v in c.views.iter().filter(|_| !folded) {
            let open = send(vec![CzEvent::SetCustomizeContribPage(v.id.clone())]);
            let row = nav_row(format!("czc-{}", v.id), shown(&v.id), p, open);
            list = list.child(
                row.pl(px(m::SPACE_3 + 18.0))
                    .child(nav_icon(&v.icon))
                    .child(SharedString::from(v.name.clone())),
            );
        }
    }
    col.child(NAV.around(list)).into_any_element()
}

/// A row of the navigation.
fn nav_row(
    id: String,
    shown: bool,
    p: &Palette,
    open: impl Fn() + 'static,
) -> impl ParentElement + Styled + IntoElement {
    let bright = rgba(p.text_primary);
    let ground = Ground::of(shown, rgba(p.bg_surface), rgba(p.raise));
    let row = div().id(SharedString::from(id.clone()));
    NAV.cell(row, id.clone(), ground)
        .focus_ring(&id, m::RADIUS_ITEM, rgba(p.accent_primary))
        .flex()
        .items_center()
        .gap(px(10.0))
        .px(px(m::SPACE_3))
        .h(px(36.0))
        .rounded(px(m::RADIUS_ITEM))
        .text_size(px(m::FS_MD))
        .cursor_pointer()
        .text_color(if shown {
            bright
        } else {
            rgba(p.text_secondary)
        })
        .hover(move |s| s.text_color(bright))
        .on_press(move |_, _| open())
}
