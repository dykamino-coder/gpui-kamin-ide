//! Объединение импортируемых данных; успех возвращается только после записи.
use super::write_json_atomic;
use std::path::Path;

fn read_store(path: &Path, optional: bool) -> std::io::Result<serde_json::Value> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if optional && error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(serde_json::json!({}));
        }
        Err(error) => return Err(error),
    };
    let value: serde_json::Value = serde_json::from_slice(&bytes)?;
    if !value.is_object() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "store must be an object",
        ));
    }
    Ok(value)
}

fn invalid_field() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid migration field")
}

/// Union массивов объектов по строковому полю-ключу: свои (`own`) выигрывают,
/// прод-only добавляются. Порядок: свои как были, затем новые из прода.
fn union_by_key(own: &mut Vec<serde_json::Value>, prod: &[serde_json::Value], key: &str) -> usize {
    let have: std::collections::HashSet<String> = own
        .iter()
        .filter_map(|s| s.get(key)?.as_str().map(str::to_string))
        .collect();
    let mut added = 0;
    for s in prod {
        if let Some(id) = s.get(key).and_then(|v| v.as_str())
            && !have.contains(id)
        {
            own.push(s.clone());
            added += 1;
        }
    }
    added
}

pub(super) fn merge_sessions_file(prod: &Path, own_path: &Path) -> std::io::Result<usize> {
    let prod_v = read_store(prod, false)?;
    let mut own_v = read_store(own_path, true)?;
    let mut added = 0;
    for field in ["projects", "sessions"] {
        let prod_arr: Vec<serde_json::Value> = prod_v
            .get(field)
            .map(|v| v.as_array().cloned().ok_or_else(invalid_field))
            .transpose()?
            .unwrap_or_default();
        if prod_arr.is_empty() {
            continue;
        }
        let own_obj = own_v.as_object_mut().ok_or_else(invalid_field)?;
        let entry = own_obj
            .entry(field)
            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
        {
            let arr = entry.as_array_mut().ok_or_else(invalid_field)?;
            // Прод-сессии приезжают ЗАКРЫТЫМИ: их PTY на этой стороне нет,
            // open=true рисовал бы мёртвые «активные» чипы.
            let mut incoming = prod_arr;
            if field == "sessions" {
                for s in &mut incoming {
                    if let Some(o) = s.as_object_mut() {
                        o.insert("open".into(), serde_json::Value::Bool(false));
                    }
                }
            }
            added += union_by_key(arr, &incoming, "id");
        }
    }
    if added > 0 {
        write_json_atomic(own_path, &own_v)?;
    }
    Ok(added)
}

pub(super) fn merge_bridge_config(prod: &Path, own_path: &Path) -> std::io::Result<usize> {
    let prod_v = read_store(prod, false)?;
    let mut own_v = read_store(own_path, true)?;
    let mut added = 0;
    // token/serverUrl — только если своих нет (не перетирать вход юзера).
    let own_token_empty = own_v
        .pointer("/config/token")
        .and_then(|v| v.as_str())
        .is_none_or(str::is_empty);
    if own_token_empty && let Some(cfg) = prod_v.get("config") {
        own_v["config"] = cfg.clone();
        added += 1;
    }
    // savedSessionsByToken: union бакетов по conversationId (свои выигрывают).
    if let Some(prod_map) = prod_v
        .get("savedSessionsByToken")
        .map(|v| v.as_object().ok_or_else(invalid_field))
        .transpose()?
    {
        if own_v.get("savedSessionsByToken").is_none() {
            own_v["savedSessionsByToken"] = serde_json::json!({});
        }
        let own_map = own_v["savedSessionsByToken"]
            .as_object_mut()
            .ok_or_else(invalid_field)?;
        for (bucket, sessions) in prod_map {
            let prod_arr = sessions.as_array().ok_or_else(invalid_field)?;
            let entry = own_map
                .entry(bucket.clone())
                .or_insert_with(|| serde_json::Value::Array(Vec::new()));
            let arr = entry.as_array_mut().ok_or_else(invalid_field)?;
            added += union_by_key(arr, prod_arr, "conversationId");
        }
    }
    // basePromptByToken: прод-значения только для отсутствующих ключей.
    if let Some(prod_bp) = prod_v
        .get("basePromptByToken")
        .map(|v| v.as_object().ok_or_else(invalid_field))
        .transpose()?
    {
        if own_v.get("basePromptByToken").is_none() {
            own_v["basePromptByToken"] = serde_json::json!({});
        }
        let own_bp = own_v["basePromptByToken"]
            .as_object_mut()
            .ok_or_else(invalid_field)?;
        for (k, v) in prod_bp {
            if !own_bp.contains_key(k) {
                own_bp.insert(k.clone(), v.clone());
                added += 1;
            }
        }
    }
    if added > 0 {
        write_json_atomic(own_path, &own_v)?;
    }
    Ok(added)
}

#[cfg(test)]
mod tests;
