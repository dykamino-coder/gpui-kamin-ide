//! Навигация Customize: список панелей и иконки.

use crate::colors::{rgba, tint};
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::codicon_map::codicon_by_name;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::codicon;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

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
                .px(px(12.0))
                .py(px(m::SPACE_2))
                .text_size(px(m::FS_XS))
                .letter_spacing(px(m::FS_XS * 0.08))
                .font(crate::ui::typo::ss01(gpui::FontWeight::MEDIUM))
                .text_color(rgba(p.text_muted))
                .child("CUSTOMIZE"),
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
        let chevron = codicon(if folded { "\u{eab6}" } else { "\u{eab4}" }, 14.0)
            .flex_shrink_0()
            .text_color(rgba(p.text_muted));
        let row = nav_row(format!("cz-contrib-{}", c.id), child_shown, p, send(events));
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
    col.child(list).into_any_element()
}

/// A row of the navigation. The shown one keeps its tint under the pointer.
fn nav_row(
    id: String,
    shown: bool,
    p: &Palette,
    open: impl Fn() + 'static,
) -> impl ParentElement + Styled + IntoElement {
    let (hover_bg, bright) = (tint(rgba(p.bg_surface), 0.5), rgba(p.text_primary));
    div()
        .id(SharedString::from(id.clone()))
        .focus_ring(&id, 4.0, rgba(p.accent_primary))
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_MD))
        .cursor_pointer()
        .map(|row| match shown {
            true => row
                .bg(tint(rgba(p.accent_primary), 0.16))
                .text_color(bright),
            false => row
                .text_color(rgba(p.text_secondary))
                .hover(move |s| s.bg(hover_bg).text_color(bright)),
        })
        .on_press(move |_, _| open())
}
