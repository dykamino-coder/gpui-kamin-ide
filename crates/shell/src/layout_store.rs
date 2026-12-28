//! layout.json — persist layout (семантика lib.rs layout_get/layout_set:
//! shallow-merge патчей, atomic temp+rename, дебаунс 250ms как layout-autosave).
//! Схема 1:1 kamin-model::LayoutSnapshot (rightPanelSplit НЕ пишется — как в
//! оригинале). Файл живёт в НАШЕМ data-dir рядом с данными хоста.

use std::path::PathBuf;
mod writer;
pub(crate) use writer::{flush_before, flush_now, save_patch};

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

/// Все пресеты (отсутствие файла → пусто).
pub fn load_presets() -> Vec<LayoutPreset> {
    type Stamp = Option<(std::time::SystemTime, u64)>;
    // The open menu asks on every frame: the file is read again only when changed.
    static READ: std::sync::Mutex<(Stamp, Vec<LayoutPreset>)> =
        std::sync::Mutex::new((None, Vec::new()));
    let path = presets_path();
    let stamp = std::fs::metadata(&path)
        .and_then(|meta| Ok((meta.modified()?, meta.len())))
        .ok();
    let mut read = (READ.lock()).unwrap_or_else(std::sync::PoisonError::into_inner);
    if stamp.is_none() || read.0 != stamp {
        let presets = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok());
        *read = (stamp, presets.unwrap_or_default());
    }
    read.1.clone()
}

/// Перезапись файла пресетов (atomic temp+rename).
pub fn save_presets(presets: &[LayoutPreset]) {
    let path = presets_path();
    let damaged = std::fs::read(&path)
        .is_ok_and(|body| serde_json::from_slice::<Vec<LayoutPreset>>(&body).is_err());
    if damaged && let Err(error) = crate::atomic_file::set_aside(&path) {
        eprintln!("[layout] presets {}: {error}", path.display());
        return;
    }
    let result = serde_json::to_vec_pretty(presets)
        .map_err(std::io::Error::from)
        .and_then(|body| crate::atomic_file::replace(&path, &body));
    if let Err(error) = result {
        eprintln!("[layout] presets {}: {error}", path.display());
    }
}

/// Список строк из layout.json по ключу вне схемы LayoutSnapshot
/// (переживает merge_shallow): treeExpanded, sessionOrder.
pub fn load_string_list(key: &str) -> Vec<String> {
    std::fs::read_to_string(layout_path())
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| {
            v.get(key).and_then(|a| {
                a.as_array().map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
            })
        })
        .unwrap_or_default()
}

/// Раскрытые пути дерева.
pub fn load_tree_expanded() -> Vec<String> {
    load_string_list("treeExpanded")
}

/// Произвольный вне-схемный ключ layout.json как JSON (activityModel).
pub fn load_raw_key(key: &str) -> Option<Value> {
    std::fs::read_to_string(layout_path())
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get(key).cloned())
}

/// Валидный starred preset, если он есть.
pub(crate) fn load_default_preset() -> Option<LayoutSnapshot> {
    load_presets()
        .into_iter()
        .filter(|preset| preset.default)
        .find_map(|preset| serde_json::from_value(preset.snapshot).ok())
        .map(LayoutSnapshot::chosen)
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
    let stored = std::fs::read_to_string(layout_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<LayoutSnapshot>(&raw).ok())
        .map(|stored| {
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
