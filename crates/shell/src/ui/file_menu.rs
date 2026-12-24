//! Контекст-меню дерева файлов (file-context-menu.ts 1:1, builtin-часть):
//! папка: New File… / New Folder… | Cut / Copy / Paste | Rename… / Delete |
//! Copy Path / Copy Relative Path; файл — то же без New-группы.
//! (Open In-каскад и contributed explorer/context — фаза расширений.)
//! Рендерится в overlay-слое главного окна.

use crate::events::EdEvent;
use crate::events::ShellEvent;
pub use crate::ui::fmenu::model::{ContribMenuItem, FileMenu};

use crate::ui::fmenu::items::{FA_OPEN_IN, MENU_W, divider, icon_slot};
use crate::ui::popover::placement::{Side, fit};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};

/// Грация закрытия каскада «Open In» (оригинал: close-delay 250ms).
const CASCADE_CLOSE_DELAY_MS: u64 = 250;
/// Поколение каскада: bump отменяет отложенное закрытие (см. close_sub).
static CASCADE_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::{rgba, tint};

/// Рендер меню (FileContextMenu 1:1): Open In ▸ | [dir: New File/Folder] |
/// Cut/Copy/Paste | Rename…/Delete | Copy Path/Copy Relative Path |
/// contributed. Каскад — отдельный бокс справа (влево при нехватке места),
/// открывается по ховеру, закрывается ховером других пунктов.
pub fn file_menu(
    menu: &FileMenu,
    contributed: &[ContribMenuItem],
    tx: &Sender<ShellEvent>,
    viewport_w: f32,
    viewport_h: f32,
    p: &Palette,
) -> AnyElement {
    // Размер по содержимому, а не уже ограниченной коробке прошлого кадра.
    let menu_w = MENU_W;
    let outer_w = menu_w + 2.0;
    let builtin_h = match menu {
        FileMenu { is_root: true, .. } => 270.0,
        FileMenu { is_dir: true, .. } => 380.0,
        _ => 330.0,
    };
    let outer_h = builtin_h + contributed.len() as f32 * 34.0;
    let frame = fit(
        [menu.x, menu.y, 0.0, 0.0],
        [outer_w, outer_h],
        [viewport_w, viewport_h],
        Side::Below,
        0.0,
    );
    let [x, y] = frame.origin;
    // `clampToViewport` для side bottom клампит ТОЛЬКО поперечную ось:
    // при нехватке места снизу меню ПЕРЕВОРАЧИВАЕТСЯ, иначе top остаётся на
    // курсоре, а хвост уходит в собственный скролл
    let path = menu.path.clone();
    let is_dir = menu.is_dir;
    // Каталог-цель вставки: сама папка ИЛИ родитель файла
    let paste_dir = if is_dir {
        path.clone()
    } else {
        std::path::Path::new(&path)
            .parent()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_else(|| path.clone())
    };

    let mut col = div()
        .id("file-menu")
        .occlude()
        .map(|d| frame.apply(d, [0.0; 2]))
        .debug_selector(|| "file-menu-root".into())
        // `.menu { max-height: calc(100vh - 16px) }`
        // `.menu { max-width: calc(100vw - 16px); overflow-y: auto }` —
        // переполнение скроллится, а не обрезается
        .flex()
        .flex_col()
        .gap(px(1.0))
        .p(px(m::SPACE_1))
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color(tint(rgba(p.text_primary), 0.06))
        .shadow(crate::ui::shadows::dropdown());

    // ── Open In ▸ (первым, group "open"; каскад по ховеру)
    {
        let hover_bg = tint(rgba(p.text_primary), 0.10);
        let tx_open = tx.clone();
        let mut row = div()
            .id("fm-openin")
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap(px(m::SPACE_2))
            .px(px(m::SPACE_3))
            .py(px(m::SPACE_2))
            .rounded(px(m::RADIUS_SM))
            .text_size(px(m::FS_SM))
            .text_color(rgba(p.text_primary))
            .cursor_pointer()
            .hover(move |s| s.bg(hover_bg))
            .on_hover(move |hovered: &bool, _, _| {
                if *hovered {
                    // Возврат на строку отменяет отложенное закрытие каскада
                    // (bump поколения — см. close_sub ниже).
                    CASCADE_GEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let _ = tx_open.try_send(ShellEvent::Ed(EdEvent::FileMenuOpenIn(true)));
                }
            })
            // Якорь каскада = rect ЭТОЙ строки (`e.currentTarget
            // .getBoundingClientRect()`), поэтому меряем её саму, а не
            // выводим из коробки меню (вывод промахивался)
            .child(crate::probe::registry::probe_area("file-menu-openin-row"))
            .child(icon_slot(FA_OPEN_IN, false, p))
            .child(div().flex_1().whitespace_nowrap().child("Open In"))
            .child(
                // `.chevron{font-size:12px}` стоит на самом `<i class="codicon
                // …">` (0,1,0) и проигрывает вендорной базе (0,2,0) → 16;
                // плюс `margin-left: var(--space-2)`
                crate::ui::icon::codicon("\u{eab6}", 16.0)
                    .ml(px(m::SPACE_2)) // chevron-right
                    .text_color(rgba(p.text_muted)),
            );
        if menu.open_in {
            row = row.bg(tint(rgba(p.text_primary), 0.10));
        }
        col = col.child(row).child(divider(p));
    }

    // Ховер прочих корневых пунктов закрывает каскад С ГРАЦИЕЙ 250мс
    // (оригинал: close-delay — диагональный путь мыши к подменю задевает
    // соседние пункты и не должен ронять каскад). Отмена — bump поколения
    // при возврате на строку «Open In».
    let close_sub = {
        let tx = tx.clone();
        move || {
            let my_gen = CASCADE_GEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            let tx = tx.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(CASCADE_CLOSE_DELAY_MS));
                if CASCADE_GEN.load(std::sync::atomic::Ordering::Relaxed) == my_gen {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::FileMenuOpenIn(false)));
                }
            });
        }
    };

    // Остальные пункты живут в своей группе: ховер по ней закрывает каскад
    let mut rest = div()
        .id("file-menu-rest")
        .flex_shrink_0()
        .flex()
        .flex_col()
        .gap(px(1.0))
        .on_hover(move |h: &bool, _, _| {
            if *h {
                close_sub();
            }
        });

    rest = crate::ui::fmenu::sections::builtin_items(rest, p, tx, &path, is_dir, paste_dir, menu);
    rest = crate::ui::fmenu::sections::contributed_items(rest, p, tx, &path, is_dir, contributed);

    col = col.child(rest);

    // ── Каскад «Open In»: отдельный бокс справа от меню; влево при нехватке
    let mut layer = div().absolute().top_0().left_0().size_full().child(col);
    layer = crate::ui::fmenu::open_in::open_in(
        layer, menu, is_dir, x, y, menu_w, viewport_w, viewport_h, tx, p,
    );
    layer.into_any_element()
}

#[cfg(test)]
mod tests {
    use crate::ui::fmenu::model::{group_key, when_allows};

    #[test]
    fn when_literals() {
        let p = r"C:\dir\file.ts";
        assert!(when_allows("", p, true));
        assert!(when_allows("explorerResourceIsFolder", p, true));
        assert!(!when_allows("explorerResourceIsFolder", p, false));
        assert!(when_allows("!explorerResourceIsFolder", p, false));
        // Полный движок: сравнения по контексту узла работают
        // (небуквенный RHS — в кавычках, как в when-clause.ts)
        assert!(when_allows("resourceExtname == '.ts'", p, false));
        assert!(!when_allows("resourceExtname == '.js'", p, false));
        assert!(when_allows("resourceFilename =~ /file/", p, false));
        // Неизвестный ключ — fail-closed
        assert!(!when_allows("someUnknownKey", p, true));
    }

    #[test]
    fn group_order_navigation_first() {
        let mut v = vec![
            "2_workspace@1",
            "navigation@2",
            "1_modification",
            "navigation@1",
        ];
        v.sort_by_key(|g| group_key(g));
        assert_eq!(
            v,
            vec![
                "navigation@1",
                "navigation@2",
                "1_modification",
                "2_workspace@1"
            ]
        );
    }
}
