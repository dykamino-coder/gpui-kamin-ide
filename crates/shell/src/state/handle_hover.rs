//! The handle between two panels: what it looks like now and what the mouse
//! does with it.
//!
//! The window asks for a frame only when the look changes. Under a drag the
//! handle runs after the mouse and is under the pointer in one frame and not
//! in the next: a frame for each of these changes was up to 60 a second.

use gpui::{AnyElement, Context, MouseDownEvent};
use kamin_metrics as m;

use crate::root::{DragKind, RootView};
use crate::ui::splitter::{h_handle, v_handle};

impl DragKind {
    fn handle_id(self) -> &'static str {
        match self {
            Self::Sidebar => "sidebar-handle",
            Self::MainFile => "main-file-handle",
            Self::FileRight => "file-right-handle",
            Self::FileBottom => "file-bottom-handle",
            Self::MainBottom => "main-bottom-handle",
            Self::RightSplit => "right-split-handle",
        }
    }

    /// The handle stands between a left and a right panel.
    fn between_columns(self) -> bool {
        matches!(self, Self::Sidebar | Self::MainFile | Self::FileRight)
    }
}

impl RootView {
    /// The handle that `kind` drags, for the panel after it.
    pub(crate) fn splitter(&self, kind: DragKind, cx: &mut Context<Self>) -> AnyElement {
        let (id, columns) = (kind.handle_id(), kind.between_columns());
        let (show, dragging) = (self.handle_show(kind), self.drag.is_some());
        let down = cx.listener(move |this, e: &MouseDownEvent, window, cx| {
            let at = if columns { e.position.x } else { e.position.y };
            this.begin_drag(kind, at.into(), window.viewport_size().width.into());
            cx.notify();
        });
        let hover = cx.listener(move |this, hovered: &bool, _, cx| {
            if this.hover_handle(kind, *hovered) {
                cx.notify();
            }
        });
        // Where the middle of the gap is, seen from the panel after it: the gap
        // beside the sidebar is all on its right, a column holds half of its
        // own, and a lower panel stands below its gap.
        let middle = match kind {
            DragKind::Sidebar => m::gap() / 2.0,
            DragKind::MainFile | DragKind::FileRight => 0.0,
            _ => -m::gap() / 2.0,
        };
        let from = middle - m::HANDLE / 2.0;
        if columns {
            return v_handle(id, show, dragging, from, down, hover);
        }
        h_handle(id, show, dragging, from, down, hover)
    }

    /// Remembers the hover of the handle. `true`: the look changed.
    fn hover_handle(&mut self, kind: DragKind, hovered: bool) -> bool {
        let next = next_hovered(self.hovered_handle, kind, hovered);
        if next == self.hovered_handle {
            return false;
        }
        self.hovered_handle = next;
        self.drag.is_none()
    }
}

/// The hover after an event of the handle `of`. A handle takes away only its
/// own hover: a late leave of a neighbour does not clear the current one.
fn next_hovered(current: Option<DragKind>, of: DragKind, hovered: bool) -> Option<DragKind> {
    if hovered {
        return Some(of);
    }
    current.filter(|&kind| kind != of)
}

#[cfg(test)]
mod tests {
    use super::next_hovered;
    use crate::root::DragKind::{MainFile, Sidebar};

    #[test]
    fn hover_follows_the_handle_and_ignores_a_late_leave_of_another() {
        assert_eq!(next_hovered(None, Sidebar, true), Some(Sidebar));
        assert_eq!(next_hovered(Some(Sidebar), Sidebar, true), Some(Sidebar));
        assert_eq!(next_hovered(Some(Sidebar), Sidebar, false), None);
        assert_eq!(next_hovered(Some(MainFile), Sidebar, false), Some(MainFile));
        assert_eq!(next_hovered(None, Sidebar, false), None);
    }
}
