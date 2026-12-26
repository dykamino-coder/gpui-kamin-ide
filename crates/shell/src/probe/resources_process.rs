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

struct ThreadSnapshot<C: FnMut(HANDLE) -> windows::core::Result<()>> {
    handle: HANDLE,
    close: C,
}
impl<C: FnMut(HANDLE) -> windows::core::Result<()>> ThreadSnapshot<C> {
    fn open(close: C) -> windows::core::Result<Self> {
        Ok(Self {
            handle: unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)? },
            close,
        })
    }
}
impl<C: FnMut(HANDLE) -> windows::core::Result<()>> Drop for ThreadSnapshot<C> {
    fn drop(&mut self) {
        if let Err(error) = (self.close)(self.handle) {
            log::warn!("CloseHandle(thread snapshot): {error}");
        }
    }
}

fn thread_count() -> windows::core::Result<usize> {
    let snapshot = ThreadSnapshot::open(|handle| unsafe { CloseHandle(handle) })?;
    let pid = unsafe { GetCurrentProcessId() };
    let mut entry = THREADENTRY32 {
        dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
        ..Default::default()
    };
    let mut next = unsafe { Thread32First(snapshot.handle, &mut entry) };
    let mut count = 0;
    loop {
        match next {
            Ok(()) => {
                count += usize::from(entry.th32OwnerProcessID == pid);
                next = unsafe { Thread32Next(snapshot.handle, &mut entry) };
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
    use std::cell::Cell;

    fn counted_snapshot(
        closes: &Cell<usize>,
    ) -> ThreadSnapshot<impl FnMut(HANDLE) -> windows::core::Result<()> + '_> {
        ThreadSnapshot::open(move |handle| {
            unsafe { CloseHandle(handle) }.expect("owned snapshot closes successfully");
            closes.set(closes.get() + 1);
            Ok(())
        })
        .expect("thread snapshot")
    }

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
        let closes = Cell::new(0);
        for expected in 1..=100 {
            let snapshot = counted_snapshot(&closes);
            assert_eq!(
                closes.get(),
                expected - 1,
                "live owner must retain its handle"
            );
            drop(snapshot);
            assert_eq!(closes.get(), expected, "drop must close exactly once");
        }
    }

    #[test]
    fn thread_snapshot_closes_on_early_error() {
        fn fail_after_open(closes: &Cell<usize>) -> windows::core::Result<()> {
            let _snapshot = counted_snapshot(closes);
            Err(ERROR_NO_MORE_FILES.into())
        }

        let closes = Cell::new(0);
        let result = fail_after_open(&closes);
        assert!(result.is_err());
        assert_eq!(closes.get(), 1);
    }
}
