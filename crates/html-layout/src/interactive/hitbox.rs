//! Регистрация области попадания после prepaint дочернего элемента.

use gpui::{AnyElement, App, Bounds, Hitbox, HitboxBehavior, Pixels, Window};

mod cursor;
pub use cursor::box_cursor;

pub(crate) fn prepaint_hitbox(
    child: &mut AnyElement,
    bounds: Bounds<Pixels>,
    window: &mut Window,
    cx: &mut App,
) -> Hitbox {
    child.prepaint(window, cx);
    window.insert_hitbox(bounds, HitboxBehavior::Normal)
}

/// One native mapping of the computed cursor for text and boxes (CSS UI 4 §5.1.1).
/// Native cursor images are unsupported; use the parsed keyword fallback.
pub fn css_cursor(value: &crate::style::computed::CursorValue) -> Option<gpui::CursorStyle> {
    use gpui::CursorStyle as C;
    Some(match value.keyword() {
        "auto" => return None,
        "pointer" => C::PointingHand,
        "text" => C::IBeam,
        "vertical-text" => C::IBeamCursorForVerticalLayout,
        "crosshair" => C::Crosshair,
        "grab" => C::OpenHand,
        "grabbing" | "move" | "all-scroll" => C::ClosedHand,
        "default" => C::Arrow,
        "not-allowed" | "no-drop" => C::OperationNotAllowed,
        "context-menu" => C::ContextualMenu,
        "copy" => C::DragCopy,
        "alias" => C::DragLink,
        "ew-resize" | "col-resize" => C::ResizeLeftRight,
        "ns-resize" | "row-resize" => C::ResizeUpDown,
        "e-resize" => C::ResizeRight,
        "w-resize" => C::ResizeLeft,
        "n-resize" => C::ResizeUp,
        "s-resize" => C::ResizeDown,
        "nwse-resize" | "nw-resize" | "se-resize" => C::ResizeUpLeftDownRight,
        "nesw-resize" | "ne-resize" | "sw-resize" => C::ResizeUpRightDownLeft,
        // An explicit value without a native shape still overrides auto.
        _ => C::Arrow,
    })
}
