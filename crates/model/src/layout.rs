//! LayoutSnapshot — схема layout.json 1:1 (plan/50 §4, сверено с реальным файлом).
//! ⚠ rightPanelSplit НАМЕРЕННО отсутствует: тип в kamin-ide его объявляет,
//! но capture/apply не пишут — в layout.json его нет (воспроизводим как есть).
//! Патчи — shallow-merge на уровне JSON (merge_shallow), не типизированные.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct ActivitySlot {
    pub pinned: Vec<String>,
    pub active: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LayoutSnapshot {
    /// The look whose proportions the sizes of the panels follow; none in a
    /// layout saved before the look had a number.
    #[serde(default = "no_look")]
    pub look: u32,
    pub sidebar_visible: bool,
    pub sidebar_width_px: f64,
    /// Viewport in logical pixels at the last explicit panel resize.
    /// Write null too: a shallow save must clear a retired reference width.
    pub panel_viewport_width_px: Option<f64>,
    pub file_panel_visible: bool,
    /// The file block, the top card of its column. Like the right top card, it
    /// is shown for a layout.json without the key.
    pub file_panel_top_visible: bool,
    /// "files" | "web"
    pub file_panel_mode: String,
    pub file_panel_width_ratio: f64,
    pub file_panel_bottom_visible: bool,
    pub file_panel_bottom_height_ratio: f64,
    pub right_panel_visible: bool,
    /// The right column's top card. Older layout.json files have no such key:
    /// the struct-level `default` keeps the card shown for them.
    pub right_panel_top_visible: bool,
    pub right_panel_width_px: f64,
    pub right_panel_bottom_visible: bool,
    pub main_visible: bool,
    pub main_bottom_visible: bool,
    pub main_split: f64,
    /// Только в глобальном layout.json (пер-сессионный снапшот его не содержит)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme_choice: Option<String>,
    pub activity_sidebar: ActivitySlot,
    pub activity_right_top: ActivitySlot,
    pub activity_right_bottom: ActivitySlot,
    pub activity_central_top: ActivitySlot,
    pub activity_central_bottom: ActivitySlot,
    pub activity_main: ActivitySlot,
    pub activity_main_bottom: ActivitySlot,
}

/// The present look.
const LOOK: u32 = 1;

fn no_look() -> u32 {
    0
}

impl LayoutSnapshot {
    /// Before look 1 the four factory sizes were different. There is no
    /// marker for a drag, so only an exact old default follows the new one.
    pub fn in_this_look(mut self) -> Self {
        if self.look >= LOOK {
            return self;
        }
        let fresh = Self::default();
        if self.sidebar_width_px == 241.0 {
            self.sidebar_width_px = fresh.sidebar_width_px;
        }
        if self.right_panel_width_px == 415.0 {
            self.right_panel_width_px = fresh.right_panel_width_px;
        }
        if self.file_panel_width_ratio == 0.478 {
            self.file_panel_width_ratio = fresh.file_panel_width_ratio;
        }
        if self.file_panel_bottom_height_ratio == 0.449 {
            self.file_panel_bottom_height_ratio = fresh.file_panel_bottom_height_ratio;
        }
        self.panel_viewport_width_px = None;
        self.look = LOOK;
        self
    }
}

impl Default for LayoutSnapshot {
    fn default() -> Self {
        // DEFAULT_LAYOUT_SNAPSHOT — ДОСЛОВНО из src/config/default-layout.ts
        // (заводской вид свежей установки; слабее stored layout и user-пресета).
        fn slot(pinned: &[&str], active: Option<&str>) -> ActivitySlot {
            ActivitySlot {
                pinned: pinned.iter().map(|s| s.to_string()).collect(),
                active: active.map(String::from),
            }
        }
        Self {
            look: LOOK,
            sidebar_visible: true,
            sidebar_width_px: 290.0,
            panel_viewport_width_px: None,
            file_panel_visible: true,
            file_panel_top_visible: true,
            file_panel_mode: "files".into(),
            file_panel_width_ratio: 0.438,
            file_panel_bottom_visible: true,
            file_panel_bottom_height_ratio: 0.332,
            right_panel_visible: true,
            right_panel_top_visible: true,
            right_panel_width_px: 308.0,
            right_panel_bottom_visible: true,
            main_visible: true,
            main_bottom_visible: false,
            main_split: 0.66,
            theme_choice: None,
            activity_sidebar: slot(&["projects"], Some("projects")),
            activity_right_top: slot(&["tree"], Some("tree")),
            activity_right_bottom: slot(
                &[
                    "claudeBridgePlan",
                    "claudeBridgeTodos",
                    "claudeBridgeAgents",
                ],
                Some("claudeBridgePlan"),
            ),
            activity_central_top: slot(&[], None),
            activity_central_bottom: slot(&["claudeBridgeConsole"], Some("claudeBridgeConsole")),
            activity_main: slot(&["claudeBridge"], Some("claudeBridge")),
            activity_main_bottom: slot(&[], None),
        }
    }
}

/// Shallow-merge патча в JSON-объект (семантика layout_set в lib.rs Tauri).
pub fn merge_shallow(base: &mut Value, patch: &Value) {
    let (Value::Object(base), Value::Object(patch)) = (base, patch) else {
        return;
    };
    for (k, v) in patch {
        base.insert(k.clone(), v.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn real_layout_json_roundtrip() {
        // Форма снята с живого %APPDATA%/studio.dykamino.kaminide/layout.json
        let raw = json!({
            "sidebarVisible": true, "sidebarWidthPx": 200,
            "filePanelVisible": true, "filePanelMode": "files",
            "filePanelWidthRatio": 0.6, "filePanelBottomVisible": true,
            "filePanelBottomHeightRatio": 0.3079710144927536,
            "rightPanelVisible": true, "rightPanelWidthPx": 363,
            "rightPanelBottomVisible": true, "mainVisible": true,
            "mainBottomVisible": true, "mainSplit": 0.6643545279383428,
            "themeChoice": "dark",
            "activitySidebar": {"pinned": ["projects","extensions"], "active": "projects"},
            "activityRightTop": {"pinned": ["tree"], "active": "tree"},
            "activityRightBottom": {"pinned": [], "active": null},
            "activityCentralTop": {"pinned": [], "active": null},
            "activityCentralBottom": {"pinned": ["terminal"], "active": "terminal"},
            "activityMain": {"pinned": ["claudeBridge"], "active": "claudeBridge"},
            "activityMainBottom": {"pinned": [], "active": null}
        });
        let snap: LayoutSnapshot = serde_json::from_value(raw).unwrap();
        assert_eq!(snap.sidebar_width_px, 200.0);
        assert_eq!(snap.activity_main.active.as_deref(), Some("claudeBridge"));
        // Сериализация не добавляет rightPanelSplit
        let out = serde_json::to_value(&snap).unwrap();
        assert!(out.get("rightPanelSplit").is_none());
        assert_eq!(out.get("themeChoice"), Some(&json!("dark")));
    }

    #[test]
    fn a_layout_without_the_top_card_keys_keeps_the_top_cards_shown() {
        let legacy: LayoutSnapshot =
            serde_json::from_value(json!({"rightPanelVisible": true})).unwrap();
        assert!(legacy.right_panel_top_visible && legacy.file_panel_top_visible);
        let hidden: LayoutSnapshot =
            serde_json::from_value(json!({"rightPanelTopVisible": false})).unwrap();
        assert!(!hidden.right_panel_top_visible);
        let out = serde_json::to_value(&hidden).unwrap();
        assert_eq!(out.get("rightPanelTopVisible"), Some(&json!(false)));
    }

    #[test]
    fn a_layout_of_an_earlier_look_takes_the_new_sizes_once() {
        let saved = json!({"rightPanelWidthPx": 415, "sidebarWidthPx": 219,
            "panelViewportWidthPx": 1600.0, "rightPanelBottomVisible": false});
        let old: LayoutSnapshot = serde_json::from_value(saved).unwrap();
        let mut new = old.in_this_look();
        let fresh = LayoutSnapshot::default();
        assert_eq!(new.right_panel_width_px, fresh.right_panel_width_px);
        assert_eq!(new.sidebar_width_px, 219.0);
        assert!(new.panel_viewport_width_px.is_none() && !new.right_panel_bottom_visible);
        // From then on the sizes are the person's.
        new.right_panel_width_px = 500.0;
        let read: LayoutSnapshot =
            serde_json::from_value(serde_json::to_value(&new).unwrap()).unwrap();
        assert_eq!(read.in_this_look().right_panel_width_px, 500.0);
    }

    #[test]
    fn only_old_defaults_follow_the_new_look() {
        let old: LayoutSnapshot = serde_json::from_value(json!({
            "sidebarWidthPx": 241, "rightPanelWidthPx": 415,
            "filePanelWidthRatio": 0.478, "filePanelBottomHeightRatio": 0.449
        }))
        .unwrap();
        assert_eq!(old.in_this_look(), LayoutSnapshot::default());
        let picked = LayoutSnapshot {
            sidebar_width_px: 241.0,
            panel_viewport_width_px: Some(1600.0),
            ..LayoutSnapshot::default()
        };
        assert_eq!(picked.clone().in_this_look(), picked);
    }

    #[test]
    fn shallow_merge_replaces_whole_keys() {
        let mut base = json!({"a": 1, "slot": {"pinned": ["x"], "active": "x"}});
        merge_shallow(
            &mut base,
            &json!({"slot": {"pinned": [], "active": null}, "b": 2}),
        );
        assert_eq!(base["a"], 1);
        assert_eq!(base["b"], 2);
        // shallow: вложенный объект замещается целиком, не мёржится
        assert_eq!(base["slot"], json!({"pinned": [], "active": null}));
    }
}
