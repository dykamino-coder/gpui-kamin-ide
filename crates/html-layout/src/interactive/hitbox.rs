//! Регистрация области попадания после prepaint дочернего элемента.

use gpui::{AnyElement, App, Bounds, Hitbox, HitboxBehavior, Pixels, Window};

pub(crate) fn prepaint_hitbox(
    child: &mut AnyElement,
    bounds: Bounds<Pixels>,
    window: &mut Window,
    cx: &mut App,
) -> Hitbox {
    child.prepaint(window, cx);
    window.insert_hitbox(bounds, HitboxBehavior::Normal)
}

/// The cursor a CSS `cursor` value asks for (css-ui-4 §6.1); `None` for
/// `auto` (the host decides: text over text) and an unknown name, which
/// keeps what the box behind asks for.
pub fn css_cursor(name: &str) -> Option<gpui::CursorStyle> {
    use gpui::CursorStyle as C;
    Some(match name {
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
        _ => return None,
    })
}
