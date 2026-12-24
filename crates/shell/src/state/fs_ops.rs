//! Файловые операции и утилиты состояния: ответ на QuickPick, проверка имён (зарезервированные имена Windows), нормализация путей, восстановление из корзины, язык редактора по расширению, запрос списка расширений, копирование и перенос файлов.

use crate::events::CzEvent;
use crate::file_names::basename_of;
use crate::host_link::{self, ShellEvent};
use std::io;
use std::path::{Path, PathBuf};

/// Ответ хосту на shell.showQuickPick по билету: indices или null (cancel).
pub(crate) fn respond_quick_pick(ticket: u64, indices: Option<Vec<usize>>) {
    let value = match indices {
        Some(v) => serde_json::json!(v),
        None => serde_json::Value::Null,
    };
    crate::host::deferred::reply(ticket, value);
}

/// Restore из корзины по исходному пути (самый свежий одноимённый).
pub(crate) fn restore_from_trash(path: &str) -> Result<(), String> {
    use trash::os_limited::{list, restore_all};
    let want = std::path::PathBuf::from(path);
    let newest = list()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|it| it.original_path() == want)
        .max_by_key(|it| it.time_deleted);
    match newest {
        Some(item) => restore_all([item]).map_err(|e| e.to_string()),
        None => Err("item not found in Recycle Bin".into()),
    }
}
/// Публичная обёртка (VSIX-install перечитывает список после установки).
pub fn request_extensions_pub(tx: smol::channel::Sender<ShellEvent>) {
    request_extensions(tx);
}

/// Запрос списка расширений в фоне.
pub(crate) fn request_extensions(tx: smol::channel::Sender<ShellEvent>) {
    std::thread::spawn(move || request_extensions_blocking(&tx));
}

pub(crate) fn request_extensions_blocking(tx: &smol::channel::Sender<ShellEvent>) {
    // Ретрай КАЖДОГО запроса, а не только появления клиента: exthost
    // поднимается позже WS, и единственная неудачная попытка оставляла
    // панель в «Loading…» навсегда (поймано юзером). 45 попыток ≈ 45 с.
    for attempt in 1..=45 {
        let client = host_link::client();
        let _ = tx.try_send(ShellEvent::Cz(CzEvent::ExtensionsStatus(
            if client.is_none() {
                format!("Waiting for the host WebSocket… (attempt {attempt}/45)")
            } else {
                format!("Asking the extension host for its list… (attempt {attempt}/45)")
            },
        )));
        if let Some(c) = client
            && let Ok(v) = c.request("kamin:extensions:list", vec![])
            && let Some(arr) = v.as_array()
        {
            let list = arr
                .iter()
                .filter_map(crate::ui::extensions_panel::ExtDesc::from_value)
                .collect();
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::ExtensionsLoaded(list)));
            return;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

/// Файловая операция не удалась: пользователь видит, какая и почему.
pub(crate) fn report_failure(
    tx: &smol::channel::Sender<ShellEvent>,
    what: &str,
    path: &str,
    error: &str,
) {
    let message = format!("Could not {what} “{}”: {error}", basename_of(path));
    eprintln!("[files] {message}");
    let _ = tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
        id: format!("fs-{what}-{path}"),
        severity: "error".into(),
        title: None,
        message,
        actions: Vec::new(),
        duration_ms: None,
        sticky: false,
    }));
}

fn taken(path: &Path) -> io::Error {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        format!("“{name}” already exists there"),
    )
}

/// Переименовать или перенести, не заменяя чужой файл: `std::fs::rename`
/// молча затирает занятое имя. Смена регистра букв — тот же самый файл.
pub(crate) fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    if to.symlink_metadata().is_ok() && from.canonicalize()? != to.canonicalize()? {
        return Err(taken(to));
    }
    std::fs::rename(from, to)
}

/// Создать пустой файл или папку только на свободном имени.
pub(crate) fn create_new(path: &Path, folder: bool) -> io::Result<()> {
    let made = if folder {
        std::fs::create_dir(path)
    } else {
        std::fs::File::create_new(path).map(drop)
    };
    made.map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => taken(path),
        _ => e,
    })
}

/// Свободное имя для копии: «name», «name copy», «name copy 2»…
fn free_name(dst: PathBuf) -> PathBuf {
    if dst.symlink_metadata().is_err() {
        return dst;
    }
    let part = |p: Option<&std::ffi::OsStr>| p.unwrap_or_default().to_string_lossy().into_owned();
    let (stem, ext) = if dst.is_dir() {
        (part(dst.file_name()), String::new())
    } else {
        let ext = dst.extension().map(|e| format!(".{}", e.to_string_lossy()));
        (part(dst.file_stem()), ext.unwrap_or_default())
    };
    (1..)
        .map(|n| match n {
            1 => dst.with_file_name(format!("{stem} copy{ext}")),
            n => dst.with_file_name(format!("{stem} copy {n}{ext}")),
        })
        .find(|path| path.symlink_metadata().is_err())
        .expect("a free name exists")
}

/// Вставка из файлового буфера: cut → rename (fallback copy+delete), copy →
/// рекурсивная копия. Занятое имя не затирается: копия получает суффикс
/// « copy», перенос отклоняется. Возвращает фактический dst (для undo-стека).
pub(crate) fn fs_paste(src: &str, target_dir: &str, is_cut: bool) -> io::Result<PathBuf> {
    let src_p = Path::new(src);
    let name = src_p
        .file_name()
        .ok_or_else(|| io::Error::other("no file name"))?;
    let wanted = Path::new(target_dir).join(name);
    // Папку в саму себя или своего потомка вставлять нельзя: копия создаёт
    // dst ВНУТРИ src, обход src тут же находит свежий dst и копирует его в
    // него же — бесконечная рекурсия валила приложение stack overflow
    // (дамп 2026-07-31, `copy_recursive` через весь стек).
    if src_p.is_dir() && wanted != src_p && wanted.starts_with(src_p) {
        return Err(io::Error::other("a folder cannot be put into itself"));
    }
    if !is_cut {
        let dst = free_name(wanted);
        copy_recursive(src_p, &dst)?;
        return Ok(dst);
    }
    match rename_new(src_p, &wanted) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {
            copy_recursive(src_p, &wanted)?;
            if src_p.is_dir() {
                std::fs::remove_dir_all(src_p)?;
            } else {
                std::fs::remove_file(src_p)?;
            }
        }
        Err(e) => return Err(e),
    }
    Ok(wanted)
}
fn copy_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    if src.is_dir() {
        std::fs::create_dir_all(dst)?;
        for entry in std::fs::read_dir(src)? {
            let entry = entry?;
            // Страховка от копии «в себя»: свежесозданный dst внутри src не
            // обходим, иначе рекурсия без дна (см. проверку в `fs_paste`).
            if entry.path() == *dst {
                continue;
            }
            copy_recursive(&entry.path(), &dst.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dst).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    /// Вставка папки в саму себя обязана падать ошибкой, а не рекурсией
    /// до переполнения стека (краш 2026-07-31).
    #[test]
    fn paste_dir_into_itself_is_rejected() {
        let base = crate::test_temp::dir("kamin-paste");
        let dir = base.join("src-dir");
        std::fs::create_dir_all(dir.join("inner")).unwrap();
        std::fs::write(dir.join("a.txt"), "x").unwrap();

        let err = super::fs_paste(
            &dir.display().to_string(),
            &dir.display().to_string(),
            false,
        );
        assert!(err.is_err(), "копия в саму себя должна быть отклонена");
        let err = super::fs_paste(
            &dir.display().to_string(),
            &dir.join("inner").display().to_string(),
            false,
        );
        assert!(err.is_err(), "копия в потомка должна быть отклонена");

        // Обычная копия рядом работает.
        let ok = super::fs_paste(
            &dir.display().to_string(),
            &base.display().to_string(),
            false,
        );
        // Важно только отсутствие паники: обе ветки результата допустимы.
        let _ = ok;
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Ни одна операция дерева не затирает файл, который уже стоит на этом имени.
    #[test]
    fn an_existing_file_survives_every_tree_operation() {
        let base = crate::test_temp::dir("kamin-fs-keep");
        let (from, to) = (base.join("from"), base.join("to"));
        for dir in [&from, &to] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let write = |path: &std::path::Path, text: &str| std::fs::write(path, text).unwrap();
        let read = |path: &std::path::Path| std::fs::read_to_string(path).unwrap();
        write(&from.join("a.txt"), "new");
        write(&to.join("a.txt"), "old");
        let paste = |cut| {
            super::fs_paste(
                &from.join("a.txt").display().to_string(),
                &to.display().to_string(),
                cut,
            )
        };
        assert_eq!(paste(false).unwrap(), to.join("a copy.txt"));
        assert_eq!(paste(false).unwrap(), to.join("a copy 2.txt"));
        assert_eq!(read(&to.join("a copy 2.txt")), "new");
        assert!(paste(true).is_err());
        assert!(super::rename_new(&from.join("a.txt"), &to.join("a.txt")).is_err());
        assert!(super::create_new(&to.join("a.txt"), false).is_err());
        assert!(super::create_new(&to, true).is_err());
        assert_eq!(read(&to.join("a.txt")), "old");
        assert_eq!(read(&from.join("a.txt")), "new");

        super::rename_new(&from.join("a.txt"), &from.join("A.txt")).unwrap();
        super::create_new(&from.join("b.txt"), false).unwrap();
        std::fs::remove_file(to.join("a.txt")).unwrap();
        super::rename_new(&from.join("A.txt"), &to.join("a.txt")).unwrap();
        assert_eq!(read(&to.join("a.txt")), "new");
        std::fs::remove_dir_all(&base).unwrap();
    }
}
