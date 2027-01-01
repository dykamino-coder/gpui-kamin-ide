//! Chromium's hidden tray window exits even on WM_ENDSESSION(FALSE).
//! Filter just that cancellation on its owning CEF UI thread.
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::{
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::{EnumThreadWindows, GetClassNameW, WM_ENDSESSION},
    },
};
use windows::core::BOOL;

pub(super) fn install() {
    // SetWindowSubclass must run on the thread that created the HWND.
    unsafe {
        let _ = EnumThreadWindows(GetCurrentThreadId(), Some(visit), LPARAM(0));
    }
}

unsafe extern "system" fn visit(hwnd: HWND, _: LPARAM) -> BOOL {
    let mut name = [0; 64];
    let len = unsafe { GetClassNameW(hwnd, &mut name) } as usize;
    if name[..len]
        .iter()
        .copied()
        .eq("Chrome_StatusTrayWindow".encode_utf16())
    {
        // No borrowed data. The subclass lives exactly as long as this HWND.
        if !unsafe { SetWindowSubclass(hwnd, Some(filter), 1, 0) }.as_bool() {
            crate::web::startup_log(
                "[session] could not protect Chromium tray on cancellation".into(),
            );
        }
    }
    BOOL(1)
}

unsafe extern "system" fn filter(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    if message == WM_ENDSESSION && wparam.0 == 0 {
        return LRESULT(0);
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}
