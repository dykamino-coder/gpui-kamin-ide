//! The whole application gets a higher priority for its exit. Closing CEF is
//! hundreds of short hand-overs between threads and processes, and on a busy
//! machine each of them waits for its turn: the exit took up to 30 s.
//! Chromium also runs the renderer of a covered page at idle priority, where
//! it gets almost no time at all.

use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
    TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
};
use windows::Win32::System::Threading::{
    ABOVE_NORMAL_PRIORITY_CLASS, BELOW_NORMAL_PRIORITY_CLASS, GetPriorityClass,
    IDLE_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS, OpenProcess, OpenThread,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, SetPriorityClass,
    SetThreadPriority, THREAD_PRIORITY_NORMAL, THREAD_SET_INFORMATION,
};
use windows::core::Owned;

/// The base priority of an ordinary thread in a process of normal priority.
const NORMAL_BASE_PRIORITY: i32 = 8;

/// Raise this process and its children; return how many were raised.
pub(super) fn raise_for_exit() -> usize {
    let own = std::process::id();
    let mut processes = children(own);
    processes.push(own);
    raise_threads(&processes);
    processes.into_iter().filter(|&pid| raise(pid)).count()
}

/// A thread with an idle or low priority of its own stays below every busy
/// program whatever the priority of its process is. The process cannot end
/// before such a thread has run once more.
fn raise_threads(processes: &[u32]) {
    // SAFETY: as in `children`; every thread handle is owned and closed.
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) else {
            return;
        };
        let snapshot = Owned::new(snapshot);
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut more = Thread32First(*snapshot, &mut entry).is_ok();
        while more {
            if entry.tpBasePri < NORMAL_BASE_PRIORITY
                && processes.contains(&entry.th32OwnerProcessID)
                && let Ok(thread) = OpenThread(THREAD_SET_INFORMATION, false, entry.th32ThreadID)
            {
                let _ = SetThreadPriority(*Owned::new(thread), THREAD_PRIORITY_NORMAL);
            }
            more = Thread32Next(*snapshot, &mut entry).is_ok();
        }
    }
}

fn children(parent: u32) -> Vec<u32> {
    let mut found = Vec::new();
    // SAFETY: the snapshot handle is owned and closed on return; `entry` lives
    // through the walk and carries its size as the API requires.
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return found;
        };
        let snapshot = Owned::new(snapshot);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(*snapshot, &mut entry).is_ok();
        while more {
            if entry.th32ParentProcessID == parent {
                found.push(entry.th32ProcessID);
            }
            more = Process32NextW(*snapshot, &mut entry).is_ok();
        }
    }
    found
}

fn raise(pid: u32) -> bool {
    let access = PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION;
    // SAFETY: the process handle is owned and closed on return.
    unsafe {
        let Ok(process) = OpenProcess(access, false, pid) else {
            return false;
        };
        let process = Owned::new(process);
        let lower = [
            IDLE_PRIORITY_CLASS,
            BELOW_NORMAL_PRIORITY_CLASS,
            NORMAL_PRIORITY_CLASS,
        ];
        lower
            .iter()
            .any(|class| class.0 == GetPriorityClass(*process))
            && SetPriorityClass(*process, ABOVE_NORMAL_PRIORITY_CLASS).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt as _;
    use windows::Win32::System::Threading::HIGH_PRIORITY_CLASS;

    #[test]
    fn raises_the_children_and_leaves_a_higher_priority() {
        const NO_WINDOW: u32 = 0x0800_0000;
        let start = |class: u32| {
            std::process::Command::new("ping")
                .args(["-n", "30", "127.0.0.1"])
                .stdout(std::process::Stdio::null())
                .creation_flags(NO_WINDOW | class)
                .spawn()
                .unwrap()
        };
        let mut idle = start(IDLE_PRIORITY_CLASS.0);
        let mut high = start(HIGH_PRIORITY_CLASS.0);
        let seen = children(std::process::id());
        let raised = [raise(idle.id()), raise(high.id()), raise(idle.id())];
        for child in [&mut idle, &mut high] {
            child.kill().unwrap();
            child.wait().unwrap();
        }
        assert!(seen.contains(&idle.id()) && seen.contains(&high.id()));
        assert_eq!(raised, [true, false, false]);
    }
}
