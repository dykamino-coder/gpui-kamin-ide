//! Один таб редактора: имя, пин, «грязный» маркер, закрытие, drag.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::editor::tab_name::base_name;
use crate::ui::focus_ring::FocusRing;
use crate::ui::pane;
use gpui::prelude::*;
use gpui::{SharedString, div, px};
use kamin_theme::Palette;
use smol::channel::Sender;

#[allow(clippy::too_many_arguments)]
pub(crate) fn tab_item(
    strip: gpui::Stateful<gpui::Div>,
    i: usize,
    tabs: &[(String, bool, bool)],
    active: Option<usize>,
    dragging: Option<usize>,
    drag_over: Option<usize>,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> gpui::Stateful<gpui::Div> {
    let mut strip = strip;
    let (path, dirty, pinned) = &tabs[i];
    let is_active = active == Some(i);
    let name = base_name(path);
    let group = SharedString::from(format!("ftab-{i}"));
    let mut tab = pane::tab(group.clone(), pane::tab_strip("file-tabs"), is_active, p)
        // Регион ПЕРВОГО таба — досье 111; полоса целиком это 109/110
        .when(i == 0, |t| {
            t.child(crate::probe::registry::probe_area("file-viewer-tab"))
        })
        // `.tabDragging { opacity: 0.3 }` — исходный таб гаснет, пока
        // его тащат (`FileViewerTabs.module.css:159`)
        .when(dragging == Some(i), |t| t.opacity(0.3))
        .tooltip(crate::ui::tooltip::tooltip(path.clone()))
        // Нажатие = кандидат drag-reorder; select случится на mouse-up
        // без движения (root разруливает порог 4px)
        .on_mouse_down(gpui::MouseButton::Left, {
            let tx = tx.clone();
            move |e: &gpui::MouseDownEvent, _, _| {
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::TabPress(
                    i,
                    f32::from(e.position.x),
                    f32::from(e.position.y),
                )));
            }
        })
        .on_keyboard_activate({
            let tx = tx.clone();
            move |_, _| {
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::SelectEditorTab(i)));
            }
        })
        // middle-click закрывает (как оригинал)
        .on_mouse_down(gpui::MouseButton::Middle, {
            let tx = tx.clone();
            move |_, _, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseEditorTab(i)));
            }
        })
        // RMB → меню таба (Close-действия + файловые из дерева)
        .on_mouse_down(gpui::MouseButton::Right, {
            let tx = tx.clone();
            let path = path.clone();
            move |e: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::OpenEditorTabMenu(
                    i,
                    path.clone(),
                    f32::from(e.position.x),
                    f32::from(e.position.y),
                )));
            }
        })
        .when(*pinned, |t| t.child(pane::pinned(p)))
        .child(
            crate::icon_theme::file_img(&name, p)
                .flex_shrink_0()
                .size(px(16.0)),
        )
        .child(pane::label(name, group.clone(), is_active, p));
    // `.dropIndicator`: абсолютная полоса 2px accent, top/bottom 5, r1 —
    // НЕ левая рамка таба (та съедала 2px ширины у соседей)
    // Индикатор — в ЦЕНТРЕ ЗАЗОРА (`before.left − strip.left − GAP_HALF`,
    // гэп 4 → половина 2), а не по кромке таба
    // `if (from >= 0 && (over === from || over === from + 1)) return
    // { over: -1 }` (`FileViewerTabs.tsx:117`): на позициях, где перенос
    // ничего не меняет, индикатор ГАСНЕТ. Мы рисовали его и там
    let noop_drop = dragging.is_some_and(|from| i == from || i == from + 1);
    if drag_over == Some(i) && !noop_drop {
        tab = tab.child(
            div()
                .absolute()
                .left(px(-2.0))
                .top(px(5.0))
                .bottom(px(5.0))
                .w(px(2.0))
                .rounded(px(1.0))
                .bg(rgba(p.accent_primary)),
        );
    }
    // dirty-точка И close × — ОБА
    if *dirty {
        tab = tab.child(pane::unsaved(p));
    }
    {
        let tx = tx.clone();
        let key = SharedString::from(format!("ftabx-{i}"));
        let focused = crate::ui::focus_ring::focused_id().as_deref() == Some(key.as_ref());
        let close = pane::close(key.clone(), group, is_active, focused, p)
            .focus_ring(&key, 5.0, rgba(p.accent_primary))
            // `FileViewerTabs.tsx:188`: у грязного таба подсказка
            // предупреждает о потере правок
            .tooltip(crate::ui::tooltip::tooltip(if *dirty {
                "Discard & close"
            } else {
                "Close"
            }))
            .on_press(move |_, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseEditorTab(i)));
            });
        tab = tab.child(close);
    }
    strip = strip.child(tab.focus_ring(&format!("ftab-{i}"), 8.0, rgba(p.accent_primary)));
    strip
}
