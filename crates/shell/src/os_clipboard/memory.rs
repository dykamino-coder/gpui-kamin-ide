//! Владение HGLOBAL до передачи данных операционной системе.
use windows::Win32::Foundation::{GetLastError, HGLOBAL};
use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc};

// GlobalFree succeeds with NULL. The generated Result<HGLOBAL> binding
// reverses that convention, so preserve the native return value here.
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GlobalFree(memory: HGLOBAL) -> HGLOBAL;
}

pub(super) struct Memory(pub HGLOBAL);

impl Memory {
    pub fn new(size: usize) -> windows::core::Result<Self> {
        unsafe { GlobalAlloc(GMEM_MOVEABLE, size).map(Self) }
    }

    pub fn transfer(self) {
        std::mem::forget(self);
    }
}

impl Drop for Memory {
    fn drop(&mut self) {
        if !unsafe { GlobalFree(self.0) }.is_invalid() {
            eprintln!("clipboard: GlobalFree failed: {:?}", unsafe {
                GetLastError()
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Memory::GlobalFlags;

    #[test]
    fn abandoned_allocations_have_no_live_handles_after_each_cycle() {
        for _ in 0..10_000 {
            let memory = Memory::new(4096).unwrap();
            let handle = memory.0;
            assert_eq!(unsafe { GlobalFlags(handle) }, 0);
            drop(memory);
            // GMEM_INVALID_HANDLE; no clipboard access or global clipboard mutation.
            assert_eq!(unsafe { GlobalFlags(handle) }, 0x8000);
        }
    }
}
