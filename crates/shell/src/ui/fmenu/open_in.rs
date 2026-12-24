//! Каскад «Open In ▸»: отдельный бокс справа от меню (влево при нехватке).

use crate::colors::{rgba, tint};
use crate::events::EdEvent;
use crate::events::ShellEvent;
use crate::ui::fmenu::items::{FA_FOLDER_OPEN, FA_TERMINAL, FA_WINDOW, SUB_W, item};
use crate::ui::fmenu::model::FileMenu;
use crate::ui::popover::placement::{Side, fit};
use gpui::prelude::*;
use gpui::{div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

#[allow(clippy::too_many_arguments)]
pub(crate) fn open_in(
    layer: gpui::Div,
    menu: &FileMenu,
    is_dir: bool,
    x: f32,
    y: f32,
    menu_w: f32,
    viewport_w: f32,
    viewport_h: f32,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> gpui::Div {
    let mut layer = layer;
    if menu.open_in {
        // Якорь каскада — правый край ИЗМЕРЕННОГО меню, а не минимальной
        // ширины 180
        // Якорь — ИЗМЕРЕННЫЙ rect строки «Open In» (`FileContextMenu.tsx:76`
        // берёт `e.currentTarget.getBoundingClientRect()`), а не вывод из
        // коробки меню: вывод промахивался на единицы px.
        // Строка живёт кадром раньше каскада, так что замер всегда есть;
        // оценка — только на самый первый кадр меню.
        let [row_x, row_y, row_w, row_h] =
            crate::probe::registry::bounds_of("file-menu-openin-row").unwrap_or([
                x + 5.0,
                y + 5.0,
                menu_w - 8.0,
                31.6,
            ]);
        let sub_h = 120.0;
        let frame = fit(
            [row_x, row_y, row_w, row_h],
            [SUB_W, sub_h],
            [viewport_w, viewport_h],
            Side::Right,
            2.0,
        );
        let term_dir = if is_dir {
            menu.path.clone()
        } else {
            std::path::Path::new(&menu.path)
                .parent()
                .map(|d| d.to_string_lossy().to_string())
                .unwrap_or_else(|| menu.path.clone())
        };
        let mut sub = div()
            .id("file-menu-sub")
            .occlude()
            .map(|d| frame.apply(d, [0.0; 2]))
            // Коробка каскада для диагностики размещения.
            .child(crate::probe::registry::probe_area("file-submenu"))
            // `.menu { max-width: calc(100vw − 16px); overflow-y: auto }` —
            // длинный каскад скроллится, а не режется
            .flex()
            .flex_col()
            .gap(px(1.0))
            .p(px(m::SPACE_1))
            .rounded(px(m::RADIUS_MD))
            .bg(rgba(p.bg_surface))
            .border_1()
            .border_color(tint(rgba(p.text_primary), 0.06))
            .shadow(crate::ui::shadows::dropdown());
        sub = sub.child(item(
            "fm-oi-reveal",
            FA_FOLDER_OPEN,
            "Reveal in File Explorer",
            false,
            p,
            {
                let tx = tx.clone();
                let path = menu.path.clone();
                move || {
                    reveal(&path.replace('/', "\\"), is_dir);
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                }
            },
        ));
        if is_dir {
            sub = sub.child(item(
                "fm-oi-terminal",
                FA_TERMINAL,
                "Open in Terminal",
                false,
                p,
                {
                    let tx = tx.clone();
                    move || {
                        let _ =
                            tx.try_send(ShellEvent::Ed(EdEvent::OpenInTerminal(term_dir.clone())));
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                    }
                },
            ));
        } else {
            sub = sub.child(item(
                "fm-oi-assoc",
                FA_WINDOW,
                "Open in Associated Application",
                false,
                p,
                {
                    let tx = tx.clone();
                    let path = menu.path.clone();
                    move || {
                        // Без `cmd`: он принимал `&` в пути за новую команду.
                        let _ = open::that_detached(path.replace('/', "\\"));
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                    }
                },
            ));
        }
        layer = layer.child(sub);
    }
    layer
}

fn reveal(path: &str, is_dir: bool) {
    let mut cmd = std::process::Command::new("explorer.exe");
    if is_dir {
        cmd.arg(path);
    } else {
        // Проводник ждёт кавычки вокруг пути, а не вокруг всего аргумента:
        // иначе файл с запятой или пробелом в имени он не находит.
        #[cfg(windows)]
        std::os::windows::process::CommandExt::raw_arg(&mut cmd, format!("/select,\"{path}\""));
    }
    let _ = cmd.spawn();
}
