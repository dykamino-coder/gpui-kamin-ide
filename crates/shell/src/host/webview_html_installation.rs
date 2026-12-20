//! Stable installation identity, shared with the extension loader; I/O runs only on workers.
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;

pub(super) fn identity(root: &Path) -> Result<String, String> {
    fn files(root: &Path, dir: &Path, paths: &mut Vec<String>) -> Result<(), String> {
        for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            let kind = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if kind.is_symlink() {
                return Err(format!("installation contains symlink: {}", path.display()));
            }
            if kind.is_dir() {
                files(root, &path, paths)?;
            } else if kind.is_file() {
                let relative = path.strip_prefix(root).map_err(|e| e.to_string())?;
                paths.push(
                    relative
                        .to_str()
                        .ok_or("non UTF-8 installation path")?
                        .replace('\\', "/"),
                );
            } else {
                return Err(format!(
                    "unsupported installation entry: {}",
                    path.display()
                ));
            }
        }
        Ok(())
    }
    if std::fs::symlink_metadata(root)
        .map_err(|e| e.to_string())?
        .is_symlink()
    {
        return Err("installation root is a symlink".into());
    }
    let mut paths = Vec::new();
    files(root, root, &mut paths)?;
    paths.sort();
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    for relative in paths {
        hash.update((relative.len() as u64).to_le_bytes());
        hash.update(relative.as_bytes());
        let mut file = std::fs::File::open(root.join(&relative)).map_err(|e| e.to_string())?;
        let length = file.metadata().map_err(|e| e.to_string())?.len();
        hash.update(length.to_le_bytes());
        let mut read = 0_u64;
        loop {
            let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
            if count == 0 {
                break;
            }
            read += count as u64;
            hash.update(&buffer[..count]);
        }
        if read != length {
            return Err("installation changed while fingerprinting".into());
        }
    }
    Ok(format!("{:x}", hash.finalize()))
}
