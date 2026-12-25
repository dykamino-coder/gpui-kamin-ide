//! Один таб редактора: имя, пин, «грязный» маркер, закрытие, drag.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::editor::tab_name::base_name;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{SharedString, div, px};
use kamin_theme::Palette;
use smol::channel::Sender;

#[allow(clippy::too_many_arguments)]
pub(crate) fn tab_item(
    strip: gpui::Stateful<gpui::Div>,
    i: usize,
    tabs: &[(String, bool, bool)],
    active: usize,
    _widths: &[f32],
    dragging: Option<usize>,
    drag_over: Option<usize>,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> gpui::Stateful<gpui::Div> {
    let mut strip = strip;
    let (path, dirty, pinned) = &tabs[i];
    let is_active = i == active;
    let name = base_name(path);
    let group = SharedString::from(format!("ftab-{i}"));
    let mut tab = super::tab_chrome::tab(group.clone(), is_active, p)
        // Регион ПЕРВОГО таба — досье 111; полоса целиком это 109/110
        .when(i == 0, |t| {
            t.relative()
                .child(crate::probe::registry::probe_area("file-viewer-tab"))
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
        // Порядок 1:1: pinIcon → tabIcon → label; пин = codicon-pinned 11 op .7
        .when(*pinned, |t| {
            t.child(
                crate::ui::icon::codicon("\u{eba0}", 16.0)
                    .flex_shrink_0()
                    .opacity(0.7),
            )
        })
        .child(
            crate::icon_theme::file_img(&name)
                .flex_shrink_0()
                .w(px(14.0))
                .h(px(14.0)),
        )
        .child(super::tab_chrome::label(name, group.clone(), is_active, p));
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
        // `.dirty::before { content: "●"; font-size: 10px }` — глиф, а не
        // нарисованный квадрат 6×6
        tab = tab.child(
            div()
                .flex_shrink_0()
                .text_size(px(10.0))
                // `.dirty { line-height: 1 }` — без него глиф тянет
                // строчную высоту таба
                .line_height(px(10.0))
                .text_color(rgba(p.accent_orange))
                .child("\u{25cf}"),
        );
    }
    {
        // .close: opacity 0 → .7 на hover таба/активном → 1 + bg-overlay
        // 60% на своём hover; r-xs
        let tx = tx.clone();
        let close = super::tab_chrome::close(
            SharedString::from(format!("ftabx-{i}")),
            group,
            is_active,
            p,
        )
        .focus_ring(&format!("ftabx-{i}"), 4.0, rgba(p.accent_primary))
        .when(
            crate::ui::focus_ring::focused_id().as_deref() == Some(&format!("ftabx-{i}")),
            |c| c.opacity(0.7),
        )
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
