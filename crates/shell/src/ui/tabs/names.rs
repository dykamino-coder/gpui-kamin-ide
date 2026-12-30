//! Titles for the whole set of chat tabs, including sleeping pins and overflow.
//! The sidebar already shows the project above the name. Never rename the chat.

use crate::colors::rgba;
use crate::ui::sessions_list::project_name;
use gpui::prelude::*;
use gpui::{Div, div, px};
use kamin_model::{Session, SessionsSnapshot};
use kamin_theme::Palette;
use std::collections::HashMap;

#[derive(Default)]
pub(crate) struct TabNames<'a> {
    folders: HashMap<&'a str, String>,
}

impl<'a> TabNames<'a> {
    pub(crate) fn new(snapshot: &'a SessionsSnapshot) -> Self {
        let mut counts = HashMap::new();
        let open = snapshot.sessions.iter().filter(|s| s.open || s.pinned);
        for chat in open.clone() {
            *counts.entry(chat.name.as_str()).or_insert(0usize) += 1;
        }
        let mut groups = HashMap::new();
        for chat in open.filter(|s| counts[s.name.as_str()] > 1) {
            let path = snapshot
                .projects
                .iter()
                .find(|p| p.id == chat.project_id)
                .and_then(|p| p.folder_path.as_deref())
                .map(|path| path.trim_end_matches(['/', '\\']))
                .filter(|path| !path.is_empty());
            groups
                .entry((&chat.name, project_name(path)))
                .or_insert_with(Vec::new)
                .push(chat);
        }

        let mut folders = HashMap::new();
        for ((_, folder), mut group) in groups {
            if let [chat] = &group[..] {
                folders.insert(chat.id.as_str(), folder);
                continue;
            }
            // Same name and same folder label. Reordering or choosing a tab
            // must not change its number. Put it first so it survives clipping.
            group.sort_unstable_by(|a, b| {
                a.created_at
                    .total_cmp(&b.created_at)
                    .then_with(|| a.id.cmp(&b.id))
            });
            for (index, chat) in group.into_iter().enumerate() {
                folders.insert(chat.id.as_str(), format!("{} {folder}", index + 1));
            }
        }
        Self { folders }
    }

    pub(crate) fn title<'s>(&'s self, chat: &'s Session) -> Title<'s> {
        Title {
            name: &chat.name,
            folder: self.folders.get(chat.id.as_str()).map(String::as_str),
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Title<'a> {
    pub(crate) name: &'a str,
    pub(crate) folder: Option<&'a str>,
}

impl std::fmt::Display for Title<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.name)?;
        if let Some(folder) = self.folder {
            write!(f, " · {folder}")?;
        }
        Ok(())
    }
}

impl Title<'_> {
    /// The folder can shrink to nothing. Keep the chat name intact until
    /// the label itself is narrower than that name, including in Zen.
    pub(crate) fn label(self, p: &Palette) -> Div {
        let label = div().flex_1().min_w(px(0.)).overflow_hidden();
        let name = div().truncate().child(self.name.to_string());
        let Some(folder) = self.folder else {
            return label.child(name.w_full());
        };
        label
            .flex()
            .items_center()
            .child(name.flex_shrink_0().max_w(gpui::relative(1.)))
            .child(
                div()
                    .min_w(px(0.))
                    .truncate()
                    .text_color(rgba(p.text_muted))
                    .child(format!(" · {folder}")),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn titles(entries: &[(&str, &str, bool, bool)]) -> Vec<String> {
        let chats: Vec<_> = entries
            .iter()
            .enumerate()
            .map(|(id, (name, project, open, pinned))| {
                serde_json::json!({
                    "id":id.to_string(),"projectId":project,"name":name,"open":open,"pinned":pinned,
                    "lastOpened":id,"createdAt":entries.len()-id
                })
            })
            .collect();
        let snap: SessionsSnapshot = serde_json::from_value(serde_json::json!({
            "projects":[
                {"id":"a","folderPath":"C:\\Work\\A\\","createdAt":0},
                {"id":"b","folderPath":"/work/B","createdAt":0}
            ],"sessions":chats
        }))
        .unwrap();
        let labels = TabNames::new(&snap);
        snap.sessions
            .iter()
            .map(|s| labels.title(s).to_string())
            .collect()
    }

    #[test]
    fn only_names_repeated_in_the_strip_get_a_folder() {
        let names = titles(&[
            ("Plan", "a", true, false),
            ("Plan", "b", false, true),
            ("Notes", "a", true, false),
            ("Notes", "b", false, false),
        ]);
        assert_eq!(names, ["Plan · A", "Plan · B", "Notes", "Notes"]);
    }

    #[test]
    fn even_two_tabs_from_one_folder_are_distinct_in_creation_order() {
        let names = titles(&[
            ("Chat", "a", true, false),
            ("Chat", "a", true, true),
            ("Chat", "", true, false),
        ]);
        assert_eq!(names, ["Chat · 2 A", "Chat · 1 A", "Chat · No folder"]);
    }

    // Compare the real child boxes. A fixed half-width for the suffix used
    // to shorten even the primary name when only the folder needed clipping.
    #[derive(Default)]
    struct Labels(std::rc::Rc<std::cell::Cell<[[f32; 2]; 2]>>);

    impl gpui::Render for Labels {
        fn render(
            &mut self,
            _: &mut gpui::Window,
            _: &mut gpui::Context<Self>,
        ) -> impl IntoElement {
            let p = kamin_theme::ThemeKind::Dark.palette();
            let title = Title {
                name: "Session 52",
                folder: Some("1 a long project with a long name"),
            };
            let mut column = div()
                .flex()
                .flex_col()
                .text_size(px(super::super::chip_style::SIZE));
            for (index, width) in [480., 115.].into_iter().enumerate() {
                let boxes = self.0.clone();
                let label = title
                    .label(p)
                    .on_children_prepainted(move |children, _, _| {
                        let mut both = boxes.get();
                        both[index] =
                            [children[0].size.width.into(), children[1].size.width.into()];
                        boxes.set(both);
                    });
                column = column.child(div().flex().w(px(width)).child(label));
            }
            column
        }
    }

    #[gpui::test]
    fn only_the_folder_shrinks_while_the_name_still_fits(cx: &mut gpui::TestAppContext) {
        cx.update(crate::startup::configure);
        let labels = Labels::default();
        let read = labels.0.clone();
        let (_, cx) = cx.add_window_view(|_, _| labels);
        cx.update(|window, cx| window.draw(cx).clear(cx));
        let [wide, narrow] = read.get();
        assert!(wide[0] > 0.);
        assert!((wide[0] - narrow[0]).abs() < 1., "{wide:?} {narrow:?}");
        assert!(narrow[1] < wide[1]);
        assert!(narrow[0] + narrow[1] <= 116.);
    }
}
