#![cfg(target_os = "windows")]

mod clipboard;
mod destination_list;
mod dialog;
mod direct_manipulation;
mod direct_write;
mod directx_atlas;
mod directx_devices;
mod directx_renderer;
mod dispatcher;
mod display;
mod events;
mod frame_request;
// KaminIDE patch: typed per-platform DXGI policy and adapter identity.
mod gpu_adapter;
mod gpu_context;
mod idle;
mod keyboard;
#[cfg(test)]
mod ligature_tests;
mod platform;
// KaminIDE patch: one observer of accepted presentations, without a timer.
mod presentation;
pub use presentation::{Presentation, observe_presentations, presentation_interval};
mod system_notifications;
mod system_settings;
mod util;
mod vsync;
mod window;
mod wrapper;

pub use clipboard::try_write_clipboard_text;
pub(crate) use clipboard::*;
pub(crate) use destination_list::*;
pub(crate) use direct_write::*;
pub(crate) use directx_atlas::*;
pub(crate) use directx_devices::*;
pub(crate) use directx_renderer::*;
pub(crate) use dispatcher::*;
pub(crate) use display::*;
pub(crate) use events::*;
pub(crate) use frame_request::{DrawCoordinator, FrameDemand, FramePacer, post_frame_request};
pub(crate) use keyboard::*;
pub(crate) use platform::*;
pub(crate) use system_notifications::*;
pub(crate) use system_settings::*;
pub(crate) use util::*;
pub(crate) use vsync::*;
pub(crate) use window::*;
pub(crate) use wrapper::*;

pub use events::RESIZE_PRESENTATION_BOOST;
// KaminIDE patch: the UI scale changes the client, never desktop placement.
pub use events::zoom::{initial_ui_scale, request_ui_scale, set_initial_ui_scale, system_text_scale};
// KaminIDE patch: reversible Windows shutdown notification.
pub use platform::{WindowFonts, WindowsPlatform, on_session_query};
// KaminIDE patch: the application of this platform, without the facade crate that
// resolves (and pins) the dependencies of every other one.
/// The GPUI application on the Windows platform.
pub fn application() -> gpui::Application {
    let platform = WindowsPlatform::new(false).expect("failed to initialize Windows platform");
    gpui::Application::with_platform(std::rc::Rc::new(platform))
}
pub use window::first_frame::{Composition, FirstFrame, LaunchPlacement};
// KaminIDE patch: kept group images that differed from their redraw.
pub use directx_renderer::group_scrub_mismatches;
// KaminIDE patch: stand-only whole-frame check of damage redraw.
pub use directx_renderer::{damage_audit_mismatches, set_damage_audit};
pub use gpu_adapter::{GpuAdapterInfo, GpuAdapterPreference, gpu_adapters};

pub(crate) use windows::Win32::Foundation::HWND;
