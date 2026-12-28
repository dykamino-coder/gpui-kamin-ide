//! Строка узла contributed-дерева: выделение, клик и перетаскивание.

use crate::colors::rgba;
use crate::events::TreeEvent;
use crate::host_link::ShellEvent;
use crate::ui::ctree::lines::{LINE_H, TreeLine};
use crate::ui::ctree::model::{DraggedTreeNode, TreeDragGhost};
use crate::ui::ctree::nodes::{indent, muted_line};
use crate::ui::ctree::types::{NONE, TreeNodeDto};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// What the rows of one tree have in common.
pub(crate) struct TreeLook {
    pub view: String,
    pub selected: Option<String>,
    pub dnd: bool,
    pub tx: Sender<ShellEvent>,
    pub p: &'static Palette,
}

/// Focus id of a node.
pub(crate) fn row_id(view: &str, handle: &str) -> String {
    format!("ctrow:{view}:{handle}")
}

pub(crate) fn line(line: &TreeLine, look: &TreeLook, panel_w: f32) -> AnyElement {
    match line {
        TreeLine::Note { text, depth } => muted_line(text, *depth as f32, look.p),
        TreeLine::Node {
            level,
            at,
            depth,
            expanded,
        } => node_row(&level[*at], *depth as f32, *expanded, look, panel_w),
    }
}

fn node_row(
    node: &TreeNodeDto,
    depth: f32,
    expanded: bool,
    look: &TreeLook,
    panel_w: f32,
) -> AnyElement {
    let (view, tx, p) = (look.view.as_str(), &look.tx, look.p);
    let expandable = node.collapsible != NONE;
    let selected = look.selected.as_deref() == Some(node.handle.as_str());
    let hover_bg = {
        let mut c = rgba(p.bg_surface);
        c.a = 0.55;
        c
    };
    let hover_fg = rgba(p.text_primary);
    let id = row_id(view, &node.handle);
    let row_group = SharedString::from(id.clone());
    let mut row = div()
        .group(row_group.clone())
        .id(SharedString::from(format!("tv:{view}:{}", node.handle)))
        .flex()
        .items_center()
        .gap(px(6.0))
        .w_full()
        .pl(px(indent(depth)))
        .pr(px(m::SPACE_2))
        .h(px(LINE_H))
        .overflow_hidden()
        .whitespace_nowrap()
        .border_1()
        .border_color(gpui::transparent_black())
        .rounded(px(m::RADIUS_XS))
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .when(!selected, |r| {
            r.hover(move |s| s.bg(hover_bg).text_color(hover_fg))
        })
        .tooltip(crate::ui::tooltip::tooltip(
            node.tooltip.clone().unwrap_or_else(|| node.label.clone()),
        ));
    if selected {
        let mut g1 = rgba(p.accent_primary);
        g1.a = 0.26;
        let mut g2 = rgba(p.accent_primary);
        g2.a = 0.14;
        let mut bc = rgba(p.accent_primary);
        bc.a = 0.45;
        row = row
            .bg(gpui::linear_gradient(
                90.,
                gpui::linear_color_stop(g1, 0.),
                gpui::linear_color_stop(g2, 1.),
            ))
            .border_color(bc)
            .text_color(rgba(p.text_primary));
    }
    // Клик: тоггл раскрытия + выделение + команда узла (паритет VS Code)
    {
        let tx = tx.clone();
        let view = view.to_string();
        let handle = node.handle.clone();
        let command = node.command.clone();
        let next = !expanded;
        // `onClick` оригинала, а не mouse-down: перетаскивание строки не
        // должно её раскрывать и выделять (gpui гасит pending-click, как
        // только начался драг, — `div.rs:1569-1576`)
        // Второй клик двойного щелчка в браузере тоже даёт `click` —
        // фильтровать его нельзя, иначе двойной щелчок не свернёт узел
        row = row.on_click(move |_, _, _| {
            let _ = tx.try_send(ShellEvent::Tree(TreeEvent::TreeClick {
                view: view.clone(),
                handle: handle.clone(),
                expandable,
                expanded: next,
                command: command.clone(),
            }));
        });
    }
    // DnD: строки таскаются только когда вью зарегистрировала контроллер
    // (`draggable={dndEnabled}`); drop по строке шлёт цель хосту
    if look.dnd {
        let label = node.label.clone();
        let (dv, dh) = (view.to_string(), node.handle.clone());
        let dtx = tx.clone();
        row = row.on_drag(DraggedTreeNode, move |_, _, _, cx| {
            let _ = dtx.try_send(ShellEvent::Tree(TreeEvent::TreeDragStart {
                view: dv.clone(),
                handle: dh.clone(),
            }));
            let label = label.clone();
            cx.new(|_| TreeDragGhost { label })
        });
        let accent = rgba(p.accent_primary);
        row = row.drag_over::<DraggedTreeNode>(move |stl, _, _, _| {
            let mut fill = accent;
            fill.a = 0.22;
            stl.bg(fill).border_color(accent)
        });
        let (v2, h2) = (view.to_string(), node.handle.clone());
        let tx2 = tx.clone();
        row = row.on_drop(move |_: &DraggedTreeNode, _, cx| {
            cx.stop_propagation();
            let _ = tx2.try_send(ShellEvent::Tree(TreeEvent::TreeDrop {
                view: v2.clone(),
                handle: h2.clone(),
            }));
        });
    }
    let row = crate::ui::ctree::row_body::row_body(
        row, node, view, expandable, expanded, selected, row_group, panel_w, depth, tx, p,
    );
    crate::ui::focus_ring::focusable(row, &id, m::RADIUS_XS, rgba(p.accent_primary))
        .into_any_element()
}
