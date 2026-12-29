//! One client scale for native content, terminal cells and CEF. Window
//! placement stays in desktop units. Only a committed choice touches disk.

use gpui::{App, Window};
use std::sync::LazyLock;

pub(crate) const MIN: u16 = 85;
pub(crate) const MAX: u16 = 150;
const KEY: &str = "interfaceScale";

static START: LazyLock<Scale> = LazyLock::new(|| {
    #[cfg(windows)]
    let (system, saved) = (
        gpui_windows::system_text_scale(),
        crate::layout_store::load_raw_key(KEY).and_then(|value| value.as_u64()),
    );
    #[cfg(not(windows))]
    let (system, saved) = (100, None);
    Scale::new(system, saved)
});

/// Called before opening the main window to avoid a frame at the wrong scale.
pub(crate) fn start() {
    #[cfg(windows)]
    gpui_windows::set_initial_ui_scale(START.value());
}

#[derive(Clone, Copy)]
pub(crate) struct Scale {
    system: u16,
    choice: Option<u16>,
    sent: u16,
}

impl Scale {
    fn new(system: u16, saved: Option<u64>) -> Self {
        let system = system.clamp(MIN, MAX);
        let choice = saved
            .and_then(|v| u16::try_from(v).ok())
            .filter(|v| (MIN..=MAX).contains(v));
        Self {
            system,
            choice,
            sent: choice.unwrap_or(system),
        }
    }

    pub(crate) fn initial() -> Self {
        *START
    }

    pub(crate) fn value(self) -> u16 {
        self.choice.unwrap_or(self.system)
    }

    pub(crate) fn system(self) -> u16 {
        self.system
    }

    pub(crate) fn automatic(self) -> bool {
        self.choice.is_none()
    }

    pub(crate) fn change(&mut self, choice: Option<u16>, keep: bool, cx: &mut App) {
        if choice.is_some_and(|v| !(MIN..=MAX).contains(&v)) {
            return;
        }
        let before = self.value();
        #[cfg(windows)]
        if choice.is_none() {
            self.system = gpui_windows::system_text_scale().clamp(MIN, MAX);
        }
        self.choice = choice;
        if keep {
            crate::layout_store::save_patch(serde_json::json!({ KEY: choice }));
        }
        if self.value() != before {
            #[cfg(windows)]
            gpui_windows::set_initial_ui_scale(self.value());
            crate::toast::rescale(cx);
        }
    }

    pub(crate) fn apply(&mut self, window: &Window) {
        let size = self.value();
        if self.sent != size && request(window, size) {
            self.sent = size;
        }
    }
}

fn request(window: &Window, size: u16) -> bool {
    #[cfg(windows)]
    {
        gpui_windows::request_ui_scale(window, size)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, size);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_valid_choice_survives_a_change_of_system_size() {
        assert_eq!(Scale::new(225, None).value(), 150);
        for system in [100, 137, 150] {
            for choice in [None, Some(84), Some(151), Some(u64::MAX)] {
                let size = Scale::new(system, choice);
                assert!(size.automatic());
                assert_eq!(size.value(), system);
            }
            for percent in 85..=150 {
                let size = Scale::new(system, Some(percent));
                assert!(!size.automatic());
                assert_eq!(u64::from(size.value()), percent);
                assert_eq!(size.sent, size.value());
            }
        }
    }
}
