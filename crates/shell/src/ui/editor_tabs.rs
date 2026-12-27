//! Полоса файл-табов редактора (FileViewerTabs 1:1, ядро): pill-табы —
//! Catppuccin-иконка + имя + dirty-точка + close ×; активный accent-tinted;
//! RMB → меню (Close / Close Others / Close to the Right / Close All +
//! файловые действия дерева). (Pointer-reorder и overflow ▾ — след. итерация.)

use crate::events::EdEvent;
pub use crate::ui::editor::tab_menu::{EditorTabMenu, editor_tab_menu};
pub use crate::ui::editor::tab_name::{base_name, tab_width};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

/// Полоса табов: (path, dirty, pinned) слайс + активный индекс.
/// drag_over — цель reorder (индикатор-полоса на левом крае таба).
/// Не влезшие в available_w — под кнопку «N ▾» (как чипы сессий).
#[allow(clippy::too_many_arguments)]
pub fn editor_tabs_bar(
    tabs: &[(String, bool, bool)],
    // Ширины табов, измеренные шейпером (индексы совпадают с `tabs`)
    widths: &[f32],
    active: usize,
    drag_over: Option<usize>,
    // `.tabDragging { opacity: 0.3 }` — индекс таба, который сейчас тащат
    dragging: Option<usize>,
    available_w: f32,
    viewport_w: f32,
    // Высота вьюпорта: `.overflowMenu { max-height: 60vh }` — vh в gpui нет,
    // считаем от реального окна (было фикс 400 и без прокрутки)
    viewport_h: f32,
    overflow_open: bool,
    // Скролл стрипа + запрос «довезти активный таб».
    scroll: &gpui::ScrollHandle,
    reveal_active: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    // Стрип рисует ВСЕ табы в исходном порядке и режет их `overflow: hidden`
    // (`FileViewerTabs.tsx:166` + css:21). Кнопка «▾» включается по факту
    // переполнения, как `scrollWidth > clientWidth + 1` (:58-62), и НИЧЕГО
    // из стрипа не изымает — в меню перечислены все открытые файлы
    // (выкидывание оставляло 161 px пустоты и ломало порядок).
    let total_w: f32 = widths.iter().map(|w| w + 4.0).sum();
    let fit_all = total_w <= available_w;
    let visible: Vec<usize> = (0..tabs.len()).collect();

    // `.bar` — только ряд; отступы, gap и обрезка живут в `.strip`, у которого
    // `flex: 1` (иначе «▾» не прижимается к правому краю ряда)
    let bar = div().flex().items_center().flex_shrink_0();
    let mut strip = crate::ui::editor::tab_chrome::file_strip(scroll, active, reveal_active)
        .child(crate::probe::registry::probe_area("editor-tabs-bar"));
    // Цель вставки считается на СТРИПЕ по СЕРЕДИНАМ табов, как
    // `FileViewerTabs.tsx:112-117`: первый таб, чья середина правее курсора;
    // если такого нет — вставка ПОСЛЕ последнего (`over == len`).
    {
        let tx = tx.clone();
        let widths: Vec<f32> = widths.to_vec();
        strip = strip.on_mouse_move(move |e: &gpui::MouseMoveEvent, _, _| {
            if e.pressed_button != Some(gpui::MouseButton::Left) {
                return;
            }
            // probe-область — ребёнок стрипа и ЕДЕТ вместе со скроллом, так
            // что sx уже включает офсет — экранные координаты табов
            // считаются от неё без поправок.
            let Some([sx, _, _, _]) = crate::probe::registry::bounds_of("editor-tabs-bar") else {
                return;
            };
            let mut x = sx + m::SPACE_2;
            let cursor = f32::from(e.position.x);
            let mut over = widths.len();
            for (i, w) in widths.iter().enumerate() {
                if cursor < x + w / 2.0 {
                    over = i;
                    break;
                }
                x += w + 4.0;
            }
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::TabDragOver(over)));
        });
    }
    for i in visible {
        strip = crate::ui::editor::tab_item::tab_item(
            strip, i, tabs, active, dragging, drag_over, p, tx,
        );
    }
    // `over === tabEls.length` (`FileViewerTabs.tsx:119-122`): индикатор ПОСЛЕ
    // последнего таба — его правый край плюс полугэп. Мы такой позиции не
    // рисовали вовсе, хотя событие с ней шлётся
    let tail_noop = dragging.is_some_and(|from| from + 1 == tabs.len());
    if drag_over == Some(tabs.len()) && !tail_noop {
        strip = strip.child(
            div()
                .w(px(2.0))
                .my(px(5.0))
                .ml(px(2.0))
                .rounded(px(1.0))
                .bg(rgba(p.accent_primary))
                .flex_shrink_0(),
        );
    }
    crate::ui::editor::tabs_overflow::overflow(
        bar,
        strip,
        fit_all,
        tabs,
        active,
        viewport_w,
        viewport_h,
        overflow_open,
        tx,
        p,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, ScrollHandle, TestAppContext, Window};

    struct Files {
        scroll: ScrollHandle,
        count: usize,
        active: usize,
        reveal: bool,
    }

    impl Render for Files {
        fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let tabs: Vec<_> = (0..self.count)
                .map(|i| (format!("file{i}.rs"), false, false))
                .collect();
            let widths: Vec<_> = tabs
                .iter()
                .map(|(name, _, _)| tab_width(name, false, false, window))
                .collect();
            div().w(px(200.)).child(editor_tabs_bar(
                &tabs,
                &widths,
                self.active,
                None,
                None,
                184.,
                1200.,
                800.,
                false,
                &self.scroll,
                std::mem::take(&mut self.reveal),
                &smol::channel::unbounded().0,
                kamin_theme::ThemeKind::Dark.palette(),
            ))
        }
    }

    #[gpui::test]
    fn file_strip_reveals_actual_bounds_with_overflow_button(cx: &mut TestAppContext) {
        let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
        cx.update(crate::startup::configure);
        let scroll = ScrollHandle::new();
        let (view, cx) = cx.add_window_view(|_, _| Files {
            scroll: scroll.clone(),
            count: 1,
            active: 0,
            reveal: false,
        });
        cx.update(|w, cx| w.draw(cx).clear(cx));
        for index in [2, 0] {
            view.update(cx, |v, cx| {
                v.count = 3;
                v.active = index;
                v.reveal = true;
                cx.notify();
            });
            for _ in 0..3 {
                cx.update(|w, cx| w.draw(cx).clear(cx));
            }
            // The strip's first child is its absolute probe.
            let tab = scroll.bounds_for_item(index + 1).unwrap();
            let view = scroll.bounds();
            let x = scroll.offset().x;
            assert!(
                tab.left() + x >= view.left() && tab.right() + x <= view.right(),
                "file {index} {tab:?} at {x:?} outside {view:?}"
            );
        }
    }
}
