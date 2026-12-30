//! Chromium runs part of its threads in background mode (base priority 4) and
//! its hidden renderers in the idle class. A process is gone only when its last
//! thread has run to its own end, so on a busy machine such a thread kept the
//! dead program, and the profile it had open, for up to minutes. While the
//! program leaves, its threads and those of its CEF children are ordinary ones.
//! They are never more than that, and an exit that hangs gives way to the
//! program the person has opened since.

use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

/// Chromium starts and lowers threads until the end.
const AGAIN: Duration = Duration::from_millis(250);

/// The deadlines of the exit together are shorter (`exit.rs`, `barrier.rs`).
const LIMIT: Duration = Duration::from_secs(10);

/// Keeps everything of this program at the ordinary priority until dropped.
pub(super) struct Hurry(
    #[allow(dead_code, reason = "dropping it ends the thread")] mpsc::Sender<()>,
);

pub(super) fn start() -> Hurry {
    let (tx, over) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("exit-hurry".into())
        .spawn(move || {
            if hurry(&over, LIMIT, now) {
                crate::web::startup_log("[exit] takes too long, gives way to others".into());
                give_way();
            }
        });
    if let Err(error) = spawned {
        crate::web::startup_log(format!("[exit] no thread to hurry the exit: {error}"));
    }
    now();
    Hurry(tx)
}

/// Whether the exit still goes on at the limit.
fn hurry(over: &mpsc::Receiver<()>, limit: Duration, pass: impl Fn()) -> bool {
    let started = Instant::now();
    while over.recv_timeout(AGAIN.min(limit)) == Err(RecvTimeoutError::Timeout) {
        if started.elapsed() >= limit {
            return true;
        }
        pass();
    }
    false
}

#[cfg(not(windows))]
pub(crate) fn now() {}

#[cfg(not(windows))]
fn give_way() {}

/// Ends the process where it stands: no code of a library runs any more, and
/// the job takes the host with it.
pub(crate) fn end_now() {
    now();
    #[cfg(windows)]
    // SAFETY: the handle is the constant one of this process.
    let _ = unsafe { TerminateProcess(GetCurrentProcess(), 1) };
}

/// Below every ordinary program, and still above the background mode.
#[cfg(windows)]
fn give_way() {
    let own = std::process::id();
    let children = Snapshot::take().map_or_else(Vec::new, |all| all.children(own));
    for pid in children.into_iter().chain([own]) {
        set_class(pid, BELOW_NORMAL_PRIORITY_CLASS);
    }
}

/// One pass. The last one belongs right before the process ends itself.
#[cfg(windows)]
pub(crate) fn now() {
    let Some(snapshot) = Snapshot::take() else {
        return;
    };
    let own = std::process::id();
    let children = snapshot.children(own);
    // The program itself too: it may have given way before.
    for pid in children.iter().chain([&own]) {
        set_class(*pid, NORMAL_PRIORITY_CLASS);
    }
    for (thread, pid, base) in snapshot.threads() {
        if pid == own || children.contains(&pid) {
            raise_thread(thread, base);
        }
    }
}

#[cfg(windows)]
use windows::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::{Diagnostics::ToolHelp::*, Threading::*},
};

/// The base priority of an ordinary thread in an ordinary process.
#[cfg(windows)]
const ORDINARY: i32 = 8;

#[cfg(windows)]
struct Snapshot(HANDLE);

#[cfg(windows)]
impl Drop for Snapshot {
    fn drop(&mut self) {
        // SAFETY: the handle is ours and closed once.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

#[cfg(windows)]
impl Snapshot {
    fn take() -> Option<Self> {
        // SAFETY: no pointers; the handle is closed in Drop.
        unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS | TH32CS_SNAPTHREAD, 0) }
            .ok()
            .map(Self)
    }

    /// The CEF children: started by us from a copy of our executable.
    fn children(&self, own: u32) -> Vec<u32> {
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut all = Vec::new();
        // SAFETY: the entry carries its size and lives through both calls.
        let mut more = unsafe { Process32FirstW(self.0, &mut entry) }.is_ok();
        while more {
            all.push((
                entry.th32ProcessID,
                entry.th32ParentProcessID,
                entry.szExeFile,
            ));
            more = unsafe { Process32NextW(self.0, &mut entry) }.is_ok();
        }
        let name = |file: &[u16; 260]| {
            let end = file.iter().position(|c| *c == 0).unwrap_or(file.len());
            String::from_utf16_lossy(&file[..end]).to_lowercase()
        };
        let Some(ours) = all.iter().find(|(pid, ..)| *pid == own) else {
            return Vec::new();
        };
        let ours = name(&ours.2);
        all.iter()
            .filter(|(_, parent, file)| *parent == own && name(file) == ours)
            .map(|(pid, ..)| *pid)
            .collect()
    }

    /// (thread, its process, its base priority)
    fn threads(&self) -> Vec<(u32, u32, i32)> {
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut all = Vec::new();
        // SAFETY: the entry carries its size and lives through both calls.
        let mut more = unsafe { Thread32First(self.0, &mut entry) }.is_ok();
        while more {
            all.push((
                entry.th32ThreadID,
                entry.th32OwnerProcessID,
                entry.tpBasePri,
            ));
            more = unsafe { Thread32Next(self.0, &mut entry) }.is_ok();
        }
        all
    }
}

#[cfg(windows)]
fn set_class(pid: u32, class: PROCESS_CREATION_FLAGS) {
    let full = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: 0,
    };
    // SAFETY: the structure outlives the call; the handle is closed here. A child
    // that is gone or refuses is left as it is.
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_SET_INFORMATION, false, pid) else {
            return;
        };
        let _ = SetPriorityClass(process, class);
        let _ = SetProcessInformation(
            process,
            ProcessPowerThrottling,
            std::ptr::from_ref(&full).cast(),
            size_of_val(&full) as u32,
        );
        let _ = CloseHandle(process);
    }
}

#[cfg(windows)]
fn raise_thread(thread: u32, base: i32) {
    let full = THREAD_POWER_THROTTLING_STATE {
        Version: THREAD_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: THREAD_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: 0,
    };
    // SAFETY: as in `set_class`.
    unsafe {
        let Ok(thread) = OpenThread(THREAD_SET_INFORMATION, false, thread) else {
            return;
        };
        if base < ORDINARY {
            let _ = SetThreadPriority(thread, THREAD_PRIORITY_NORMAL);
        }
        let _ = SetThreadInformation(
            thread,
            ThreadPowerThrottling,
            std::ptr::from_ref(&full).cast(),
            size_of_val(&full) as u32,
        );
        let _ = CloseHandle(thread);
    }
}

#[cfg(all(test, windows))]
mod tests;
