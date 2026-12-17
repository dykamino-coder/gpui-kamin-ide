//! Ресурсы текущего процесса; временный snapshot потоков закрывается до замера handles.
use serde_json::{Value, json};
use windows::Win32::Foundation::{
    CloseHandle, ERROR_NO_MORE_FILES, ERROR_SUCCESS, GetLastError, HANDLE, SetLastError,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX};
use windows::Win32::System::Threading::{
    GET_GUI_RESOURCES_FLAGS, GR_GDIOBJECTS, GR_USEROBJECTS, GetCurrentProcess, GetCurrentProcessId,
    GetGuiResources, GetProcessHandleCount,
};

struct ThreadSnapshot(HANDLE);
impl Drop for ThreadSnapshot {
    fn drop(&mut self) {
        if let Err(error) = unsafe { CloseHandle(self.0) } {
            log::warn!("CloseHandle(thread snapshot): {error}");
        }
    }
}

fn thread_count() -> windows::core::Result<usize> {
    let snapshot = ThreadSnapshot(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)? });
    let pid = unsafe { GetCurrentProcessId() };
    let mut entry = THREADENTRY32 {
        dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
        ..Default::default()
    };
    let mut next = unsafe { Thread32First(snapshot.0, &mut entry) };
    let mut count = 0;
    loop {
        match next {
            Ok(()) => {
                count += usize::from(entry.th32OwnerProcessID == pid);
                next = unsafe { Thread32Next(snapshot.0, &mut entry) };
            }
            Err(error) if error.code() == ERROR_NO_MORE_FILES.to_hresult() => return Ok(count),
            Err(error) => return Err(error),
        }
    }
}

fn gui_count(flag: GET_GUI_RESOURCES_FLAGS) -> windows::core::Result<u32> {
    unsafe {
        SetLastError(ERROR_SUCCESS);
        let count = GetGuiResources(GetCurrentProcess(), flag);
        let error = GetLastError();
        if count == 0 && error != ERROR_SUCCESS {
            return Err(windows::core::Error::from(error));
        }
        Ok(count)
    }
}

pub(super) fn snapshot() -> windows::core::Result<Value> {
    let threads = thread_count()?;
    let mut memory = PROCESS_MEMORY_COUNTERS_EX {
        cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        ..Default::default()
    };
    let mut handles = 0;
    unsafe {
        GetProcessMemoryInfo(
            GetCurrentProcess(),
            (&mut memory as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
            memory.cb,
        )?;
        GetProcessHandleCount(GetCurrentProcess(), &mut handles)?;
    }
    Ok(json!({
        "private_bytes": memory.PrivateUsage, "handles": handles,
        "gdi": gui_count(GR_GDIOBJECTS)?, "user": gui_count(GR_USEROBJECTS)?,
        "threads": threads
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn process_metrics_are_available_without_a_window() {
        let value = snapshot().expect("process resources");
        for name in ["private_bytes", "handles", "threads"] {
            assert!(
                value[name].as_u64().is_some_and(|n| n > 0),
                "{name}: {value}"
            );
        }
        assert!(value["gdi"].is_u64());
        assert!(value["user"].is_u64());
    }

    #[test]
    fn every_thread_snapshot_closes_its_handle() {
        use windows::Win32::Foundation::GetHandleInformation;
        for _ in 0..100 {
            let snapshot = ThreadSnapshot(unsafe {
                CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0).expect("thread snapshot")
            });
            let handle = snapshot.0;
            let mut flags = 0;
            assert!(unsafe { GetHandleInformation(handle, &mut flags) }.is_ok());
            drop(snapshot);
            assert!(unsafe { GetHandleInformation(handle, &mut flags) }.is_err());
        }
    }
}
