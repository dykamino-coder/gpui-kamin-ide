//! layout.json — persist layout (семантика lib.rs layout_get/layout_set:
//! shallow-merge патчей, atomic temp+rename, дебаунс 250ms как layout-autosave).
//! Схема 1:1 kamin-model::LayoutSnapshot (rightPanelSplit НЕ пишется — как в
//! оригинале). Файл живёт в НАШЕМ data-dir рядом с данными хоста.

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use crate::file_writer::{self, Change, Keep};
use kamin_model::LayoutSnapshot;
use serde_json::Value;

fn layout_path() -> PathBuf {
    crate::host_link::data_dirs().0.join("layout.json")
}

fn presets_path() -> PathBuf {
    crate::host_link::data_dirs().0.join("layout-presets.json")
}

/// Именованный пресет: имя + полный снапшот layout + default-on-startup.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct LayoutPreset {
    pub name: String,
    pub snapshot: Value,
    #[serde(default)]
    pub default: bool,
}

/// Layout presets and `layout.json` as the program last knew them. They are
/// read once: a handler that asks for them, or a menu on every frame, never
/// waits for the disk, and sees what was saved before it reached the file.
static PRESETS: Mutex<Option<Vec<LayoutPreset>>> = Mutex::new(None);
static LAYOUT: Mutex<Option<Value>> = Mutex::new(None);

/// Все пресеты (отсутствие файла → пусто).
pub fn load_presets() -> Vec<LayoutPreset> {
    let mut known = PRESETS.lock().unwrap_or_else(PoisonError::into_inner);
    known
        .get_or_insert_with(|| {
            std::fs::read(presets_path())
                .ok()
                .and_then(|body| serde_json::from_slice(&body).ok())
                .unwrap_or_default()
        })
        .clone()
}

pub fn save_presets(presets: &[LayoutPreset]) {
    let body = match serde_json::to_vec_pretty(presets) {
        Ok(body) => body,
        Err(error) => return eprintln!("[layout] presets: {error}"),
    };
    *PRESETS.lock().unwrap_or_else(PoisonError::into_inner) = Some(presets.to_vec());
    let readable = |old: &[u8]| serde_json::from_slice::<Vec<LayoutPreset>>(old).is_ok();
    let change = Change::Replace { body, readable };
    file_writer::queue(presets_path(), change, Keep::UntilWritten);
}

fn with_layout<T>(read: impl FnOnce(&mut Value) -> T) -> T {
    let mut known = LAYOUT.lock().unwrap_or_else(PoisonError::into_inner);
    read(known.get_or_insert_with(on_disk))
}

/// `layout.json` as it is now, for who comes before the program may rely on it.
pub(crate) fn on_disk() -> Value {
    std::fs::read(layout_path())
        .ok()
        .and_then(|body| serde_json::from_slice(&body).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}))
}

/// Add these keys to `layout.json`; its other keys stay.
pub(crate) fn save_patch(patch: Value) {
    with_layout(|layout| kamin_model::merge_shallow(layout, &patch));
    file_writer::queue(layout_path(), Change::Merge(patch), Keep::UntilWritten);
}

/// Список строк из layout.json по ключу вне схемы LayoutSnapshot
/// (переживает merge_shallow): treeExpanded, sessionOrder.
pub fn load_string_list(key: &str) -> Vec<String> {
    let strings = |list: Vec<Value>| {
        list.iter()
            .filter_map(|x| x.as_str().map(String::from))
            .collect()
    };
    match load_raw_key(key) {
        Some(Value::Array(list)) => strings(list),
        _ => Vec::new(),
    }
}

/// Раскрытые пути дерева.
pub fn load_tree_expanded() -> Vec<String> {
    load_string_list("treeExpanded")
}

/// Произвольный вне-схемный ключ layout.json как JSON (activityModel).
pub fn load_raw_key(key: &str) -> Option<Value> {
    with_layout(|layout| layout.get(key).cloned())
}

/// Валидный starred preset, если он есть.
pub(crate) fn load_default_preset() -> Option<LayoutSnapshot> {
    load_presets()
        .into_iter()
        .filter(|preset| preset.default)
        .find_map(|preset| serde_json::from_value(preset.snapshot).ok())
        .map(LayoutSnapshot::in_this_look)
}

/// Preserve the keys outside LayoutSnapshot when applying an older preset.
pub(crate) fn preset_patch(mut patch: Value) -> Option<(LayoutSnapshot, Value)> {
    let saved: LayoutSnapshot = serde_json::from_value(patch.clone()).ok()?;
    let layout = saved.in_this_look();
    kamin_model::merge_shallow(&mut patch, &serde_json::to_value(&layout).ok()?);
    Some((layout, patch))
}

/// Единый startup-приоритет: выбор пользователя сильнее состояния сессии,
/// затем идёт последнее локальное состояние и только потом factory default.
pub(crate) fn select_startup_layout(
    default_preset: Option<LayoutSnapshot>,
    session: Option<LayoutSnapshot>,
    stored: Option<LayoutSnapshot>,
) -> LayoutSnapshot {
    default_preset.or(session).or(stored).unwrap_or_default()
}

/// Предварительная загрузка до прихода session snapshot.
pub fn load() -> LayoutSnapshot {
    let stored = with_layout(|layout| match layout.as_object() {
        Some(keys) if !keys.is_empty() => serde_json::from_value(layout.clone()).ok(),
        _ => None,
    })
    .map(|stored: LayoutSnapshot| {
        let look = stored.look;
        let layout = stored.in_this_look();
        if layout.look != look
            && let Ok(whole) = serde_json::to_value(&layout)
        {
            save_patch(whole);
        }
        layout
    });
    select_startup_layout(load_default_preset(), None, stored)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Written by the 1.1.12 serializer for a synthetic profile.
    const OLD: &str = include_str!("../../model/tests/fixtures/layout-1.1.12.json");

    #[test]
    fn two_saves_keep_custom_sizes_and_clear_the_old_reference() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("layout.json");
        std::fs::write(&file, OLD).unwrap();
        for _ in 0..2 {
            let loaded: LayoutSnapshot =
                serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
            let patch = serde_json::to_value(loaded.in_this_look()).unwrap();
            file_writer::queue(file.clone(), Change::Merge(patch), Keep::UntilWritten);
            assert!(file_writer::flush_now());
            let disk: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
            assert_eq!(disk["sidebarWidthPx"], 469.0);
            assert_eq!(disk["rightPanelWidthPx"], 641.0);
            assert_eq!(disk["filePanelWidthRatio"], 0.61);
            assert_eq!(disk["filePanelBottomHeightRatio"], 0.71);
            assert!(disk["panelViewportWidthPx"].is_null());
            assert_eq!(disk["treeExpanded"][0], "one");
            assert_eq!(disk["sessionOrder"][0], "xyz");
        }
    }

    #[test]
    fn preset_and_session_take_the_same_sizes() {
        let mut saved: Value = serde_json::from_str(OLD).unwrap();
        saved["rightPanelWidthPx"] = 415.into();
        let session = serde_json::from_value::<LayoutSnapshot>(saved.clone())
            .unwrap()
            .in_this_look();
        let (layout, patch) = preset_patch(saved).unwrap();
        assert_eq!(layout, session);
        assert_eq!(
            patch["rightPanelWidthPx"],
            LayoutSnapshot::default().right_panel_width_px
        );
        assert_eq!(patch["sidebarWidthPx"], 469.0);
        assert!(patch["panelViewportWidthPx"].is_null());
        assert_eq!(patch["sessionOrder"][0], "xyz");
    }

    fn marked(width: f64) -> LayoutSnapshot {
        LayoutSnapshot {
            sidebar_width_px: width,
            ..LayoutSnapshot::default()
        }
    }

    #[test]
    fn default_preset_wins_on_startup() {
        let selected = select_startup_layout(
            Some(marked(101.0)),
            Some(marked(202.0)),
            Some(marked(303.0)),
        );
        assert_eq!(selected.sidebar_width_px, 101.0);
    }

    #[test]
    fn session_then_stored_then_factory_are_fallbacks() {
        assert_eq!(
            select_startup_layout(None, Some(marked(202.0)), Some(marked(303.0))).sidebar_width_px,
            202.0
        );
        assert_eq!(
            select_startup_layout(None, None, Some(marked(303.0))).sidebar_width_px,
            303.0
        );
        assert_eq!(
            select_startup_layout(None, None, None).sidebar_width_px,
            LayoutSnapshot::default().sidebar_width_px
        );
    }
}
