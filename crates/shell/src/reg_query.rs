//! Values of the Windows registry, read through `reg query`.

/// Read one string value from a registry key, or `None`.
pub(crate) fn text(hk_key: &str, name: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = Command::new("reg")
        .args(["query", hk_key, "/v", name])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    // A `/v <name>` query prints `    <name>    REG_SZ    <data>` (data may hold
    // spaces). Match either plain or expandable string types.
    for line in text.lines() {
        for ty in ["REG_EXPAND_SZ", "REG_SZ"] {
            if let Some(pos) = line.find(ty) {
                let val = line[pos + ty.len()..].trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}
