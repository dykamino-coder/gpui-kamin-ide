//! Layout flags: card visibility, rails and rail clicks.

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
    assert_eq!(right_rails(&l, false), RightRails::StackBesideCard);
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
    let patch = activate_from_rail(&mut activity, &mut l, PanelSlot::RightBottom, "tree").unwrap();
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
    assert!(activate_from_rail(&mut activity, &mut l, PanelSlot::RightBottom, "tree").is_none());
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
        (PanelSlot::RightTop, "rightTop"),
        (PanelSlot::RightBottom, "rightBottom"),
    ] {
        let mut l = LayoutSnapshot {
            main_visible: true,
            main_bottom_visible: true,
            file_panel_visible: true,
            file_panel_bottom_visible: true,
            right_panel_visible: true,
            right_panel_top_visible: true,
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
fn hiding_the_right_top_card_keeps_the_rest_of_the_column() {
    let mut l = LayoutSnapshot::default();
    let patch = set_flags(&mut l, &[hide_flag(PanelSlot::RightTop).unwrap()], false);
    assert_eq!(
        patch,
        Some(serde_json::json!({"rightPanelTopVisible": false}))
    );
    assert!(l.right_panel_visible && l.right_panel_bottom_visible);
    assert!(right_column_visible(&l));
    assert_eq!(right_rails(&l, false), RightRails::StackBesideCard);
    // Hiding the bottom card too leaves no card: the column gives its
    // width back and only the rails stay at the outer edge.
    set_flags(&mut l, &["rightBottom"], false).unwrap();
    assert!(!right_column_visible(&l));
    assert_eq!(right_rails(&l, false), RightRails::StackAlone);
}

#[test]
fn the_file_column_stays_while_one_of_its_cards_shows() {
    let mut l = LayoutSnapshot::default();
    assert!(file_card_shown(&l) && file_column_visible(&l));
    set_flags(&mut l, &["fileTop"], false).unwrap();
    assert!(!file_card_shown(&l) && file_column_visible(&l));
    set_flags(&mut l, &["fileBottom"], false).unwrap();
    assert!(!file_column_visible(&l));
    // Opening a file brings back the file block alone.
    assert_eq!(
        set_flags(&mut l, FILE_CARD, true),
        Some(serde_json::json!({"filePanelTopVisible": true}))
    );
    assert!(file_card_shown(&l) && !l.file_panel_bottom_visible);
    // A layout saved when the whole column was hidden stays hidden.
    l.file_panel_visible = false;
    assert!(!file_card_shown(&l) && !file_column_visible(&l));
}

#[test]
fn a_rail_click_on_the_hidden_top_card_shows_only_that_card() {
    let mut activity = crate::activity::ActivityModel::new();
    activity.pin(PanelSlot::RightTop, "tree");
    let mut l = LayoutSnapshot {
        right_panel_top_visible: false,
        right_panel_bottom_visible: false,
        ..Default::default()
    };
    let patch = activate_from_rail(&mut activity, &mut l, PanelSlot::RightTop, "tree");
    assert_eq!(
        patch,
        Some(serde_json::json!({"rightPanelTopVisible": true}))
    );
    assert!(l.right_panel_top_visible && !l.right_panel_bottom_visible);
    assert_eq!(right_rails(&l, false), RightRails::StackBesideCard);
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
