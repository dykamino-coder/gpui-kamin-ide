//! Атомарная замена локальных JSON-файлов: ошибка не скрывается от владельца.
use std::{fs, io, io::Write as _, path::Path};

pub(crate) fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    through_temporary(path, |tmp| write_through(tmp, bytes))
}

/// Как `replace`, но не ждёт диск: отключение питания может оставить файл
/// пустым. Для того, что пишется десятками при закрытии и чего не жаль.
pub(crate) fn replace_without_waiting(path: &Path, bytes: &[u8]) -> io::Result<()> {
    through_temporary(path, |tmp| {
        if let Some(parent) = tmp.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(tmp, bytes)
    })
}

fn through_temporary(path: &Path, write: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    let mut tmp = path.as_os_str().to_os_string();
    tmp.push(format!(".tmp.{}", std::process::id()));
    let tmp = std::path::PathBuf::from(tmp);
    let result = write(&tmp).and_then(|()| fs::rename(&tmp, path));
    if result.is_err() {
        // Ошибка очистки не должна подменять исходную ошибку записи/rename.
        let _ = fs::remove_file(tmp);
    }
    result
}

/// Содержимое раньше имени: иначе после отключения питания на месте файла
/// остаётся пустой.
fn write_through(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = crate::disk::open(path)?;
    file.set_len(0)?;
    file.write_all(bytes)?;
    crate::disk::flush(path, &file)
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
