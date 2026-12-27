//! CF_HDROP: файлы в OS-клипборде (обмен с Проводником).
//! Источник путей при Paste — только текущий снимок буфера ОС.

#![cfg(windows)]

mod cut;
mod memory;
#[cfg(test)]
mod station;
pub(crate) use cut::consume_cut;

use memory::Memory;
use windows::Win32::Foundation::{ERROR_SUCCESS, GetLastError, HANDLE, HWND, SetLastError};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard,
    SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
use windows::Win32::System::Ole::CF_HDROP;
use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

/// DROPFILES-заголовок (shellapi.h): offset до списка путей + fWide.
#[repr(C)]
struct DropFiles {
    p_files: u32,
    pt: [i32; 2],
    f_nc: i32,
    f_wide: i32,
}

struct Clipboard;

impl Clipboard {
    fn open() -> windows::core::Result<Self> {
        unsafe { OpenClipboard(None::<HWND>)? };
        Ok(Self)
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        if let Err(error) = unsafe { CloseClipboard() } {
            eprintln!("clipboard: CloseClipboard failed: {error}");
        }
    }
}

/// Пути из клипборда (пусто — нет CF_HDROP).
pub fn read_files() -> Vec<String> {
    snapshot().1
}

/// Снимок и номер изменения читаются под одним OpenClipboard.
pub(crate) fn snapshot() -> (u32, Vec<String>) {
    let mut out = Vec::new();
    unsafe {
        let Ok(_clipboard) = Clipboard::open() else {
            return (0, out);
        };
        if let Ok(handle) = GetClipboardData(CF_HDROP.0 as u32) {
            let hdrop = HDROP(handle.0);
            let count = DragQueryFileW(hdrop, u32::MAX, None);
            for i in 0..count {
                let len = DragQueryFileW(hdrop, i, None);
                let mut buf = vec![0u16; len as usize + 1];
                let got = DragQueryFileW(hdrop, i, Some(&mut buf));
                if got > 0 {
                    out.push(String::from_utf16_lossy(&buf[..got as usize]));
                }
            }
        }
        (GetClipboardSequenceNumber(), out)
    }
}

/// Положить пути как CF_HDROP (double-null-terminated UTF-16 список).
pub fn write_files(paths: &[String]) -> Result<u32, String> {
    let mut wide: Vec<u16> = Vec::new();
    for p in paths {
        wide.extend(p.replace('/', "\\").encode_utf16());
        wide.push(0);
    }
    wide.push(0);
    if paths.is_empty() {
        wide.push(0);
    }
    let header = std::mem::size_of::<DropFiles>();
    let total = header + wide.len() * 2;
    unsafe {
        let memory = Memory::new(total).map_err(|e| e.to_string())?;
        let hmem = memory.0;
        let ptr = GlobalLock(hmem) as *mut u8;
        if ptr.is_null() {
            return Err("GlobalLock failed".into());
        }
        let df = ptr as *mut DropFiles;
        (*df).p_files = header as u32;
        (*df).pt = [0, 0];
        (*df).f_nc = 0;
        (*df).f_wide = 1;
        std::ptr::copy_nonoverlapping(wide.as_ptr() as *const u8, ptr.add(header), wide.len() * 2);
        // A zero lock count returns FALSE with ERROR_SUCCESS.
        SetLastError(ERROR_SUCCESS);
        if let Err(error) = GlobalUnlock(hmem)
            && GetLastError() != ERROR_SUCCESS
        {
            return Err(error.to_string());
        }
        let _clipboard = Clipboard::open().map_err(|e| e.to_string())?;
        EmptyClipboard().map_err(|e| e.to_string())?;
        SetClipboardData(CF_HDROP.0 as u32, Some(HANDLE(hmem.0))).map_err(|e| e.to_string())?;
        memory.transfer();
        Ok(GetClipboardSequenceNumber())
    }
}
