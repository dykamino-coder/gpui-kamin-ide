//! The eye button of a panel: one click hides a shown panel, the next shows it.

use crate::activity::PanelSlot;
use crate::layout_visibility::{FILE_CARD, file_card_shown, set_flags, slot_flags};
use kamin_model::LayoutSnapshot;

/// Whether the slot's card is on screen: every flag it needs is on.
pub(crate) fn slot_shown(l: &LayoutSnapshot, slot: PanelSlot) -> bool {
    match slot {
        PanelSlot::Main => l.main_visible,
        PanelSlot::MainBottom => l.main_visible && l.main_bottom_visible,
        PanelSlot::CentralBottom => l.file_panel_visible && l.file_panel_bottom_visible,
        PanelSlot::RightTop => l.right_panel_visible && l.right_panel_top_visible,
        PanelSlot::RightBottom => l.right_panel_visible && l.right_panel_bottom_visible,
        PanelSlot::Sidebar => l.sidebar_visible,
    }
}

/// Hide a shown panel (the flag of its Layout menu entry) or show a hidden one
/// together with its parent panel. Returns the layout patch to persist.
pub(crate) fn toggle_slot(l: &mut LayoutSnapshot, slot: PanelSlot) -> Option<serde_json::Value> {
    let shown = slot_shown(l, slot);
    toggle(l, shown, slot_flags(slot))
}

/// The same for the file block; Center Bottom under it stays as it is.
pub(crate) fn toggle_file_card(l: &mut LayoutSnapshot) -> Option<serde_json::Value> {
    let shown = file_card_shown(l);
    toggle(l, shown, FILE_CARD)
}

/// The last flag is the card's own one, those before it are its parents'.
fn toggle(l: &mut LayoutSnapshot, shown: bool, flags: &[&str]) -> Option<serde_json::Value> {
    if shown {
        set_flags(l, &flags[flags.len() - 1..], false)
    } else {
        set_flags(l, flags, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout_visibility::flag_mut;

    const KEYS: [&str; 9] = [
        "main",
        "mainBottom",
        "file",
        "fileTop",
        "fileBottom",
        "right",
        "rightTop",
        "rightBottom",
        "sidebar",
    ];

    fn layout(bits: u32) -> LayoutSnapshot {
        let mut l = LayoutSnapshot::default();
        for (i, key) in KEYS.iter().enumerate() {
            *flag_mut(&mut l, key).unwrap().0 = bits & (1 << i) != 0;
        }
        l
    }

    #[test]
    fn shown_means_every_flag_of_the_slot_is_on() {
        for bits in 0..(1 << KEYS.len()) {
            for slot in PanelSlot::ALL {
                let mut l = layout(bits);
                let all_on = slot_flags(slot)
                    .iter()
                    .all(|key| *flag_mut(&mut l, key).unwrap().0);
                assert_eq!(slot_shown(&l, slot), all_on, "{slot:?} {bits:#b}");
            }
        }
    }

    #[test]
    fn the_second_click_brings_back_the_panel_the_first_click_hid() {
        for slot in PanelSlot::ALL {
            let mut l = layout(u32::MAX);
            assert!(toggle_slot(&mut l, slot).is_some());
            assert!(!slot_shown(&l, slot), "{slot:?} hidden");
            assert!(toggle_slot(&mut l, slot).is_some());
            assert!(slot_shown(&l, slot), "{slot:?} shown again");
            assert_eq!(l, layout(u32::MAX), "{slot:?} nothing else changed");
        }
    }

    #[test]
    fn showing_a_bottom_panel_also_shows_its_hidden_parent() {
        let mut l = layout(0);
        let patch = toggle_slot(&mut l, PanelSlot::RightBottom).unwrap();
        assert!(l.right_panel_visible && l.right_panel_bottom_visible);
        assert_eq!(
            patch,
            serde_json::json!({"rightPanelVisible": true, "rightPanelBottomVisible": true})
        );
    }

    #[test]
    fn the_file_block_and_the_block_under_it_hide_independently() {
        let mut l = layout(u32::MAX);
        assert_eq!(
            toggle_file_card(&mut l),
            Some(serde_json::json!({"filePanelTopVisible": false}))
        );
        assert!(slot_shown(&l, PanelSlot::CentralBottom));
        toggle_slot(&mut l, PanelSlot::CentralBottom).unwrap();
        assert!(!slot_shown(&l, PanelSlot::CentralBottom));
        // Bringing the bottom back does not bring the file block along.
        toggle_slot(&mut l, PanelSlot::CentralBottom).unwrap();
        assert!(slot_shown(&l, PanelSlot::CentralBottom) && !file_card_shown(&l));
        toggle_file_card(&mut l).unwrap();
        assert_eq!(l, layout(u32::MAX));
    }

    #[test]
    fn the_right_cards_hide_and_come_back_independently() {
        let mut l = layout(u32::MAX);
        toggle_slot(&mut l, PanelSlot::RightTop).unwrap();
        assert!(!slot_shown(&l, PanelSlot::RightTop));
        assert!(slot_shown(&l, PanelSlot::RightBottom));
        toggle_slot(&mut l, PanelSlot::RightBottom).unwrap();
        assert!(!slot_shown(&l, PanelSlot::RightBottom));
        // Bringing the bottom back does not bring the top along.
        toggle_slot(&mut l, PanelSlot::RightBottom).unwrap();
        assert!(slot_shown(&l, PanelSlot::RightBottom));
        assert!(!slot_shown(&l, PanelSlot::RightTop));
        toggle_slot(&mut l, PanelSlot::RightTop).unwrap();
        assert_eq!(l, layout(u32::MAX));
    }
}
