//! File names and folders are plain text, never dialog markup.
use super::*;
use serde::Deserialize;

#[derive(Clone, PartialEq, Deserialize)]
pub struct Question {
    extension: String,
    files: Vec<Target>,
}

#[derive(Clone, PartialEq, Deserialize)]
struct Target {
    path: String,
    action: String,
}

impl Question {
    pub(crate) fn modal(payload: &serde_json::Value, ticket: u64) -> Option<Modal> {
        let question: Self = serde_json::from_value(payload.clone()).ok()?;
        let count = question.files.len();
        if count == 0 || question.extension.is_empty() {
            return None;
        }
        Some(Modal {
            title: "Apply workspace changes?".into(),
            body: format!(
                "{} requests {} change{}",
                question.extension,
                count,
                if count == 1 { "" } else { "s" }
            )
            .into(),
            confirm_label: "Apply".into(),
            danger: true,
            prompt: None,
            cancel_label: None,
            placeholder: None,
            validate: None,
            action: ModalAction::WorkspaceEdit(ticket, std::sync::Arc::new(question)),
        })
    }

    pub(super) fn render(&self, ticket: u64, p: &Palette) -> AnyElement {
        div()
            .id(("workspace-changes", ticket as usize))
            .max_h(px(240.0))
            .overflow_y_scroll()
            .overflow_x_scroll()
            .children(self.files.iter().map(|target| {
                let (name, folder) = target.split();
                div()
                    .mt(px(m::SPACE_3))
                    .child(
                        div()
                            .text_color(rgba(p.text_primary))
                            .font_weight(gpui::FontWeight::BOLD)
                            .child(name.to_owned()),
                    )
                    .child(div().child(folder.to_owned()))
                    .child(div().child(target.action.clone()))
            }))
            .into_any_element()
    }
}

impl Target {
    fn split(&self) -> (&str, &str) {
        self.path.rfind(['/', '\\']).map_or((&self.path, ""), |i| {
            (&self.path[i + 1..], &self.path[..=i])
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filenames_first_and_cancel_by_default() {
        let payload = json!({"extension":"test.writer","files":[
            {"path":r"C:\long path\one.txt","action":"Delete"},
            {"path":"/dir/two.txt","action":"Create"}
        ]});
        let m = Question::modal(&payload, 45).unwrap();
        assert_eq!(m.default_button(), "modal-cancel");
        assert_eq!(&*m.body, "test.writer requests 2 changes");
        let ModalAction::WorkspaceEdit(45, q) = m.action else {
            panic!()
        };
        assert_eq!(q.files[0].split(), ("one.txt", "C:\\long path\\"));
        assert_eq!(q.files[1].split(), ("two.txt", "/dir/"));
        assert!(Question::modal(&json!({"extension":"test","files":[]}), 2).is_none());
    }
}
