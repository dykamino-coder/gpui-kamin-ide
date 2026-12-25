//! Атомарная замена локальных JSON-файлов: ошибка не скрывается от владельца.
use std::{fs, io, io::Write as _, path::Path};

pub(crate) fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut tmp = path.as_os_str().to_os_string();
    tmp.push(format!(".tmp.{}", std::process::id()));
    let tmp = std::path::PathBuf::from(tmp);
    let result = write_through(&tmp, bytes).and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        // Ошибка очистки не должна подменять исходную ошибку записи/rename.
        let _ = fs::remove_file(tmp);
    }
    result
}

/// Содержимое раньше имени: иначе после отключения питания на месте файла
/// остаётся пустой.
fn write_through(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Отложить нечитаемый файл в сторону, чтобы новый его не стёр.
pub(crate) fn set_aside(path: &Path) -> io::Result<()> {
    let mut aside = path.as_os_str().to_os_string();
    aside.push(".damaged");
    fs::rename(path, aside)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_existing_file_and_reports_failed_replacement() {
        let dir = crate::test_temp::dir("atomic-file");
        let path = dir.join("nested/config.json");
        replace(&path, b"old").unwrap();
        replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let blocked = dir.join("blocked.json");
        fs::create_dir(&blocked).unwrap();
        fs::write(blocked.join("keep"), b"old").unwrap();
        assert!(replace(&blocked, b"new").is_err());
        assert_eq!(fs::read(blocked.join("keep")).unwrap(), b"old");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        assert!(replace(&path.join("child"), b"new").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }
}
