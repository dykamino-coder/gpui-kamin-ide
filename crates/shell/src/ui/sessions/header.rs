//! Шапка группы проекта.

use crate::colors::rgba;
use crate::host_link::{HoverPillSource, ShellEvent};
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Ground;
use crate::ui::motion::turn::folding;
use crate::ui::sessions::pill::anchor_probe;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// A project: fold arrow, icon of the folder, name, number of its chats.
pub(crate) fn project_header(
    name: &str,
    count: usize,
    collapsed: bool,
    pid: String,
    // Путь папки проекта: он идёт в тултип (`data-tooltip={folderPath}`),
    // а `pid` — это UUID из хоста
    folder_path: Option<&str>,
    hovered: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let (hover_bg, hf) = (rgba(p.raise), rgba(p.text_primary));
    let tx = tx.clone();
    let hover_key = format!("grp:{pid}");
    let debug_pid = pid.clone();
    // `data-tooltip={folderPath ?? "Sessions without a folder"}`
    // (`ProjectGroup.tsx:49`) — усечённое эллипсисом имя иначе не прочитать
    let title_tip: SharedString = match folder_path {
        Some(fp) if !fp.is_empty() => fp.to_string().into(),
        _ => "Sessions without a folder".into(),
    };
    // Hover-пилюля группы: add-session + delete-project (вылетает вправо);
    // рендерится только при hovered (см. pill_wrap).
    // Якорь hover-пилюли: абсолютный ребёнок БЕЗ `deferred` — обёртка
    // участвовала в раскладке строки и уводила бейдж-счётчик от правого
    // края при сужении сайдбара (баг, пойман юзером)
    let actions_pill = hovered.then(|| anchor_probe(hover_key.clone()));
    let row = div()
        .id(SharedString::from(format!("grp-{pid}")))
        .debug_selector(|| format!("project-row:{pid}"));
    super::row::CHATS
        .cell_with(row, hover_key.clone(), Ground::Hover(hover_bg), {
            let tx = tx.clone();
            move |hovered| {
                let _ = tx.try_send(ShellEvent::HoverPill {
                    id: hover_key.clone(),
                    source: HoverPillSource::Anchor,
                    hovered,
                });
            }
        })
        .flex()
        .items_center()
        .gap(px(8.0))
        .w_full()
        .min_w(px(0.))
        .h(px(m::SIDEBAR_HEADER_HEIGHT))
        .tooltip(crate::ui::tooltip::tooltip(title_tip))
        .pl(px(8.0))
        .pr(px(m::SIDEBAR_ROW_PAD_X))
        .rounded(px(m::SIDEBAR_ROW_RADIUS))
        .text_size(px(m::SIDEBAR_FONT_SIZE))
        .font_weight(gpui::FontWeight::MEDIUM)
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .overflow_hidden()
        .hover(move |s| s.text_color(hf))
        .on_mouse_down(gpui::MouseButton::Right, {
            let tx = tx.clone();
            let pid = pid.clone();
            let name = name.to_string();
            move |_e: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::OpenModal(super::questions::delete_project(
                    pid.clone(),
                    &name,
                    count,
                )));
            }
        })
        .on_mouse_down(gpui::MouseButton::Left, move |_, _, _| {
            let _ = tx.try_send(ShellEvent::ToggleProjectCollapse(pid.clone()));
        })
        .child(
            div()
                .flex_shrink_0()
                .w(px(16.0))
                .flex()
                .justify_center()
                .text_color(rgba(p.text_muted))
                .child(folding(
                    "arrow",
                    !collapsed,
                    ui_icon(
                        if collapsed {
                            "chevron-right"
                        } else {
                            "chevron-down"
                        },
                        14.0,
                    )
                    .text_color(rgba(p.text_muted)),
                )),
        )
        .child(if folder_path.is_some_and(|f| !f.is_empty()) {
            // Catppuccin folder-иконка ПО ИМЕНИ папки (TreeIcon оригинала:
            // Downloads со стрелкой, test с карандашом и т.д.)
            crate::icon_theme::folder_img(name, !collapsed, false, p)
                .flex_shrink_0()
                .w(px(16.0))
                .h(px(16.0))
                .into_any_element()
        } else {
            // «No folder» — пустой кружок, как у пункта «No folder session»
            // в меню «+» (решение владельца, 2026-10-13)
            ui_icon("circle", 16.0)
                .text_color(rgba(p.text_muted))
                .into_any_element()
        })
        .child(
            div()
                .debug_selector(|| format!("project-label:{debug_pid}"))
                .flex_1()
                .min_w(px(0.))
                .overflow_hidden()
                .child(div().w_full().truncate().child(name.to_string())),
        )
        .child(
            div()
                .debug_selector(|| format!("project-count:{debug_pid}"))
                .flex_shrink_0()
                .text_size(px(12.5))
                .text_color(rgba(p.text_muted))
                .child(format!("{count}")),
        )
        .when_some(actions_pill, |row, pill| row.child(pill))
        .into_any_element()
}
