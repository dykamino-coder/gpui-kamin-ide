//! Which of the changes under a root are the host's business.

/// The names a watch asks about, folded for a comparison as Windows compares.
pub struct Filter {
    names: Vec<Vec<String>>,
    skip: Vec<String>,
}

fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

fn parts(path: &str) -> impl Iterator<Item = &str> {
    path.split(['\\', '/']).filter(|part| !part.is_empty())
}

/// A program that opened a file by its old 8.3 name makes the system report
/// that one: `CLAUDE~1` for `.claude`. The letters after the first two can be a
/// hash, so two are compared; a wrong guess costs one look at the folders.
fn is_short_name_of(part: &str, name: &str) -> bool {
    let Some((stem, number)) = part.split_once('~') else {
        return false;
    };
    let digits = number.split('.').next().unwrap_or("");
    stem.len() <= 6
        && !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
        && stem
            .chars()
            .take(2)
            .eq(name.chars().filter(|c| !matches!(c, '.' | ' ')).take(2))
}

impl Filter {
    pub fn new(names: &[String], skip: &[String]) -> Self {
        Self {
            names: names
                .iter()
                .map(|name| parts(&fold(name)).map(str::to_owned).collect())
                .collect(),
            skip: skip.iter().map(|name| fold(name)).collect(),
        }
    }

    /// `path` is relative to the root. A folder above a name matters when it
    /// comes or goes (`moved`), not when something else in it changes.
    pub fn wants(&self, path: &str, moved: bool) -> bool {
        let path = fold(path);
        self.names.iter().any(|name| {
            let mut rest = parts(&path);
            for expected in name {
                match rest.next() {
                    None => return moved,
                    Some(part) if part == expected || is_short_name_of(part, expected) => {}
                    Some(_) => return false,
                }
            }
            !rest.any(|part| self.skip.iter().any(|skip| skip == part))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filter(names: &[&str]) -> Filter {
        let owned = |list: &[&str]| list.iter().map(|&s| s.to_owned()).collect::<Vec<_>>();
        Filter::new(&owned(names), &owned(&["node_modules", ".git"]))
    }

    #[test]
    fn wants_the_named_folders_and_what_is_in_them() {
        let f = filter(&[".claude\\skills", ".claude\\agents"]);
        for path in [
            ".claude\\skills",
            ".claude\\skills\\tidy\\SKILL.md",
            ".CLAUDE\\Skills\\x",
            ".claude\\agents\\a.md",
        ] {
            assert!(f.wants(path, false), "{path}");
        }
        for path in [
            "target\\debug\\x.o",
            ".claude\\settings.local.json",
            ".claude\\skills-old\\x",
            ".claude\\worktrees\\one\\.claude\\skills\\x",
            "src\\.claude\\skills\\x",
        ] {
            assert!(!f.wants(path, true), "{path}");
        }
    }

    #[test]
    fn a_folder_above_matters_only_when_it_comes_or_goes() {
        let f = filter(&[".claude\\skills"]);
        assert!(f.wants(".claude", true));
        assert!(!f.wants(".claude", false));
    }

    #[test]
    fn leaves_out_installed_packages_and_git_metadata() {
        let f = filter(&[".claude\\skills"]);
        assert!(!f.wants(".claude\\skills\\tidy\\node_modules\\dep\\index.js", true));
        assert!(!f.wants(".claude\\skills\\tidy\\.git\\index", true));
        // The name itself may lie in one: a skill linked to a package.
        assert!(
            filter(&["node_modules\\kit\\skill"])
                .wants("node_modules\\kit\\skill\\SKILL.md", false)
        );
    }

    #[test]
    fn knows_the_short_name_of_a_folder() {
        let f = filter(&[".claude\\skills"]);
        assert!(f.wants("CLAUDE~1\\skills\\tidy\\SKILL.md", false));
        assert!(f.wants("CL3A7F~1\\skills\\tidy\\SKILL.md", false));
        assert!(!f.wants("cl~RF12ab.TMP\\skills", true));
        assert!(!f.wants("BUILDT~1\\skills\\x", true));
    }

    #[test]
    fn an_empty_name_is_the_whole_folder() {
        assert!(filter(&[""]).wants("notes\\more.md", false));
        assert!(!filter(&[""]).wants("node_modules\\x", true));
        assert!(!filter(&[]).wants("notes", true));
    }
}
