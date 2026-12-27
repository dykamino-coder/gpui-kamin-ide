//! A generic explorer confirmation does not authorize deleting a draft's file.
use super::{fs_ops::report_failure, model::RootView};

fn covers(entry: &str, file: &str) -> bool {
    #[cfg(windows)]
    {
        use crate::file_names::norm_path;
        let dir = norm_path(entry);
        let file = norm_path(file);
        file.strip_prefix(dir.trim_end_matches('\\'))
            .is_some_and(|tail| tail.is_empty() || tail.starts_with('\\'))
    }
    #[cfg(not(windows))]
    std::path::Path::new(file).starts_with(entry)
}

impl RootView {
    pub(super) fn allow_file_removal(&self, path: &str) -> bool {
        let owners = &self.ed.owners;
        let restoring = owners.pending.iter().map(|pending| &pending.entry);
        let sleeping = owners
            .journal
            .books
            .iter()
            .filter(|(id, _)| !owners.loaded.contains(*id))
            .flat_map(|(_, sheet)| &sheet.tabs);
        let drafts = restoring
            .chain(sleeping)
            .filter(|entry| entry.draft.is_some())
            .map(|entry| entry.path.as_str());
        let Some(file) = self
            .unsaved_files()
            .into_iter()
            .chain(drafts)
            .find(|file| covers(path, file))
        else {
            return true;
        };
        let name = crate::file_names::basename_of(file);
        report_failure(
            &self.tx,
            "delete",
            path,
            &format!("Save or discard the unsaved edits in “{name}” first."),
        );
        false
    }
}

#[cfg(test)]
mod tests {
    use super::covers;
    #[test]
    fn file_safety_2_delete_checks_whole_components() {
        assert!(covers("dir/a", "dir/a"));
        assert!(covers("dir/a", "dir/a/file"));
        assert!(!covers("dir/a", "dir/another/file"));
        #[cfg(windows)]
        assert!(covers("D:/Work/A", r"d:\work\a\file"));
    }
}
