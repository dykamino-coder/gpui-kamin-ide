//! Windows хранит данные в $R и описание в $I. При неизвестном формате
//! не угадываем имя. Восстанавливаем и убираем описание по проверенным
//! дескрипторам, чтобы подмена пути и занятое имя не затронули чужой файл.
use super::{FsUndo, MISSING, Path, Receipt, disk_entry, io};
use crate::state::fs_ops::cut;
use ::windows::Win32::{Foundation::HANDLE, Storage::FileSystem::*};
use std::fs::File;
use std::{
    ffi::OsString,
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
    },
    path::PathBuf,
};

fn metadata_path(bin: &Path) -> Option<PathBuf> {
    let mut name: Vec<_> = bin.file_name()?.encode_wide().collect();
    if !name.starts_with(&[b'$' as u16, b'R' as u16]) || name.len() <= 2 {
        return None;
    }
    name[1] = b'I' as u16;
    Some(bin.with_file_name(OsString::from_wide(&name)))
}

fn handle(path: &Path, access: u32) -> io::Result<File> {
    File::options()
        .access_mode(access | FILE_READ_ATTRIBUTES.0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path)
}

pub(crate) fn recycle(path: &Path) -> io::Result<FsUndo> {
    let path = std::path::absolute(path)?;
    let original = handle(&path, 0)?;
    let identity = disk_entry::info(&original)?;
    let bin = cut::recycle::send(&path)?;
    let capture = || {
        let bin = bin?;
        let info = metadata_path(&bin)?;
        let metadata = disk_entry::info(&handle(&info, 0).ok()?).ok()?;
        let moved = disk_entry::info(&handle(&bin, 0).ok()?).ok()?;
        (identity.index != 0 && metadata.index != 0 && moved == identity).then_some(Receipt {
            bin,
            identity,
            metadata,
        })
    };
    Ok(match capture() {
        Some(receipt) => FsUndo::Delete(path.display().to_string(), receipt),
        None => FsUndo::Blocked(
            "The item was recycled, but its identity could not be verified. Undo stops here.",
        ),
    })
}

fn checked(path: &Path, expected: disk_entry::Info) -> io::Result<File> {
    let file = handle(path, DELETE.0).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            io::Error::other(MISSING)
        } else {
            e
        }
    })?;
    if disk_entry::info(&file)? != expected {
        return Err(io::Error::other(MISSING));
    }
    Ok(file)
}

pub(super) fn restore(path: &Path, receipt: &Receipt) -> io::Result<()> {
    let info = metadata_path(&receipt.bin).ok_or_else(|| io::Error::other(MISSING))?;
    disk_entry::when_free(|| {
        let data = checked(&receipt.bin, receipt.identity)?;
        let metadata = checked(&info, receipt.metadata)?;
        rename(&data, path)?;
        // После переноса повторять отмену уже нельзя. Ошибка очистки
        // затрагивает только описание, данные уже на исходном месте.
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
        // SAFETY: дескриптор и описание живут до возврата из вызова.
        if let Err(error) = unsafe {
            SetFileInformationByHandle(
                HANDLE(metadata.as_raw_handle()),
                FileDispositionInfo,
                (&raw const disposition).cast(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        } {
            eprintln!("[files] Could not remove Recycle Bin metadata: {error}");
        }
        Ok(())
    })
}

fn rename(data: &File, path: &Path) -> io::Result<()> {
    let name: Vec<u16> = path.as_os_str().encode_wide().collect();
    let bytes = size_of_val(name.as_slice());
    // Выровненный буфер с хвостом под переменную длину FileName.
    // Нулевой ReplaceIfExists запрещает перезапись даже при гонке.
    let len = size_of::<FILE_RENAME_INFO>() + bytes;
    let mut buffer = vec![FILE_RENAME_INFO::default(); len.div_ceil(size_of::<FILE_RENAME_INFO>())];
    buffer[0].FileNameLength = bytes as u32;
    // SAFETY: буфер вмещает заголовок и все UTF-16 единицы имени.
    // Указатели принадлежат разным векторам и живут до конца вызова.
    unsafe {
        let out = buffer.as_mut_ptr();
        std::ptr::copy_nonoverlapping(name.as_ptr(), (&raw mut (*out).FileName).cast(), name.len());
        SetFileInformationByHandle(
            HANDLE(data.as_raw_handle()),
            FileRenameInfo,
            out.cast(),
            len as u32,
        )
    }
    .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
}

#[cfg(test)]
mod tests;
