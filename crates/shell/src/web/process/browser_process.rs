//! What the browser process of CEF asks of its host.

use cef::rc::*;
use cef::*;

cef::wrap_browser_process_handler! {
    pub(super) struct KaminBrowserProcess;
    impl BrowserProcessHandler {
        /// Pages are drawn by the GPU process and shown by our window, which opens
        /// their frames as shared textures. A texture opens only on the adapter that
        /// made it, so the GPU process is told to use the adapter of the window.
        /// Chromium reads the switch in the GPU process and does not pass it down
        /// from the browser process, so it is set here, at each launch: after a
        /// driver update the same adapter has another LUID.
        fn on_before_child_process_launch(&self, command_line: Option<&mut CommandLine>) {
            let Some(line) = command_line else { return };
            let kind = CefString::from(&line.switch_value(Some(&"type".into()))).to_string();
            if kind == "renderer" {
                crate::web::diag_sink::emit_line("[cef] page process starts".into());
            }
            if kind != "gpu-process" {
                return;
            }
            #[cfg(windows)]
            if let Some(luid) = crate::startup::window_adapter_luid() {
                line.append_switch_with_value(
                    Some(&"use-adapter-luid".into()),
                    Some(&luid.as_str().into()),
                );
                crate::web::diag_sink::emit_line(format!("[cef] gpu-process adapter luid={luid}"));
            }
        }

        /// Новый процесс KaminIDE постучался в наш профиль (`cef_browser_process_
        /// handler.h:100-122`). По умолчанию CEF открыл бы здесь окно Chromium
        /// «New Tab» (воспроизведено); новый процесс сам
        /// покажет своё окно и восстановится — нам делать нечего.
        fn on_already_running_app_relaunch(
            &self,
            _command_line: Option<&mut CommandLine>,
            _current_directory: Option<&CefString>,
        ) -> ::std::os::raw::c_int {
            crate::web::diag_sink::emit_line("[cef] already-running relaunch handled".into());
            1
        }
    }
}
