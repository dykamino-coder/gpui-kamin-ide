//! Panel visibility lives in exactly one place: the `LayoutSnapshot` flags the
//! Layout menu toggles. Rails, the Tools picker and rail clicks all go through
//! these helpers, so the menu checkboxes can never disagree with the screen.

use crate::activity::PanelSlot;
use kamin_model::LayoutSnapshot;

/// The layout flag for a Layout menu key, with its persisted field name.
pub(crate) fn flag_mut<'a>(
    l: &'a mut LayoutSnapshot,
    key: &str,
) -> Option<(&'a mut bool, &'static str)> {
    Some(match key {
        "main" => (&mut l.main_visible, "mainVisible"),
        "mainBottom" => (&mut l.main_bottom_visible, "mainBottomVisible"),
        "file" => (&mut l.file_panel_visible, "filePanelVisible"),
        "fileTop" => (&mut l.file_panel_top_visible, "filePanelTopVisible"),
        "fileBottom" => (&mut l.file_panel_bottom_visible, "filePanelBottomVisible"),
        "right" => (&mut l.right_panel_visible, "rightPanelVisible"),
        "rightTop" => (&mut l.right_panel_top_visible, "rightPanelTopVisible"),
        "sidebar" => (&mut l.sidebar_visible, "sidebarVisible"),
        "rightBottom" => (&mut l.right_panel_bottom_visible, "rightPanelBottomVisible"),
        _ => return None,
    })
}

/// Flags that must all be on for a slot's card to show (outer first). The
/// sidebar flag is the one the titlebar toggle flips.
pub(crate) fn slot_flags(slot: PanelSlot) -> &'static [&'static str] {
    match slot {
        PanelSlot::Main => &["main"],
        PanelSlot::MainBottom => &["main", "mainBottom"],
        PanelSlot::CentralBottom => &["file", "fileBottom"],
        PanelSlot::RightTop => &["right", "rightTop"],
        PanelSlot::RightBottom => &["right", "rightBottom"],
        PanelSlot::Sidebar => &["sidebar"],
    }
}

/// The flags of the file block (editor or web page) above Center Bottom. It is
/// no tool slot, but shows and hides by the same rule.
pub(crate) const FILE_CARD: &[&str] = &["file", "fileTop"];

pub(crate) fn file_card_shown(l: &LayoutSnapshot) -> bool {
    l.file_panel_visible && l.file_panel_top_visible
}

/// The file column takes width only while at least one of its cards shows.
pub(crate) fn file_column_visible(l: &LayoutSnapshot) -> bool {
    l.file_panel_visible && (l.file_panel_top_visible || l.file_panel_bottom_visible)
}

/// The single flag that hides this slot's panel (its Layout menu entry).
pub(crate) fn hide_flag(slot: PanelSlot) -> Option<&'static str> {
    slot_flags(slot).last().copied()
}

/// Set flags; returns the persisted patch of what actually changed.
pub(crate) fn set_flags(
    l: &mut LayoutSnapshot,
    keys: &[&str],
    value: bool,
) -> Option<serde_json::Value> {
    let mut patch = serde_json::Map::new();
    for key in keys {
        if let Some((flag, field)) = flag_mut(l, key)
            && *flag != value
        {
            *flag = value;
            patch.insert(field.into(), value.into());
        }
    }
    (!patch.is_empty()).then_some(serde_json::Value::Object(patch))
}

/// A click on a rail tile: the tool becomes active and, if its panel is
/// hidden, the panel is shown. Returns the layout patch to persist.
pub(crate) fn activate_from_rail(
    activity: &mut crate::activity::ActivityModel,
    layout: &mut LayoutSnapshot,
    slot: PanelSlot,
    id: &str,
) -> Option<serde_json::Value> {
    activity.set_active(slot, id);
    set_flags(layout, slot_flags(slot), true)
}

/// The right column takes width only while at least one of its cards shows.
pub(crate) fn right_column_visible(l: &LayoutSnapshot) -> bool {
    l.right_panel_visible && (l.right_panel_top_visible || l.right_panel_bottom_visible)
}

/// Where the right column's rails are drawn.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RightRails {
    /// Each card has its own rail.
    PerCard,
    /// One card is alone (top or bottom); both rails stand beside it.
    StackBesideCard,
    /// No right card is shown; both rails stand alone at the outer edge.
    StackAlone,
    /// Nothing to show (no session yet).
    None,
}

pub(crate) fn right_rails(l: &LayoutSnapshot, no_sessions: bool) -> RightRails {
    if no_sessions {
        RightRails::None
    } else if !right_column_visible(l) {
        RightRails::StackAlone
    } else if l.right_panel_top_visible && l.right_panel_bottom_visible {
        RightRails::PerCard
    } else {
        RightRails::StackBesideCard
    }
}

#[cfg(test)]
#[path = "layout_visibility_tests.rs"]
mod tests;
