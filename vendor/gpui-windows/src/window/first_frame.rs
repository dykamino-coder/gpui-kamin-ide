//! KaminIDE patch: hand over from a launch window on another thread.
//! Give the real window its final placement and let it draw, but keep its
//! empty surface out of the compositor until the first picture is ready.

use super::*;
use std::cell::OnceCell;
use windows::Win32::Graphics::DirectComposition::{IDCompositionDevice, IDCompositionVisual};

type Target = OnceCell<Weak<WindowsWindowInner>>;

thread_local! {
    static NEXT: Cell<Weak<Target>> = Cell::default();
}

/// Handoff from a startup notice to a window on this UI thread.
pub struct FirstFrame(Rc<Target>);

/// Choose the monitor before creating a launch notice. SW_SHOWMAXIMIZED
/// activates even a disabled window, so it must be born maximized there.
pub struct LaunchPlacement {
    display: WindowsDisplay,
    bounds: WindowBounds,
}

impl LaunchPlacement {
    pub fn choose(
        scale: Option<f32>,
        choose: impl FnOnce(
            &[Rc<dyn PlatformDisplay>],
            Option<Bounds<Pixels>>,
        ) -> (WindowBounds, Option<DisplayId>),
    ) -> Option<Self> {
        let primary = WindowsDisplay::primary_monitor(scale);
        let (bounds, id) = choose(
            &WindowsDisplay::displays(scale),
            primary.map(|display| display.visible_bounds()),
        );
        let display = id
            .and_then(|id| WindowsDisplay::new(id, scale))
            .or(primary)?;
        Some(Self { display, bounds })
    }

    pub fn maximized_origin(&self) -> Option<(i32, i32)> {
        let point = self.display.physical_bounds().origin;
        matches!(self.bounds, WindowBounds::Maximized(_)).then_some((point.x.0, point.y.0))
    }

    pub fn placement(self, hwnd: HWND) -> Result<WINDOWPLACEMENT> {
        // As in WM_CREATE for a GPUI window with a custom caption, recalculate
        // the client area before measuring the invisible resize borders.
        crate::events::notify_frame_changed(hwnd);
        let border = WindowBorderOffset::default();
        border.update(hwnd)?;
        let mut place =
            retrieve_window_placement(hwnd, self.display, self.bounds.get_bounds(), &border)?;
        place.showCmd = SW_SHOWNA.0 as u32;
        Ok(place)
    }
}

/// The picture of a window as the compositor has it. Something can be laid over
/// `content` under `root`, and is committed by who lays it. Its pictures belong
/// to a device of their own: what that of the window has taken it never gives back.
pub struct Composition {
    pub device: IDCompositionDevice,
    pub root: IDCompositionVisual,
    pub content: IDCompositionVisual,
    /// Of the client area, in pixels.
    pub size: (u32, u32),
    /// Pixels for one of gpui.
    pub scale: f32,
}

impl FirstFrame {
    /// On the thread of the window. `None`: it has none, or is drawn without one.
    pub fn composition(&self) -> Option<Composition> {
        let window = self.0.get().and_then(Weak::upgrade)?;
        let size = self.size()?;
        let scale = window.state.scale_factor.get();
        let renderer = window.state.renderer.try_borrow().ok()?;
        renderer.composition(size, scale)
    }

    /// Of the client area, in pixels.
    pub fn size(&self) -> Option<(u32, u32)> {
        let window = self.0.get().and_then(Weak::upgrade)?;
        let mut area = RECT::default();
        // SAFETY: a query for a live window; the rectangle is a local.
        unsafe { GetClientRect(window.hwnd, &mut area) }.ok()?;
        Some((area.right as u32, area.bottom as u32))
    }

    /// Defer the next visible window on this UI thread only.
    pub fn defer() -> Self {
        let target = Rc::new(Target::new());
        NEXT.set(Rc::downgrade(&target));
        Self(target)
    }

    pub(super) fn attach(&self, window: &Rc<WindowsWindowInner>) {
        let _ = self.0.set(Rc::downgrade(window));
        cloak(window.hwnd, true).log_err();
    }

    /// True only when a frame has retired and Windows shows the surface.
    /// The caller keeps its notice and retries on a failed handoff.
    pub fn reveal(&self, focus: bool, accept: impl FnOnce() -> bool) -> bool {
        let Some(window) = self.0.get().and_then(Weak::upgrade) else {
            return false;
        };
        let ready = window
            .state
            .renderer
            .try_borrow()
            .is_ok_and(|renderer| renderer.frame_retired());
        let hwnd = window.hwnd;
        if !ready || cloak(hwnd, false).is_err() || !visible(hwnd) || !accept() {
            return false;
        }
        // SAFETY: this thread owns the window. No renderer borrow crosses
        // these calls, which may deliver messages synchronously.
        unsafe {
            let _ = EnableWindow(hwnd, true);
            // Windows may leave another application in front. Give this
            // thread its input target for when the person returns.
            if focus && !SetForegroundWindow(hwnd).as_bool() {
                let _ = SetActiveWindow(hwnd);
                let _ = SetFocus(Some(hwnd));
            }
        }
        true
    }
}

pub(super) fn take() -> Option<FirstFrame> {
    NEXT.take().upgrade().map(FirstFrame)
}

fn visible(hwnd: HWND) -> bool {
    let mut hidden = 0u32;
    // SAFETY: DWM writes one DWORD to the supplied buffer.
    unsafe {
        IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
            && DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                std::ptr::from_mut(&mut hidden).cast(),
                size_of_val(&hidden) as u32,
            )
            .is_ok()
            && hidden == 0
    }
}

fn cloak(hwnd: HWND, hidden: bool) -> windows::core::Result<()> {
    let value = BOOL::from(hidden);
    // SAFETY: the UI thread owns this window and DWM copies the BOOL.
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_CLOAK,
            std::ptr::from_ref(&value).cast(),
            size_of_val(&value) as u32,
        )
    }
}
