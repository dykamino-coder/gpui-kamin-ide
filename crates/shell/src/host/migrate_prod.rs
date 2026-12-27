//! Миграция host-сессий/проектов/layout и Bridge metadata/config из
//! %APPDATA%/studio.dykamino.kaminide. Прод только читается; свои записи выигрывают.
//!
//! Новее prod-merge.json → повтор миграции при boot. Чаты хранятся на сервере;
//! мигрируются только их списки/метаданные и общий token/serverUrl.

use std::path::{Path, PathBuf};
mod dedup;
mod merge;
use dedup::dedup_sessions_store;
use merge::{merge_bridge_config, merge_sessions_file};

fn prod_dir() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if crate::native_acceptance::config::Config::from_env().no_host {
        return None;
    }
    let appdata = crate::environment::var("APPDATA").ok()?;
    let p = PathBuf::from(appdata).join("studio.dykamino.kaminide");
    p.exists().then_some(p)
}

fn read_json(p: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()
}

fn write_json_atomic(p: &Path, v: &serde_json::Value) -> std::io::Result<()> {
    crate::atomic_file::replace(p, &serde_json::to_vec_pretty(v)?)
}

fn mtime_ms(p: &Path) -> u64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Разовый (пер-изменение прода) мерж на буте, ДО старта kamin-host —
/// host и расширение читают сторы один раз при подъёме.
pub fn run() {
    let Some(prod) = prod_dir() else { return };
    let (data, _) = crate::host::paths::data_dirs();
    let marker_path = data.join("prod-merge.json");
    let marker = read_json(&marker_path).unwrap_or_else(|| serde_json::json!({}));

    let jobs: [(&str, PathBuf, PathBuf); 2] = [
        (
            "sessions",
            prod.join("sessions.json"),
            data.join("sessions.json"),
        ),
        (
            "bridgeConfig",
            prod.join("globalStorage")
                .join("dykamino-studio.claude-bridge")
                .join("open-claude-bridge-config.json"),
            data.join("globalStorage")
                .join("dykamino-studio.claude-bridge")
                .join("open-claude-bridge-config.json"),
        ),
    ];
    let mut new_marker = marker.clone();
    for (name, prod_file, own_file) in jobs {
        if !prod_file.exists() {
            continue;
        }
        let mt = mtime_ms(&prod_file);
        let seen = marker.get(name).and_then(|v| v.as_u64()).unwrap_or(0);
        if mt <= seen {
            continue; // прод не менялся с прошлого мержа
        }
        let result = match name {
            "sessions" => merge_sessions_file(&prod_file, &own_file),
            _ => merge_bridge_config(&prod_file, &own_file),
        };
        let added = match result {
            Ok(added) => added,
            Err(error) => {
                eprintln!("[migrate] {name}: {}: {error}", own_file.display());
                continue;
            }
        };
        if added > 0 {
            eprintln!("[migrate] {name}: подтянуто {added} записей из прод-KaminIDE");
        }
        new_marker[name] = serde_json::json!(mt);
    }
    if new_marker != marker
        && let Err(error) = write_json_atomic(&marker_path, &new_marker)
    {
        eprintln!("[migrate] checkpoint {}: {error}", marker_path.display());
    }
    // Самолечащий дедуп СВОЕГО стора — безусловно (первый мерж без него уже
    // успел задвоить проекты по разным id).
    let own_sessions = data.join("sessions.json");
    if let Some(mut own_v) = read_json(&own_sessions)
        && dedup_sessions_store(&mut own_v)
    {
        match write_json_atomic(&own_sessions, &own_v) {
            Ok(()) => eprintln!("[migrate] sessions: дубли схлопнуты (folderPath/conversationId)"),
            Err(error) => eprintln!("[migrate] dedup {}: {error}", own_sessions.display()),
        }
    }
}
