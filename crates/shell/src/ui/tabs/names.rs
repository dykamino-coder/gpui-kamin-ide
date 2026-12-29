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
    /// Reserve the suffix before truncating the name, but give the chat
    /// at least half the space even when the folder name is long.
    pub(crate) fn label(self, p: &Palette) -> Div {
        let label = div().flex_1().min_w(px(0.)).overflow_hidden();
        let name = div().truncate().child(self.name.to_string());
        let Some(folder) = self.folder else {
            return label.child(name.w_full());
        };
        label.flex().items_center().child(name.min_w(px(0.))).child(
            div()
                .flex_shrink_0()
                .max_w(gpui::relative(0.5))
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
}
