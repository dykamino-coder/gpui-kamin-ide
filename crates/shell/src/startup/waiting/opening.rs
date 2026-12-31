//! Window creation and the first Present can block the UI thread itself.
//! The deadline starts after profile acquisition and ends before the first key.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DWM_CLOAKED_SHELL, DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

const LIMIT: Duration = Duration::from_secs(30);

pub(crate) struct Opening {
    settled: Arc<AtomicBool>,
    _deadline: gpui::Task<()>,
}

impl Opening {
    pub(crate) fn begin(cx: &gpui::AsyncApp) -> Self {
        let settled = Arc::new(AtomicBool::new(false));
        let claim = settled.clone();
        let executor = cx.background_executor().clone();
        let deadline = cx.background_executor().spawn(async move {
            loop {
                executor.timer(LIMIT).await;
                if !away() {
                    break;
                }
            }
            if take(&claim) {
                fail("first picture did not become visible");
            }
        });
        Self {
            settled,
            _deadline: deadline,
        }
    }

    pub(super) fn reveal(&self, first: &gpui_windows::FirstFrame, focus: bool) -> bool {
        // A blocked Present may return behind the error dialog. Leave the
        // window cloaked in that case, and check again before enabling input.
        self.settled.load(Ordering::Acquire) || first.reveal(focus, || take(&self.settled))
    }

    pub(crate) fn failed(&self, error: &anyhow::Error) {
        if take(&self.settled) {
            fail(&format!("{error:#}"));
        }
    }
}

// The deadline and the handoff can coincide. Once the error is on screen
// a late picture must never enable the window behind it, or vice versa.
fn take(settled: &AtomicBool) -> bool {
    !settled.swap(true, Ordering::AcqRel)
}

/// Minimising or switching virtual desktops is not a drawing failure.
fn away() -> bool {
    let hwnd = HWND(crate::overlay::MAIN_HWND.load(Ordering::Relaxed) as *mut _);
    let mut hidden = 0u32;
    // SAFETY: queries only. DWM copies one DWORD into the buffer.
    unsafe {
        IsIconic(hwnd).as_bool()
            || (DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                std::ptr::from_mut(&mut hidden).cast(),
                size_of_val(&hidden) as u32,
            )
            .is_ok()
                && hidden & DWM_CLOAKED_SHELL != 0)
    }
}

fn fail(reason: &str) -> ! {
    super::over();
    crate::web::startup_log(format!("[boot] cannot open main window: {reason}"));
    // SAFETY: no usable main window. The strings are static and the dialog
    // runs on the calling thread even when the rendering thread has stopped.
    unsafe {
        MessageBoxW(
            None,
            w!("KaminADE could not show its window. Close this message and start KaminADE again."),
            w!("KaminADE"),
            MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
        );
    }
    std::process::exit(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_late_frame_and_the_deadline_cannot_both_win() {
        let settled = AtomicBool::new(false);
        assert!(take(&settled));
        assert!(!take(&settled));
    }
}
