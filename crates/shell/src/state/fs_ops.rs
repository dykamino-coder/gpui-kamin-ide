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

// A case-only rename is allowed if the requested spelling is not another
// directory entry. Never follow a link to answer this question.
fn same_entry(from: &Path, to: &Path) -> io::Result<bool> {
    if from == to {
        return Ok(true);
    }
    if from.parent() != to.parent() {
        return Ok(false);
    }
    let (Some(src), Some(dst)) = (from.file_name(), to.file_name()) else {
        return Ok(false);
    };
    if !src.eq_ignore_ascii_case(dst) {
        return Ok(false);
    }
    let parent = from
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    for entry in std::fs::read_dir(parent)? {
        if entry?.file_name() == dst {
            return Ok(false);
        }
    }
    Ok(true)
}
pub(crate) fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    match to.symlink_metadata() {
        Ok(_) if !same_entry(from, to)? => Err(taken(to)),
        Ok(_) => std::fs::rename(from, to),
        Err(e) if e.kind() == io::ErrorKind::NotFound => crate::disk_entry::move_new(from, to),
        Err(e) => Err(e),
    }
}

/// Создать пустой файл или папку только на свободном имени.
pub(crate) fn create_new(path: &Path, folder: bool) -> io::Result<std::fs::File> {
    let made = if folder {
        std::fs::create_dir(path).and_then(|()| crate::file_undo::open(path))
    } else {
        std::fs::File::create_new(path)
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
        std::fs::create_dir(dst)?;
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
        copy_new(src, dst)
    }
}

#[cfg(windows)]
fn copy_new(src: &Path, dst: &Path) -> io::Result<()> {
    use windows::{
        Win32::Storage::FileSystem::{COPY_FILE_FAIL_IF_EXISTS, CopyFileExW},
        core::HSTRING,
    };
    // SAFETY: the source and destination UTF-16 buffers live for the call.
    // No progress callback, cancellation pointer or context is supplied.
    unsafe {
        CopyFileExW(
            &HSTRING::from(src),
            &HSTRING::from(dst),
            None,
            None,
            None,
            COPY_FILE_FAIL_IF_EXISTS,
        )
    }
    .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
}
#[cfg(not(windows))]
fn copy_new(src: &Path, dst: &Path) -> io::Result<()> {
    let mut input = std::fs::File::open(src)?;
    let mut output = std::fs::File::create_new(dst)?;
    io::copy(&mut input, &mut output)?;
    output.set_permissions(input.metadata()?.permissions())
}

#[cfg(test)]
mod tests;
