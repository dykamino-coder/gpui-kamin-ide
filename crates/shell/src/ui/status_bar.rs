//! The status bar: extensions and commands on the left, the open file and the
//! version on the right.

use crate::events::CzEvent;
pub use crate::ui::status::contrib::ContribItem;
use crate::ui::status::item::{SIDE, Sign, item};

use crate::ui::status::contrib::contrib;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::probe::registry::probe_area;
use smol::channel::Sender;

/// Счётчики реестра для статус-бара.
#[derive(Clone, Copy, Default)]
pub struct StatusCounts {
    pub ext_active: usize,
    pub ext_failed: usize,
    pub ext_disabled: usize,
    pub cmd_count: usize,
}

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// Статус-бар: h из метрик, слева счётчики, справа [UTF-8][LF|CRLF]+бренд.
/// `eol` — Some при открытом редакторе (детект при открытии файла).
pub fn status_bar(
    counts: StatusCounts,
    update: Option<String>,
    // Идёт установка: (скачано, всего) → заливка + «Updating …»
    downloading: Option<(u64, Option<u64>)>,
    contrib_items: Vec<ContribItem>,
    // Открыт ли файл вообще: `UTF-8` рисуется по нему, а не по `eol`
    has_file: bool,
    // Line and column of the caret, from 1
    place: Option<(u32, u32)>,
    eol: Option<&'static str>,
    version: &str,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let has_update = update.is_some();
    let send = |event: ShellEvent| -> Option<Box<dyn Fn()>> {
        let tx = tx.clone();
        Some(Box::new(move || {
            let _ = tx.try_send(event.clone());
        }))
    };
    let muted = rgba(p.text_muted);
    let mut left = div().flex().h_full().child(item(
        Sign::Dot(rgba(p.accent_green)),
        format!("{} active", counts.ext_active),
        "Active extensions",
        p,
        send(ShellEvent::Cz(CzEvent::OpenCustomizePanel("extensions"))),
    ));
    if counts.ext_failed > 0 {
        left = left.child(item(
            Sign::Icon("triangle-alert", rgba(p.accent_yellow)),
            format!("{} failed", counts.ext_failed),
            "Failed activations",
            p,
            None,
        ));
    }
    if counts.ext_disabled > 0 {
        left = left.child(item(
            Sign::Icon("circle-slash", muted),
            format!("{} off", counts.ext_disabled),
            "Disabled extensions",
            p,
            None,
        ));
    }
    left = left.child(item(
        Sign::Icon("terminal", muted),
        format!("{} commands", counts.cmd_count),
        "Registered commands",
        p,
        send(ShellEvent::TogglePalette),
    ));
    // Contributed items (alignment=1 Left) — по убыванию priority
    let mut items: Vec<&ContribItem> = contrib_items.iter().filter(|i| i.visible).collect();
    items.sort_by(|a, b| b.priority.total_cmp(&a.priority));
    for it in items.iter().filter(|i| i.alignment == 1) {
        left = left.child(contrib(it, p));
    }

    // The version, the update and its progress take the same place.
    let checking = crate::update_check::is_checking();
    let version_text = if checking {
        "Checking for updates…".to_string()
    } else {
        format!("KaminADE {version}")
    };
    let tx_check = tx.clone();
    let brand = item(
        Sign::None,
        version_text,
        "Check for updates",
        p,
        Some(Box::new(move || {
            if !crate::update_check::is_checking() {
                let _ = tx_check.try_send(ShellEvent::Cz(CzEvent::CheckForUpdates));
            }
        })),
    );
    let brand = (div().relative().flex().h_full())
        .child(probe_area("status-version"))
        .child(brand);

    div()
        .id("status-bar")
        .relative()
        .flex_shrink_0()
        .h(px(m::status_height()))
        .ml(px(m::gap()))
        .flex()
        .items_center()
        .px(px(18.0 - SIDE))
        .text_size(px(crate::ui::status::item::FONT))
        .whitespace_nowrap()
        .text_color(rgba(p.text_muted))
        .child(crate::ui::card::bar(p, crate::ui::card::Bar::Status))
        .child(probe_area("status-bar"))
        .child(crate::ui::status::item::STATUS.ground())
        .child(left)
        .child(
            div()
                .flex()
                .h_full()
                .ml_auto()
                .children({
                    // Правая группа: priority ASC (левая — desc)
                    let mut right: Vec<&ContribItem> =
                        items.iter().filter(|i| i.alignment == 2).copied().collect();
                    right.sort_by(|a, b| a.priority.total_cmp(&b.priority));
                    right
                        .into_iter()
                        .map(|it| contrib(it, p))
                        .collect::<Vec<_>>()
                })
                // Порядок: contributed → encoding/EOL → update → brand
                .when_some(place, |row, (line, column)| {
                    let text = format!("Ln {line}, Col {column}");
                    row.child(item(Sign::None, text, "Line and column", p, None))
                })
                // The encoding is known for every file, the end of line is not.
                .when(has_file, |row| {
                    row.child(
                        (div().relative().flex().h_full())
                            .child(probe_area("status-encoding"))
                            .child(item(Sign::None, "UTF-8", "Encoding", p, None)),
                    )
                })
                .when_some(eol, |row, eol| {
                    row.child(item(Sign::None, eol, "End of line", p, None))
                })
                .when_some(update, |row, ver| {
                    row.child(crate::ui::status_update_pill::update_pill(
                        &ver,
                        downloading,
                        version,
                        tx,
                        p,
                    ))
                })
                .when(!has_update, |row| row.child(brand)),
        )
        .child(crate::ui::status::item::STATUS.layer())
        .into_any_element()
}
