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
        "fileBottom" => (&mut l.file_panel_bottom_visible, "filePanelBottomVisible"),
        "right" => (&mut l.right_panel_visible, "rightPanelVisible"),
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
        PanelSlot::RightTop => &["right"],
        PanelSlot::RightBottom => &["right", "rightBottom"],
        PanelSlot::Sidebar => &["sidebar"],
    }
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

/// Where the right column's rails are drawn.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RightRails {
    /// Each card has its own rail.
    PerCard,
    /// The top card is alone; both rails stand beside it.
    StackBesideTop,
    /// The right panel is hidden; both rails stand alone at the outer edge.
    StackAlone,
    /// Nothing to show (no session yet).
    None,
}

pub(crate) fn right_rails(l: &LayoutSnapshot, no_sessions: bool) -> RightRails {
    match (
        no_sessions,
        l.right_panel_visible,
        l.right_panel_bottom_visible,
    ) {
        (true, ..) => RightRails::None,
        (false, false, _) => RightRails::StackAlone,
        (false, true, false) => RightRails::StackBesideTop,
        (false, true, true) => RightRails::PerCard,
    }
}

impl crate::state::model::RootView {
    /// Apply a visibility change and persist it like a Layout menu toggle.
    pub(crate) fn apply_layout_flags(&mut self, keys: &[&str], value: bool) {
        let patch = set_flags(&mut self.layout, keys, value);
        self.persist_layout_patch(patch);
    }

    pub(crate) fn persist_layout_patch(&mut self, patch: Option<serde_json::Value>) {
        if let Some(patch) = patch {
            crate::layout_store::save_patch(patch);
            self.persist_active_session_layout();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hidden() -> LayoutSnapshot {
        LayoutSnapshot {
            right_panel_visible: false,
            right_panel_bottom_visible: false,
            main_visible: true,
            ..Default::default()
        }
    }

    #[test]
    fn a_hidden_right_panel_keeps_its_rails() {
        let mut l = hidden();
        assert_eq!(right_rails(&l, false), RightRails::StackAlone);
        l.right_panel_visible = true;
        assert_eq!(right_rails(&l, false), RightRails::StackBesideTop);
        l.right_panel_bottom_visible = true;
        assert_eq!(right_rails(&l, false), RightRails::PerCard);
        assert_eq!(right_rails(&l, true), RightRails::None);
    }

    #[test]
    fn a_rail_click_on_a_hidden_panel_shows_it_with_that_tool() {
        let mut activity = crate::activity::ActivityModel::new();
        // A tool pinned on the bottom rail (rails show pinned tools only).
        activity.pin(PanelSlot::RightBottom, "tree");
        let mut l = hidden();
        let patch =
            activate_from_rail(&mut activity, &mut l, PanelSlot::RightBottom, "tree").unwrap();
        assert!(l.right_panel_visible && l.right_panel_bottom_visible);
        assert_eq!(
            activity.state(PanelSlot::RightBottom).active.as_deref(),
            Some("tree")
        );
        assert_eq!(
            patch,
            serde_json::json!({"rightPanelVisible": true, "rightPanelBottomVisible": true})
        );
        // On a visible panel the same click only switches the tool.
        assert!(
            activate_from_rail(&mut activity, &mut l, PanelSlot::RightBottom, "tree").is_none()
        );
    }

    #[test]
    fn showing_a_slot_turns_on_every_flag_it_needs_once() {
        let mut l = hidden();
        let patch = set_flags(&mut l, slot_flags(PanelSlot::RightBottom), true).unwrap();
        assert!(l.right_panel_visible && l.right_panel_bottom_visible);
        assert_eq!(
            patch,
            serde_json::json!({"rightPanelVisible": true, "rightPanelBottomVisible": true})
        );
        assert!(set_flags(&mut l, slot_flags(PanelSlot::RightBottom), true).is_none());
    }

    #[test]
    fn hiding_from_the_picker_clears_the_same_flag_the_layout_menu_toggles() {
        for (slot, key) in [
            (PanelSlot::Main, "main"),
            (PanelSlot::MainBottom, "mainBottom"),
            (PanelSlot::CentralBottom, "fileBottom"),
            (PanelSlot::RightTop, "right"),
            (PanelSlot::RightBottom, "rightBottom"),
        ] {
            let mut l = LayoutSnapshot {
                main_visible: true,
                main_bottom_visible: true,
                file_panel_visible: true,
                file_panel_bottom_visible: true,
                right_panel_visible: true,
                right_panel_bottom_visible: true,
                ..Default::default()
            };
            assert_eq!(hide_flag(slot), Some(key));
            set_flags(&mut l, &[key], false).unwrap();
            assert!(!*flag_mut(&mut l, key).unwrap().0, "{key}");
        }
        assert_eq!(hide_flag(PanelSlot::Sidebar), Some("sidebar"));
    }

    #[test]
    fn a_hidden_sidebar_keeps_its_strip_and_a_strip_click_shows_it() {
        let mut activity = crate::activity::ActivityModel::new();
        activity.pin(PanelSlot::Sidebar, "projects");
        let mut l = LayoutSnapshot::default();
        // Titlebar toggle: only the layout flag changes; the strip's tiles stay.
        assert_eq!(
            set_flags(&mut l, &["sidebar"], false),
            Some(serde_json::json!({"sidebarVisible": false}))
        );
        assert!(activity.is_pinned(PanelSlot::Sidebar, "projects"));
        let patch = activate_from_rail(&mut activity, &mut l, PanelSlot::Sidebar, "projects");
        assert!(l.sidebar_visible);
        assert_eq!(patch, Some(serde_json::json!({"sidebarVisible": true})));
        assert_eq!(
            activity.state(PanelSlot::Sidebar).active.as_deref(),
            Some("projects")
        );
    }
}
