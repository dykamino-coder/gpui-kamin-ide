//! Строка узла contributed-дерева: выделение, клик и перетаскивание.

use crate::colors::rgba;
use crate::events::TreeEvent;
use crate::host_link::ShellEvent;
use crate::ui::ctree::lines::TreeLine;
use crate::ui::ctree::model::{DraggedTreeNode, TreeDragGhost};
use crate::ui::ctree::types::{NONE, TreeNodeDto};
use crate::ui::pane::tree::{self, note};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString};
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

pub(crate) fn line(line: &TreeLine, look: &TreeLook) -> AnyElement {
    match line {
        TreeLine::Note { text, depth } => note(text, *depth as f32, look.p).into_any_element(),
        TreeLine::Node {
            level,
            at,
            depth,
            expanded,
        } => node_row(&level[*at], *depth as f32, *expanded, look),
    }
}

fn node_row(node: &TreeNodeDto, depth: f32, expanded: bool, look: &TreeLook) -> AnyElement {
    let (view, tx, p) = (look.view.as_str(), &look.tx, look.p);
    let expandable = node.collapsible != NONE;
    let selected = look.selected.as_deref() == Some(node.handle.as_str());
    let id = row_id(view, &node.handle);
    let key = SharedString::from(format!("tv:{view}:{}", node.handle));
    let mut row = tree::line(
        key.clone(),
        tree::strip(view),
        depth,
        tree::Selected::of(selected, 1),
        p,
    )
    .tooltip(crate::ui::tooltip::tooltip(
        node.tooltip.clone().unwrap_or_else(|| node.label.clone()),
    ));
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
        row, node, view, expandable, expanded, selected, key, tx, p,
    );
    crate::ui::focus_ring::focusable(row, &id, tree::RADIUS, rgba(p.accent_primary))
        .into_any_element()
}
