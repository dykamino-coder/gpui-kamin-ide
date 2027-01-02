//! The window of the wait. Nothing of the program runs yet, so it has its own
//! thread, its own messages and a graphics device of its own: the one made of
//! software, which is there at once and wakes no driver.

use super::kept::{self, Kept};
use super::ring::{
    art::{Stand, State},
    sign::CROSS,
    tree::Tree,
    words::{Said, Writer},
};
use super::{Tell, stand};
use std::cell::RefCell;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::Instant;
use windows::Win32::Foundation::{HMODULE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, HSTRING, Interface as _, PCWSTR, Result, w};

const TOLD_OVER: u32 = WM_APP + 1;
const TOLD_CHANGED: u32 = WM_APP + 2;
const LONG: usize = 1;

static SHOWN: AtomicIsize = AtomicIsize::new(0);

thread_local! {
    static SCENE: RefCell<Option<Scene>> = const { RefCell::new(None) };
}

/// The ring in this window.
struct Scene {
    d3d: ID3D11Device,
    device: IDCompositionDevice,
    target: IDCompositionTarget,
    writer: Writer,
    /// Where the green layers are waited for.
    green: Option<Sender<State>>,
    dark: bool,
    /// When it came up.
    began: Option<Instant>,
    drawn: Option<(Stand, Tree)>,
    /// The start takes long.
    long: bool,
}

impl Scene {
    fn new(hwnd: HWND, dark: bool) -> Result<Self> {
        let mut d3d = None;
        // SAFETY: plain calls; the thread that owns the window makes them.
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_WARP,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_SINGLETHREADED,
                None,
                D3D11_SDK_VERSION,
                Some(&mut d3d),
                None,
                None,
            )?;
            let d3d: ID3D11Device = d3d.ok_or_else(windows::core::Error::from_thread)?;
            let device: IDCompositionDevice =
                DCompositionCreateDevice(&d3d.cast::<IDXGIDevice>()?)?;
            let target = device.CreateTargetForHwnd(hwnd, true)?;
            Ok(Self {
                d3d,
                device,
                target,
                writer: Writer::new(crate::startup::GEIST)?,
                green: None,
                dark,
                began: None,
                drawn: None,
                long: false,
            })
        }
    }

    fn said(&self) -> Said {
        let stage = *super::STAGE.lock().unwrap_or_else(|e| e.into_inner());
        stage.words(self.long)
    }

    /// The whole picture for the size the window has now.
    fn draw(&mut self, hwnd: HWND) -> Result<()> {
        let Some(stand) = stand::of(hwnd, self.dark) else {
            return Ok(());
        };
        if self.drawn.as_ref().is_some_and(|(at, _)| *at == stand) {
            return Ok(());
        }
        let loads = stand.state(false);
        let since = self.began.map_or(0.0, |at| at.elapsed().as_secs_f64());
        let moves = super::moves();
        let mut tree = Tree::new(&self.device, &self.d3d, stand.window, &loads, since, moves)?;
        let (words, signs) = self.write(stand)?;
        tree.say(&words, &signs)?;
        // SAFETY: both belong to this device.
        unsafe { self.target.SetRoot(&tree.root)? };
        let (green, ready) = channel();
        self.green = Some(green);
        kept::keep(Kept {
            began: self.began,
            stand,
            loads,
            ready,
            words,
            signs,
        });
        self.drawn = Some((stand, tree));
        if self.began.is_some() {
            self.answer();
        }
        Ok(())
    }

    /// What the window of the program needs for its answer.
    fn answer(&mut self) {
        if let (Some((stand, _)), Some(green)) = (&self.drawn, self.green.take()) {
            // Nobody may be waiting any more.
            let _ = green.send(stand.state(true));
        }
    }

    fn write(&self, stand: Stand) -> Result<(super::Layer, Vec<super::Layer>)> {
        let (words, sign) = self.writer.picture(stand, self.said())?;
        let signs = stand.sign(sign).into_iter().chain([stand.cross()]);
        Ok((words, signs.collect()))
    }

    /// The reason of the wait has changed.
    fn say(&mut self) -> Result<()> {
        let Some((stand, _)) = self.drawn else {
            return Ok(());
        };
        let (words, signs) = self.write(stand)?;
        if let Some((_, tree)) = &mut self.drawn {
            tree.say(&words, &signs)?;
            tree.commit()?;
        }
        kept::add(|kept| (kept.words, kept.signs) = (words, signs));
        Ok(())
    }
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
        let there = SCENE.with_borrow(|it| it.as_ref().is_some_and(|it| it.drawn.is_some()));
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
                    (scene.drawn.as_ref()).map_or(Ok(()), |(_, tree)| tree.commit())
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
