//! A Toolhelp thread snapshot is system-wide even with a process ID.
//! Walking it twice on the exit path cost more than closing the browsers.
//! Capture just thread IDs and priorities in the selected process.

use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ProcessSnapshotting::*;
use windows::Win32::System::Threading::*;

pub(super) fn each(pid: u32, mut visit: impl FnMut(u32, i32)) {
    // SAFETY: the snapshot belongs to this process even when the target
    // is a child. No contexts, handles or memory are captured.
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_INFORMATION, false, pid) else {
            return;
        };
        let mut snapshot = HPSS::default();
        let status = PssCaptureSnapshot(process, PSS_CAPTURE_THREADS, None, &mut snapshot);
        let _ = CloseHandle(process);
        if status != 0 {
            return;
        }
        let mut marker = HPSSWALK::default();
        if PssWalkMarkerCreate(None, &mut marker) == 0 {
            #[repr(align(16))]
            struct Buffer([u8; size_of::<PSS_THREAD_ENTRY>()]);
            let mut buffer = Buffer([0; size_of::<PSS_THREAD_ENTRY>()]);
            // PSS_WALK_THREADS writes one complete entry per successful step.
            while PssWalkSnapshot(snapshot, PSS_WALK_THREADS, marker, Some(&mut buffer.0)) == 0 {
                let entry = &*buffer.0.as_ptr().cast::<PSS_THREAD_ENTRY>();
                visit(entry.ThreadId, entry.BasePriority);
            }
            PssWalkMarkerFree(marker);
        }
        PssFreeSnapshot(GetCurrentProcess(), snapshot);
    }
}
