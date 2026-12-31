//! The window itself. Nothing of the program runs yet, so it has its own thread
//! and its own messages.

use super::Tell;
use super::picture::{CROSS, Wear};
use super::stand;
use super::words::{Picture, prepare};
use std::cell::{OnceCell, RefCell};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::mpsc;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, w};

const TOLD_OVER: u32 = WM_APP + 1;
const TOLD_CHANGED: u32 = WM_APP + 2;

static SHOWN: AtomicIsize = AtomicIsize::new(0);

thread_local! {
    static WEAR: OnceCell<Wear> = const { OnceCell::new() };
    static READY: RefCell<Option<Picture>> = const { RefCell::new(None) };
}

pub(super) fn tell(what: Tell) {
    let message = match what {
        Tell::Over => TOLD_OVER,
        Tell::Changed => TOLD_CHANGED,
    };
    let hwnd = SHOWN.load(Ordering::Acquire);
    if hwnd != 0 {
        // SAFETY: a posted message; a window that is gone refuses it.
        let _ = unsafe { PostMessageW(Some(HWND(hwnd as *mut _)), message, WPARAM(0), LPARAM(0)) };
    }
}

pub(super) fn run(over: mpsc::Receiver<()>) {
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
    };
    // SAFETY: lower only this thread's priority while the main window starts.
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
    let class = class();
    // SAFETY: this thread makes the window, runs its messages and ends it.
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let (place, wear) = stand::appearance();
        let origin = place.as_ref().and_then(|p| p.maximized_origin());
        let Some(hwnd) = open(&class, origin) else {
            return;
        };
        WEAR.with(|slot| {
            let _ = slot.set(wear);
        });
        SHOWN.store(hwnd.0 as isize, Ordering::Release);
        // The wait may have ended while the picture was drawn.
        if over.try_recv() == Err(mpsc::TryRecvError::Disconnected) {
            let _ = DestroyWindow(hwnd);
        } else {
            stand::show(hwnd, place);
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            DispatchMessageW(&message);
        }
    }
    SHOWN.store(0, Ordering::Release);
    // Release GDI resources before Windows starts tearing down this thread.
    READY.set(None);
}

/// Each profile has its own: a start finds the window of the start before it.
fn class() -> HSTRING {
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

unsafe fn open(class: &HSTRING, maximized: Option<(i32, i32)>) -> Option<HWND> {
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
        // Without WS_MAXIMIZEBOX Windows maximizes over the taskbar.
        let mut style = WS_THICKFRAME | WS_SYSMENU | WS_MAXIMIZEBOX;
        if maximized.is_some() {
            style |= WS_MAXIMIZE;
        }
        let (x, y) = maximized.unwrap_or((CW_USEDEFAULT, CW_USEDEFAULT));
        CreateWindowExW(
            WS_EX_NOACTIVATE,
            class,
            w!("KaminADE"),
            style,
            x,
            y,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            None,
            None,
            Some(module.into()),
            None,
        )
        .ok()
    }
}

unsafe extern "system" fn answer(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match message {
            WM_NCCALCSIZE if w.0 != 0 => return stand::client(hwnd, w, l),
            WM_NCHITTEST => return LRESULT(HTCLIENT as isize),
            WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
            WM_SIZE => READY.set(None),
            WM_PAINT => {
                let mut paint = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &mut paint);
                READY.with_borrow_mut(|ready| {
                    if ready.is_none() {
                        let mut area = RECT::default();
                        if GetClientRect(hwnd, &mut area).is_ok()
                            && area.right > 0
                            && area.bottom > 0
                        {
                            *ready = WEAR
                                .with(|wear| prepare(wear.get()?, hwnd, area.right, area.bottom));
                        }
                    }
                    if let Some(picture) = ready {
                        picture.paint(dc);
                    }
                });
                let _ = EndPaint(hwnd, &paint);
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_LBUTTONUP if on_cross(hwnd, l) => close(hwnd),
            WM_CLOSE => close(hwnd),
            TOLD_CHANGED => {
                let _ = InvalidateRect(Some(hwnd), None, false);
            }
            TOLD_OVER => {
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

fn close(hwnd: HWND) {
    let stage = super::STAGE.lock().unwrap_or_else(|e| e.into_inner());
    if stage.can_cancel() {
        crate::web::exit::hurry::end_now();
    } else {
        drop(stage);
        // SAFETY: the waiting window belongs to this thread.
        let _ = unsafe { DestroyWindow(hwnd) };
    }
}
