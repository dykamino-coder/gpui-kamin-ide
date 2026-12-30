//! The window itself. Nothing of the program runs yet, so it has its own thread
//! and its own messages.

use super::Tell;
use super::picture::{CROSS, Wear};
use super::stand::stand;
use super::words::prepare;
use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::mpsc;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::{Dwm::*, Gdi::*};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, w};

const TOLD_OPENS: u32 = WM_APP;
const TOLD_OVER: u32 = WM_APP + 1;
/// The first picture of the program does not come: the window goes all the same.
const LATE: u32 = 10_000;

static SHOWN: AtomicIsize = AtomicIsize::new(0);
/// The program makes its window: closing this one ends nothing any more.
static OPENS: AtomicBool = AtomicBool::new(false);

thread_local! {
    /// The picture with its words, ready for the screen.
    static READY: RefCell<Option<(HDC, i32, i32)>> = const { RefCell::new(None) };
}

pub(super) fn shown() -> bool {
    SHOWN.load(Ordering::Acquire) != 0
}

pub(super) fn tell(what: Tell) {
    let hwnd = HWND(SHOWN.load(Ordering::Acquire) as *mut _);
    if what == Tell::Opens {
        OPENS.store(true, Ordering::Release);
    }
    if hwnd.is_invalid() {
        return;
    }
    // SAFETY: a message without pointers; a window that is gone refuses it.
    unsafe {
        match what {
            // It has to stand above before the other one is on the screen.
            Tell::Opens => {
                let (none, wait) = (LPARAM(0), SMTO_ABORTIFHUNG);
                SendMessageTimeoutW(hwnd, TOLD_OPENS, WPARAM(0), none, wait, 500, None);
            }
            Tell::Over => {
                let _ = PostMessageW(Some(hwnd), TOLD_OVER, WPARAM(0), LPARAM(0));
            }
        }
    }
}
pub(super) fn run(over: mpsc::Receiver<()>) {
    let class = class();
    // SAFETY: this thread makes the window, runs its messages and ends it.
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let Some(hwnd) = open(&class) else { return };
        SHOWN.store(hwnd.0 as isize, Ordering::Release);
        // The wait may have ended while the picture was drawn.
        if over.try_recv() == Err(mpsc::TryRecvError::Disconnected) {
            let _ = DestroyWindow(hwnd);
        } else {
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = SetForegroundWindow(hwnd);
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            DispatchMessageW(&message);
        }
    }
    SHOWN.store(0, Ordering::Release);
}

/// Each profile has its own: a start finds the window of the start before it.
fn class() -> HSTRING {
    use sha2::Digest as _;
    let (_, cache) = crate::host_link::data_dirs();
    let hash = sha2::Sha256::digest(cache.to_string_lossy().to_lowercase().as_bytes());
    let name: String = hash[..8].iter().map(|byte| format!("{byte:02x}")).collect();
    HSTRING::from(format!("KaminADE.Waiting.{name}"))
}

/// This process was started by the person and may bring a window forward.
pub(super) fn come_forward() {
    // SAFETY: plain calls on a window that may be gone.
    unsafe {
        if let Ok(hwnd) = FindWindowW(&class(), None)
            && IsWindowVisible(hwnd).as_bool()
        {
            let _ = ShowWindow(hwnd, SW_RESTORE);
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

unsafe fn open(class: &HSTRING) -> Option<HWND> {
    let layout = crate::layout_store::on_disk();
    let (x, y, w, h, maximized) = unsafe { stand(layout.get("windowBounds")) };
    unsafe {
        let module = GetModuleHandleW(None).ok()?;
        let icon = LoadIconW(Some(module.into()), PCWSTR(1 as _)).unwrap_or_default();
        let kind = WNDCLASSW {
            lpfnWndProc: Some(answer),
            hInstance: module.into(),
            hIcon: icon,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            lpszClassName: PCWSTR(class.as_ptr()),
            ..Default::default()
        };
        RegisterClassW(&kind);
        let hwnd = CreateWindowExW(
            WS_EX_APPWINDOW,
            class,
            w!("KaminADE"),
            WS_POPUP | WS_SYSMENU | WS_MINIMIZEBOX,
            x,
            y,
            w,
            h,
            None,
            None,
            Some(module.into()),
            None,
        )
        .ok()?;
        if !maximized {
            let round = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                std::ptr::from_ref(&round).cast(),
                size_of_val(&round) as u32,
            );
        }
        let ready = prepare(&Wear::kept(&layout), hwnd, w, h);
        READY.set(ready.map(|dc| (dc, w, h)));
        Some(hwnd)
    }
}

unsafe extern "system" fn answer(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match message {
            WM_PAINT => {
                let mut paint = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &mut paint);
                if let Some((from, w, h)) = READY.with_borrow(|ready| *ready) {
                    let _ = BitBlt(dc, 0, 0, w, h, Some(from), 0, 0, SRCCOPY);
                }
                let _ = EndPaint(hwnd, &paint);
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_LBUTTONUP if on_cross(hwnd, l) => call_off(),
            WM_CLOSE => call_off(),
            TOLD_OPENS => {
                let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, keep);
                SetTimer(Some(hwnd), 1, LATE, None);
            }
            TOLD_OVER | WM_TIMER => {
                let _ = DestroyWindow(hwnd);
            }
            WM_DESTROY => PostQuitMessage(0),
            _ => return DefWindowProcW(hwnd, message, w, l),
        }
    }
    LRESULT(0)
}

unsafe fn on_cross(hwnd: HWND, l: LPARAM) -> bool {
    let (x, y) = (
        (l.0 & 0xffff) as i16 as f32,
        (l.0 >> 16 & 0xffff) as i16 as f32,
    );
    let mut client = RECT::default();
    unsafe {
        let _ = GetClientRect(hwnd, &mut client);
        let scale = GetDpiForWindow(hwnd).max(96) as f32 / 96.0;
        let near = 16.0 * scale;
        (x - (client.right as f32 - CROSS.0 * scale)).abs() < near
            && (y - CROSS.1 * scale).abs() < near
    }
}

/// The person does not want the program any more. It has opened and written
/// nothing yet; what it has started ends with it.
fn call_off() {
    if !OPENS.load(Ordering::Acquire) {
        crate::web::startup_log("[launch] called off by the person".into());
        crate::web::exit::hurry::end_now();
    }
}
