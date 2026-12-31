//! Полный текст уведомлений остаётся в канале Logs после закрытия карточки.

use crate::{output_log::OutputChannels, root::RootView, ui::toasts::Toast};

fn record(output: &mut OutputChannels, toast: &Toast) {
    if toast.id == Toast::UNSENT_ID {
        return;
    }
    let title = toast.title.as_deref().unwrap_or("Notification");
    let text = format!("[{}] {title}\n{}\n\n", toast.severity, toast.message);
    output.apply("shell", "Notifications", "append", Some(&text));
}

impl RootView {
    pub(crate) fn record_toast(&mut self, toast: &Toast) {
        record(&mut self.output, toast);
    }

    pub(crate) fn show_toast_details(&mut self, id: String) {
        self.output.apply("shell", "Notifications", "show", None);
        self.cz.customize_open = true;
        self.cz.customize_panel = "logs";
        self.cz.log_filter_value.clear();
        self.cz.log_filter_gen = self.cz.log_filter_gen.wrapping_add(1);
        self.cz.log_filter_input = None;
        self.cz.log_filter_sub = None;
        self.cz.log_filter_panel = "";
        if !id.is_empty() {
            self.dismiss_toast(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn complete_error_survives_card_removal_in_existing_logs() {
        let mut output = OutputChannels::default();
        let toast = Toast {
            id: "failed-tool".into(),
            severity: "error".into(),
            title: Some("PowerShell — Get-Item missing".into()),
            message: "Exit code 1: Cannot find path\n\nFull diagnostic\nlast line".into(),
            duration_ms: Some(1),
            ..Default::default()
        };
        record(&mut output, &toast);
        drop(toast);
        output.apply("shell", "Notifications", "show", None);
        let log = output.active_channel().unwrap();
        assert_eq!(log.key, "shell::Notifications");
        assert!(log.buffer.contains("[error] PowerShell — Get-Item missing"));
        assert!(log.buffer.ends_with("Full diagnostic\nlast line\n\n"));
    }
}
