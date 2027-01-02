//! The window of the wait. Nothing of the program runs yet, so it has its own
//! thread and its own messages.

use super::front::class;
use super::ring::sign::CROSS;
use super::scene::Scene;
use super::{Tell, kept, stand};
use std::cell::RefCell;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::time::Instant;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, HSTRING, PCWSTR, Result, w};

const TOLD_OVER: u32 = WM_APP + 1;
const TOLD_CHANGED: u32 = WM_APP + 2;
const LONG: usize = 1;

pub(super) static SHOWN: AtomicIsize = AtomicIsize::new(0);

thread_local! {
    static SCENE: RefCell<Option<Scene>> = const { RefCell::new(None) };
}

fn scene(act: impl FnOnce(&mut Scene) -> Result<()>) {
    SCENE.with_borrow_mut(|slot| {
        if let Some(scene) = slot
            && let Err(error) = act(scene)
        {
            eprintln!("[launch] the start picture failed: {error}");
        }
    });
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

/// Makes the picture at once and shows it when `wait` says so.
pub(super) fn run(wait: impl FnOnce() -> bool, over: impl Fn() -> bool) {
    let class = class();
    // SAFETY: this thread makes the window, runs its messages and ends it.
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let (place, dark) = stand::appearance();
        let origin = place.as_ref().and_then(|p| p.maximized_origin());
        let Some(hwnd) = open(&class, origin) else {
            return;
        };
        // In its place, but not seen before the picture is there and wanted.
        cloak(hwnd, true);
        stand::show(hwnd, place);
        match Scene::new(hwnd, dark) {
            Ok(scene) => SCENE.set(Some(scene)),
            Err(error) => eprintln!("[launch] no start picture: {error}"),
        }
        scene(|scene| scene.draw(hwnd));
        SHOWN.store(hwnd.0 as isize, Ordering::Release);
        let there = SCENE.with_borrow(|it| it.as_ref().is_some_and(Scene::is_drawn));
        // The wait may have ended while the picture was drawn.
        let shown = (there && wait() && !over())
            .then(Instant::now)
            .filter(|now| kept::show(*now));
        if shown.is_none() {
            let _ = DestroyWindow(hwnd);
        } else {
            // The stage may be another one since the words were written.
            scene(|scene| {
                scene.began = shown;
                scene.say()
            });
            super::heard::UP.store(super::moves(), Ordering::Relaxed);
            cloak(hwnd, false);
            crate::web::startup_log("[start] ring shown".into());
            SetTimer(Some(hwnd), LONG, 4000, None);
            quietly();
            scene(|scene| {
                scene.answer();
                Ok(())
            });
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            DispatchMessageW(&message);
        }
    }
    SHOWN.store(0, Ordering::Release);
    // Released while the thread still answers for them.
    SCENE.set(None);
}

/// The rest is no hurry: the window of the program comes first.
fn quietly() {
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
    };
    // SAFETY: lowers only the priority of this thread.
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
}

unsafe fn cloak(hwnd: HWND, hidden: bool) {
    unsafe { set(hwnd, DWMWA_CLOAK, hidden) };
}

unsafe fn set(hwnd: HWND, what: DWMWINDOWATTRIBUTE, on: bool) {
    let value = BOOL::from(on);
    // SAFETY: this thread owns the window and DWM copies the value.
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            what,
            std::ptr::from_ref(&value).cast(),
            size_of_val(&value) as u32,
        );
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
        let hwnd = CreateWindowExW(
            // The picture belongs to the compositor: no second one in memory.
            WS_EX_NOACTIVATE | WS_EX_NOREDIRECTIONBITMAP,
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
        .ok()?;
        // It is replaced by a window that looks the same: no farewell of its own.
        set(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, true);
        Some(hwnd)
    }
}

unsafe extern "system" fn answer(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match message {
            WM_NCCALCSIZE if w.0 != 0 => return stand::client(hwnd, w, l),
            WM_NCHITTEST => return LRESULT(HTCLIENT as isize),
            WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
            WM_SIZE => {
                // Another scale or screen. The first size comes before the scene.
                scene(|scene| {
                    scene.draw(hwnd)?;
                    scene.commit()
                });
            }
            WM_TIMER if w.0 == LONG => {
                let _ = KillTimer(Some(hwnd), LONG);
                scene(|scene| {
                    scene.long = true;
                    scene.say()
                });
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_LBUTTONUP if on_cross(hwnd, l) => close(hwnd),
            WM_CLOSE => close(hwnd),
            TOLD_CHANGED => scene(Scene::say),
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
