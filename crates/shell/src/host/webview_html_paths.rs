//! Where the form state of a view lives, and the end of the stored pages.
use super::Pages;
use std::path::{Path, PathBuf};

pub(crate) fn state_path(root: &Path, id: &str) -> PathBuf {
    let encoded: String = id.bytes().map(|b| format!("{b:02x}")).collect();
    encoded
        .as_bytes()
        .chunks(100)
        .fold(root.join("webview-state-v1"), |path, part| {
            path.join(std::str::from_utf8(part).unwrap())
        })
        .join("snapshot.json")
}

/// Versions up to 1.1.5 kept every page for the next start. Nothing reads them.
pub(in crate::host) fn drop_stored_pages(data: &Path, cache: &Path) {
    let pages = ["", "-v2", "-v3", "-v4"].map(|v| cache.join(format!("webview-html{v}")));
    let claims = ["owner", "views"].map(|c| data.join(format!("webview-html-legacy-{c}.json")));
    let removed = pages.iter().map(|dir| (dir, std::fs::remove_dir_all(dir)));
    for (path, result) in removed.chain(claims.iter().map(|f| (f, std::fs::remove_file(f)))) {
        if let Err(error) = result
            && error.kind() != std::io::ErrorKind::NotFound
        {
            crate::web::startup_log(format!("[wv:stored-pages] {}: {error}", path.display()));
        }
    }
}

impl Pages {
    pub(super) fn delete_state(&self, id: &str) -> Result<(), String> {
        let path = state_path(&self.root, id);
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("forget {}: {e}", path.display())),
        }
        let mut parent = path.parent();
        while let Some(dir) = parent {
            if dir == self.root || std::fs::remove_dir(dir).is_err() {
                break;
            }
            parent = dir.parent();
        }
        Ok(())
    }
}
