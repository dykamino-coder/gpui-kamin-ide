//! Приклеенный payload: [exe][tar.zst][len:u64 LE][b"KMNSETUP"].
//! Футер в конце файла — exe читает сам себя, внешних файлов нет.

use anyhow::{Context, Result, bail};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use crate::publish::Install;

const MAGIC: &[u8; 8] = b"KMNSETUP";

/// Распаковка на месте, временное место только для текущего файла.
pub fn unpack_to(
    old: &crate::retired::Receipt,
    legacy: bool,
    version: &str,
    mut register: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    let exe = std::env::current_exe().context("current_exe")?;
    let mut f = std::fs::File::open(&exe).context("open self")?;
    let total = f.metadata()?.len();
    if total < 16 {
        bail!("no payload footer");
    }
    f.seek(SeekFrom::End(-16))?;
    let mut footer = [0u8; 16];
    f.read_exact(&mut footer)?;
    if &footer[8..16] != MAGIC {
        bail!("payload magic missing — exe built without append step");
    }
    let len = u64::from_le_bytes(footer[..8].try_into().unwrap());
    if len == 0 || len > total - 16 {
        bail!("payload length {len} out of range (file {total})");
    }
    f.seek(SeekFrom::Start(total - 16 - len))?;
    let payload = f.take(len);

    let zst = zstd::stream::read::Decoder::new(payload)?;
    let mut archive = tar::Archive::new(zst);
    let mut entries = archive.entries()?;
    let first = entries.next().context("Missing package index")??;
    anyhow::ensure!(
        first.path()?.as_ref() == Path::new(".kamin-payload.json"),
        "Invalid package index"
    );
    let mut names: Vec<std::path::PathBuf> = serde_json::from_reader(first)?;
    names.push("version.txt".into());
    let count = names.len();
    let mut install = Install::begin(old, names, legacy, &mut register)?;
    for (idx, entry) in entries.enumerate() {
        let entry = entry?;
        anyhow::ensure!(
            entry.header().entry_type().is_file(),
            "Unsupported payload entry"
        );
        let name = entry.path()?.into_owned();
        install.put(&name, entry)?;
        crate::ui::set_progress((15 + 70 * idx / count) as u8);
    }
    install.put(Path::new("version.txt"), version.as_bytes())?;
    install.finish(register)
}
