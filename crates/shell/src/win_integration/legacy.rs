//! 1.1.12 published no profile address. Ask Windows who holds its IPv4
//! listener, without sending a launch or a probe to an unrelated program.
use std::io;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use windows::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER};
use windows::Win32::NetworkManagement::IpHelper::*;
use windows::Win32::Storage::FileSystem::*;
use windows::Win32::System::Threading::*;
use windows::core::{HSTRING, PWSTR, w};

fn marker(pid: u32) -> HSTRING {
    format!(r"Global\KaminADE.ProfileGuard.{pid}").into()
}

/// A live marker distinguishes even two development builds of version 1.1.12.
/// Only a process already holding its profile can announce this.
pub(crate) fn announce() -> io::Result<()> {
    // SAFETY: non-inheritable. As with the writer handle, process exit closes it.
    unsafe { CreateEventW(None, true, false, &marker(std::process::id())) }?;
    Ok(())
}

fn guarded(pid: u32) -> bool {
    // SAFETY: read-only presence test. Do not extend another process's marker.
    unsafe {
        if let Ok(event) = OpenEventW(SYNCHRONIZATION_SYNCHRONIZE, false, &marker(pid)) {
            let _ = CloseHandle(event);
            return true;
        }
    }
    false
}

/// Query listeners only. An old connection in TIME_WAIT cannot write.
pub(super) fn listener(port: u16) -> io::Result<Option<u32>> {
    const AF_INET: u32 = 2;
    let mut bytes = 4096;
    let mut buffer = vec![0u32; (bytes as usize).div_ceil(4)];
    loop {
        // SAFETY: DWORD-aligned buffer with at least the advertised capacity.
        let status = unsafe {
            GetExtendedTcpTable(
                Some(buffer.as_mut_ptr().cast()),
                &mut bytes,
                false,
                AF_INET,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if status == ERROR_INSUFFICIENT_BUFFER.0 {
            buffer.resize((bytes as usize).div_ceil(4), 0);
            continue;
        }
        if status != 0 {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        let count = buffer[0] as usize;
        let offset = std::mem::offset_of!(MIB_TCPTABLE_OWNER_PID, table);
        if offset + count * size_of::<MIB_TCPROW_OWNER_PID>() > buffer.len() * 4 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        // SAFETY: length checked above. The C rows contain only DWORDs.
        let rows = unsafe {
            std::slice::from_raw_parts(
                buffer
                    .as_ptr()
                    .byte_add(offset)
                    .cast::<MIB_TCPROW_OWNER_PID>(),
                count,
            )
        };
        return Ok(rows
            .iter()
            .find(|row| {
                u16::from_be(row.dwLocalPort as u16) == port
                    && row.dwLocalAddr == u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets())
            })
            .map(|row| row.dwOwningPid));
    }
}

fn image(pid: u32) -> io::Result<PathBuf> {
    use std::os::windows::ffi::OsStringExt as _;
    let mut path = vec![0; 32768];
    let mut len = path.len() as u32;
    // SAFETY: the buffer lives through the query. Close on both outcomes.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)?;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        result?;
    }
    Ok(std::ffi::OsString::from_wide(&path[..len as usize]).into())
}

fn old_image(path: &Path) -> bool {
    // Also recognise renamed copies by the product field emitted by winres.
    let standard = path
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("kaminide-gpui.exe"));
    let name = HSTRING::from(path.as_os_str());
    // SAFETY: VerQueryValue returns pointers into the version block, used
    // only while the block is alive. Both lengths use the API's own units.
    unsafe {
        let size = GetFileVersionInfoSizeW(&name, None);
        if size == 0 {
            return standard;
        }
        let mut data = vec![0u8; size as usize];
        let block = data.as_mut_ptr().cast();
        if GetFileVersionInfoW(&name, None, size, block).is_err() {
            return standard;
        }
        let mut value = std::ptr::null_mut();
        let mut len = 0;
        if VerQueryValueW(
            block,
            w!("\\StringFileInfo\\000004b0\\ProductName"),
            &mut value,
            &mut len,
        )
        .as_bool()
        {
            let words = std::slice::from_raw_parts(value.cast::<u16>(), len as usize);
            let product = String::from_utf16_lossy(words);
            if !matches!(product.trim_end_matches('\0'), "KaminADE" | "KaminIDE") {
                return false;
            }
        } else if !standard {
            return false;
        }
        if VerQueryValueW(block, w!("\\"), &mut value, &mut len).as_bool()
            && len >= size_of::<VS_FIXEDFILEINFO>() as u32
        {
            let info = value.cast::<VS_FIXEDFILEINFO>().read_unaligned();
            return (info.dwFileVersionMS, info.dwFileVersionLS >> 16) <= (0x0001_0001, 12);
        }
        true
    }
}

// A window running at another integrity level may refuse OpenProcess.
// The process list still gives us the installed executable name.
fn process_name(pid: u32) -> io::Result<PathBuf> {
    use windows::Win32::System::Diagnostics::ToolHelp::*;
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: the snapshot and sized entry live through the enumeration.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?;
        let mut found = Process32FirstW(snapshot, &mut entry).is_ok();
        while found && entry.th32ProcessID != pid {
            found = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        if !found {
            return Err(io::ErrorKind::NotFound.into());
        }
    }
    let name = entry
        .szExeFile
        .split(|c| *c == 0)
        .next()
        .unwrap_or_default();
    Ok(String::from_utf16_lossy(name).into())
}

pub(crate) fn waiting(port: u16) -> io::Result<bool> {
    if port == 0 || std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok() {
        return Ok(false);
    }
    let Some(pid) = listener(port)? else {
        return Ok(false);
    };
    if guarded(pid) {
        return Ok(false);
    }
    match image(pid) {
        Ok(path) => Ok(old_image(&path)),
        Err(_) => Ok(process_name(pid)?
            .as_os_str()
            .eq_ignore_ascii_case("kaminide-gpui.exe")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_actual_listener_without_making_a_connection() {
        let socket = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = socket.local_addr().unwrap().port();
        assert_eq!(listener(port).unwrap(), Some(std::process::id()));
        assert_eq!(
            image(std::process::id()).unwrap(),
            std::env::current_exe().unwrap()
        );
        assert_eq!(
            process_name(std::process::id()).unwrap().as_os_str(),
            std::env::current_exe().unwrap().file_name().unwrap()
        );
        socket.set_nonblocking(true).unwrap();
        assert_eq!(
            socket.accept().unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
    }
}
