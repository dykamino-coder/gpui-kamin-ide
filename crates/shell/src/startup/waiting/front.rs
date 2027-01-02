//! Which window comes forward: the one of the wait, or that of the program.

use super::window::SHOWN;
use std::sync::atomic::Ordering;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::HSTRING;

/// Each profile has its own: a start finds the window of the start before it.
pub(super) fn class() -> HSTRING {
    use sha2::Digest as _;
    let (_, cache) = crate::host_link::data_dirs();
    let hash = sha2::Sha256::digest(cache.to_string_lossy().to_lowercase().as_bytes());
    let name: String = hash[..8].iter().map(|byte| format!("{byte:02x}")).collect();
    HSTRING::from(format!("KaminADE.Waiting.{name}"))
}

/// Bring the notice forward without redirecting any keystrokes to it.
pub(super) fn come_forward() {
    // SAFETY: plain calls on a window that may be gone.
    unsafe {
        if let Ok(hwnd) = FindWindowW(&class(), None)
            && IsWindowVisible(hwnd).as_bool()
        {
            raise_notice(hwnd);
        }
    }
}

unsafe fn raise_notice(hwnd: HWND) {
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOP),
            0,
            0,
            0,
            0,
            SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
        );
    }
}

/// A forwarded launch or a toast click belongs to our visible window.
/// The person may already have dismissed the notice during startup.
pub(crate) fn focus_main() {
    let notice = SHOWN.load(Ordering::Acquire);
    let main = crate::overlay::main_hwnd_isize();
    // SAFETY: these calls only use handles published by our two UI threads.
    unsafe {
        let hwnd = HWND(main as *mut _);
        if main != 0 && IsWindowVisible(hwnd).as_bool() {
            let ready = IsWindowEnabled(hwnd).as_bool();
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, if ready { SW_RESTORE } else { SW_SHOWNOACTIVATE });
            }
            if ready {
                let _ = SetForegroundWindow(hwnd);
                return;
            }
        }
        if notice != 0 {
            raise_notice(HWND(notice as *mut _));
        }
    }
}
