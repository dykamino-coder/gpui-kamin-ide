//! Platform window controls without changing the embedded engine or GPUI.

use crate::{
    app::Browser,
    origin::{ActionStart, Source},
    resize_request::{self, Target},
    viewport,
};
use gpui::{Context, Window, px, size};

#[derive(Clone, Copy)]
pub enum Command {
    Preset(u32),
    MaximizeOrRestore,
    Fullscreen,
}

impl Browser {
    pub fn preset(&mut self, width: u32, window: &mut Window, cx: &mut Context<Self>) {
        self.geometry_command(Command::Preset(width), window, cx);
    }

    /// All commands register their cause before touching the platform window.
    pub fn geometry_command(
        &mut self,
        command: Command,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let start = ActionStart::current(window, Source::WindowGeometry);
        let target = match command {
            Command::Preset(width) => {
                self.preset_width = Some(width);
                Target::Size(viewport::preset_window(
                    width,
                    window.viewport_size().height.into(),
                    self.folder.is_some(),
                    window.scale_factor(),
                ))
            }
            Command::MaximizeOrRestore => {
                self.preset_width = None;
                if window.is_fullscreen() {
                    Target::Fullscreen(false)
                } else {
                    Target::Maximized(!window.is_maximized())
                }
            }
            Command::Fullscreen => {
                self.preset_width = None;
                Target::Fullscreen(!window.is_fullscreen())
            }
        };
        resize_request::replace(&mut self.resize_request, target, start);
        match command {
            Command::Preset(_) => {
                if window.is_maximized() || window.is_fullscreen() {
                    maximize_or_restore(window);
                }
                if let Target::Size((width, height)) = target {
                    window.resize(size(px(width), px(height)));
                }
                self.resize(window, cx);
            }
            Command::MaximizeOrRestore => maximize_or_restore(window),
            Command::Fullscreen => window.toggle_fullscreen(),
        }
    }
}

fn maximize_or_restore(window: &Window) {
    if window.is_fullscreen() {
        window.toggle_fullscreen();
    } else if window.is_maximized() {
        restore(window);
    } else {
        window.zoom_window();
    }
}

#[cfg(windows)]
fn restore(window: &Window) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{SW_RESTORE, ShowWindowAsync},
    };

    if let Ok(handle) = HasWindowHandle::window_handle(window)
        && let RawWindowHandle::Win32(handle) = handle.as_raw()
    {
        // GPUI's Windows zoom operation only maximizes; restoring uses the same owner HWND.
        unsafe {
            let _ = ShowWindowAsync(HWND(handle.hwnd.get() as *mut _), SW_RESTORE);
        }
    }
}

#[cfg(not(windows))]
fn restore(window: &Window) {
    window.zoom_window();
}
