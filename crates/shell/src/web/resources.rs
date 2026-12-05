//! Локальные ресурсы: разрешение принадлежит активному владельцу, canonical path проверяется до чтения.
use std::path::{Path, PathBuf};

pub(super) fn decode(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let pair = bytes.get(i + 1..i + 3)?;
            let hex = std::str::from_utf8(pair).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let value = String::from_utf8(out).ok()?;
    (!value.contains('\0')).then_some(value)
}
fn confined(path: &str, roots: &[String]) -> Option<PathBuf> {
    let path = Path::new(path).canonicalize().ok()?;
    (path.is_file()
        && roots
            .iter()
            .filter_map(|r| Path::new(r).canonicalize().ok())
            .any(|r| path.starts_with(r)))
    .then_some(path)
}
pub(super) fn load(owner: &str, encoded: &str) -> Option<(&'static str, Vec<u8>)> {
    if !crate::host::webview_owner::active(owner) {
        return None;
    }
    let decoded = decode(encoded)?;
    #[cfg(windows)]
    let decoded = decoded
        .strip_prefix('/')
        .filter(|v| v.as_bytes().get(1) == Some(&b':'))
        .unwrap_or(&decoded);
    let path = confined(&decoded, &crate::host::webview_page::roots(owner))?;
    let mime = match path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "js" | "mjs" => "application/javascript",
        "css" => "text/css",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "html" | "htm" => "text/html",
        "wasm" => "application/wasm",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    };
    let bytes = std::fs::read(&path).ok()?;
    if !crate::host::webview_owner::active(owner)
        || confined(
            &path.to_string_lossy(),
            &crate::host::webview_page::roots(owner),
        )
        .is_none()
    {
        return None;
    }
    Some((mime, bytes))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn host_audit_public_options_wire_updates_resource_access_without_html() {
        let _serial = crate::host::view_resolution::serial_test();
        let (tx, _rx) = smol::channel::unbounded();
        crate::host::ws_events::dispatch(&tx, "kamin:workspace:changed", &serde_json::Value::Null);
        // Same payload asserted at the public TS setter boundary.
        let mut wire: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../src/exthost/api/webview-options-wire.json"
        ))
        .unwrap();
        let dir = std::env::temp_dir().join(format!("kamin-options-wire-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("allowed.txt");
        std::fs::write(&file, b"allowed").unwrap();
        wire["localResourceRoots"] = serde_json::json!([dir.to_string_lossy()]);
        crate::host::ws_events::dispatch(&tx, "kamin:webviewView:options", &wire);
        let owner = crate::host::webview_owner::key(wire["id"].as_str().unwrap());
        assert_eq!(load(&owner, &file.to_string_lossy()).unwrap().1, b"allowed");
        wire["localResourceRoots"] = serde_json::json!([]);
        crate::host::ws_events::dispatch(&tx, "kamin:webviewView:options", &wire);
        assert!(load(&owner, &file.to_string_lossy()).is_none());
        crate::host::webview_page::forget(&owner);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn host_audit_resource_grant_is_live_and_confined() {
        let dir = std::env::temp_dir().join(format!("kamin-resource-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("root")).unwrap();
        std::fs::write(dir.join("root/a.css"), b"body{}").unwrap();
        std::fs::write(dir.join("secret.css"), b"private").unwrap();
        let id = "audit-resource-grant";
        let root = dir.join("root").to_string_lossy().to_string();
        crate::host::webview_page::grant(id, vec![root]);
        let allowed = dir.join("root/a.css").to_string_lossy().to_string();
        assert_eq!(load(id, &allowed).unwrap().0, "text/css");
        assert!(load(id, &dir.join("root/../secret.css").to_string_lossy()).is_none());
        crate::host::webview_page::grant(id, vec![]);
        assert!(load(id, &allowed).is_none());
        crate::host::webview_page::forget(id);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn host_audit_resource_request_keeps_original_owner() {
    let _serial = crate::host::view_resolution::serial_test();
    let id = "host-audit-resource-owner-replacement";
    let old = serde_json::json!(["editor", "old", "1", id, true]).to_string();
    let new = serde_json::json!(["editor", "new", "2", id, true]).to_string();
    let dir = std::env::temp_dir().join(format!("kamin-resource-owner-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("new.txt");
    std::fs::write(&file, b"new-owner").unwrap();
    let root = dir.to_string_lossy().into_owned();
    assert!(crate::host::webview_page::register_editor(id, &old));
    crate::host::webview_page::grant(&old, vec![root.clone()]);
    assert!(crate::host::webview_page::register_editor(id, &new));
    crate::host::webview_page::grant(&new, vec![root]);
    assert!(load(&old, &file.to_string_lossy()).is_none());
    assert_eq!(load(&new, &file.to_string_lossy()).unwrap().1, b"new-owner");
    crate::host::webview_page::forget(&old);
    crate::host::webview_page::forget(&new);
    std::fs::remove_dir_all(dir).unwrap();
}
