//! Объединение импортируемых данных; успех возвращается только после записи.
use super::write_json_atomic;
use serde_json::Value;
use std::{io, path::Path};

type Fields = serde_json::Map<String, Value>;

fn read_store(path: &Path, optional: bool) -> io::Result<Value> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if optional && error.kind() == io::ErrorKind::NotFound => {
            return Ok(serde_json::json!({}));
        }
        Err(error) => return Err(error),
    };
    let value: Value = serde_json::from_slice(&bytes)?;
    if !value.is_object() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "store must be an object",
        ));
    }
    Ok(value)
}

fn invalid_field() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid migration field")
}

fn merge_store(
    prod: &Path,
    own_path: &Path,
    merge: fn(&mut Value, &mut Value) -> io::Result<usize>,
) -> io::Result<usize> {
    let mut source = read_store(prod, false)?;
    let mut own = read_store(own_path, true)?;
    let added = merge(&mut source, &mut own)?;
    if added > 0 {
        write_json_atomic(own_path, &own)?;
    }
    Ok(added)
}

fn array<'a>(fields: &'a mut Fields, name: &str) -> io::Result<&'a mut Vec<Value>> {
    fields
        .entry(name)
        .or_insert_with(|| Value::Array(Vec::new()))
        .as_array_mut()
        .ok_or_else(invalid_field)
}

/// Union массивов объектов по строковому полю-ключу: свои (`own`) выигрывают,
/// прод-only добавляются. Порядок: свои как были, затем новые из прода.
fn union_by_key(own: &mut Vec<Value>, prod: &[Value], key: &str) -> usize {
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

pub(super) fn merge_sessions_file(prod: &Path, own_path: &Path) -> io::Result<usize> {
    merge_store(prod, own_path, |source, own| {
        let mut added = 0;
        for field in ["projects", "sessions"] {
            let Some(value) = source.get_mut(field) else {
                continue;
            };
            let incoming = value.as_array_mut().ok_or_else(invalid_field)?;
            if incoming.is_empty() {
                continue;
            }
            // Imported sessions have no local PTY. Never show them as open.
            if field == "sessions" {
                for session in incoming.iter_mut().filter_map(Value::as_object_mut) {
                    session.insert("open".into(), Value::Bool(false));
                }
            }
            let fields = own.as_object_mut().ok_or_else(invalid_field)?;
            added += union_by_key(array(fields, field)?, incoming, "id");
        }
        Ok(added)
    })
}

/// A missing section is optional. A present but malformed one aborts the whole merge.
fn token_maps<'a>(
    source: &'a Value,
    own: &'a mut Value,
    field: &str,
) -> io::Result<Option<(&'a Fields, &'a mut Fields)>> {
    let Some(value) = source.get(field) else {
        return Ok(None);
    };
    let incoming = value.as_object().ok_or_else(invalid_field)?;
    let local = own
        .as_object_mut()
        .ok_or_else(invalid_field)?
        .entry(field)
        .or_insert_with(|| Value::Object(Fields::new()))
        .as_object_mut()
        .ok_or_else(invalid_field)?;
    Ok(Some((incoming, local)))
}

pub(super) fn merge_bridge_config(prod: &Path, own_path: &Path) -> io::Result<usize> {
    merge_store(prod, own_path, |source, own| {
        let mut added = 0;
        let empty = own
            .pointer("/config/token")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty);
        if empty && let Some(cfg) = source.get("config") {
            own["config"] = cfg.clone();
            added += 1;
        }
        if let Some((incoming, local)) = token_maps(source, own, "savedSessionsByToken")? {
            for (bucket, sessions) in incoming {
                let list = sessions.as_array().ok_or_else(invalid_field)?;
                added += union_by_key(array(local, bucket)?, list, "conversationId");
            }
        }
        if let Some((incoming, local)) = token_maps(source, own, "basePromptByToken")? {
            for (key, value) in incoming {
                if !local.contains_key(key) {
                    local.insert(key.clone(), value.clone());
                    added += 1;
                }
            }
        }
        Ok(added)
    })
}

#[cfg(test)]
mod tests;
