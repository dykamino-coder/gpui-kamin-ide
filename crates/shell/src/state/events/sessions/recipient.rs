//! Preserve text typed before the host names a new or neighbouring chat.
use crate::{root::RootView, ui::toasts::Toast, web::held};

impl RootView {
    pub(crate) fn await_recipient(&self, method: &str, args: &[serde_json::Value]) -> Option<u64> {
        match method {
            "kamin:sessions:newSession"
            | "kamin:sessions:newNoFolderSession"
            | "kamin:sessions:newSessionInFolder" => Some(held::await_recipient()),
            "kamin:sessions:deactivate" | "kamin:sessions:closeUnpinned" => {
                let snap = self.sessions.as_ref()?;
                let id = snap.active_session_id.as_deref()?;
                let closes = if method.ends_with(":deactivate") {
                    args.first()?.as_str()? == id
                } else {
                    snap.sessions.iter().any(|s| s.id == id && !s.pinned)
                };
                closes.then(held::await_recipient)
            }
            _ => None,
        }
    }

    pub(crate) fn accept_recipient(&mut self, number: u64, chat: Option<&str>) {
        let Some(text) = held::recipient(number, chat) else {
            return;
        };
        self.return_unsent(text);
    }

    pub(super) fn return_unsent(&mut self, text: String) {
        let kept = &mut self.session_select.uncopied;
        if !kept.is_empty() {
            kept.push('\n');
        }
        kept.push_str(&text);
        let mut chars = kept.chars();
        let mut preview: String = chars
            .by_ref()
            .take(60)
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        if chars.next().is_some() {
            preview.push_str("...");
        }
        self.push_toast(Toast {
            id: Toast::UNSENT_ID.into(),
            sticky: true,
            severity: "warning".into(),
            title: Some("Your text was not sent".into()),
            message: format!("No chat was open for this text.\nCopy it before closing this window.\n\"{preview}\""),
            actions: vec!["Copy text".into()],
            ..Default::default()
        });
    }
}
