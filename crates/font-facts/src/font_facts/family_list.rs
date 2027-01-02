//! Walk of a `font-family` list to its first available entry — the one mechanism
//! deciding which font a family list resolves to.
//!
//! css-fonts-4 §5 / §4.2: entries are tried IN ORDER, generic or named alike;
//! the first one with an available face wins. As Blink `CSSFontSelector::
//! GetFontData`: a named entry is looked up among `@font-face` rules and installed
//! families; a generic entry is replaced by its platform face (`generic`), and a
//! generic without one, or whose face is absent, matches nothing and the walk
//! goes on. `serif, Ahem` therefore resolves to the `serif` face, not to `Ahem`.

use super::FontRegistrySnapshot;
use super::generic::{generic_family, text_system_resolves};

/// One entry of a parsed `font-family` list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FamilyEntry<'a> {
    /// A family name: a string or an identifier sequence, already normalised.
    Named(&'a str),
    /// An unquoted generic keyword, ASCII-lowercased.
    Generic(&'a str),
}

/// What a family list resolves to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResolvedFamily<'a> {
    /// A named entry was the first available, or its system alternate.
    Named(&'a str),
    /// A generic entry was; this is its platform face.
    Generic(&'static str),
    /// The `monospace` generic was; its face is chosen by language
    /// (`FontRegistrySnapshot::mono_family`).
    Monospace,
    /// Nothing is available: the document font (the empty family name).
    Document,
}

impl FontRegistrySnapshot {
    /// Whether a family has a face for the first available font: installed or
    /// provided by `@font-face`, and covering U+0020 (css-fonts-4
    /// §first-available-font). Before the installed list is known
    /// (`fonts_known`) every name counts as available.
    pub fn family_available(&self, family: &str) -> bool {
        !self.fonts_known()
            || text_system_resolves(family)
            || self.first_available_named([family]).is_some()
    }

    /// The first available entry of `entries`, in list order.
    pub fn resolve_family_list<'a>(
        &self,
        entries: impl IntoIterator<Item = FamilyEntry<'a>>,
    ) -> ResolvedFamily<'a> {
        for entry in entries {
            match entry {
                FamilyEntry::Named(name) if self.family_available(name) => {
                    return ResolvedFamily::Named(name);
                }
                FamilyEntry::Named(name) => {
                    if let Some(alternate) = self.system_alternate(name) {
                        return ResolvedFamily::Named(alternate);
                    }
                }
                FamilyEntry::Generic("monospace") => return ResolvedFamily::Monospace,
                FamilyEntry::Generic(generic) => {
                    if let Some(face) = generic_family(generic)
                        && self.family_available(face)
                    {
                        return ResolvedFamily::Generic(face);
                    }
                }
            }
        }
        ResolvedFamily::Document
    }
}

#[cfg(test)]
mod tests {
    use super::super::{FontEnvironmentId, GENERIC_SANS, Registry};
    use super::*;
    use std::rc::Rc;

    fn snapshot(installed: &[&str]) -> FontRegistrySnapshot {
        let mut names: Vec<String> = installed.iter().map(|f| f.to_ascii_lowercase()).collect();
        names.extend(
            super::super::generic::generic_table()
                .iter()
                .map(|(_, face)| face.to_ascii_lowercase()),
        );
        FontRegistrySnapshot {
            environment: FontEnvironmentId::default(),
            generation: 0,
            registry: Rc::new(Registry {
                installed: Rc::new(names.into_iter().collect()),
                ..Default::default()
            }),
        }
    }

    fn resolve<'a>(snapshot: &FontRegistrySnapshot, list: &[&'a str]) -> ResolvedFamily<'a> {
        snapshot.resolve_family_list(list.iter().map(|f| {
            if super::super::is_generic_family(f) {
                FamilyEntry::Generic(f)
            } else {
                FamilyEntry::Named(f)
            }
        }))
    }

    fn face(generic: &str) -> ResolvedFamily<'static> {
        ResolvedFamily::Generic(generic_family(generic).unwrap())
    }

    #[test]
    fn a_generic_first_wins_over_a_later_installed_name() {
        let s = snapshot(&["Ahem"]);
        assert_eq!(resolve(&s, &["serif", "Ahem"]), face("serif"));
        assert_eq!(
            resolve(&s, &["monospace", "Ahem"]),
            ResolvedFamily::Monospace
        );
    }

    #[test]
    fn a_generic_in_the_middle_is_reached_only_after_absent_names() {
        let s = snapshot(&["Ahem"]);
        assert_eq!(
            resolve(&s, &["Absent", "sans-serif", "Ahem"]),
            face("sans-serif")
        );
        assert_eq!(
            resolve(&s, &["Ahem", "sans-serif"]),
            ResolvedFamily::Named("Ahem")
        );
    }

    #[test]
    fn generics_without_a_platform_face_are_skipped() {
        let s = snapshot(&["Ahem"]);
        assert_eq!(
            resolve(&s, &["ui-serif", "Ahem"]),
            ResolvedFamily::Named("Ahem")
        );
        assert_eq!(
            resolve(&s, &["ui-monospace", "fangsong", "serif"]),
            face("serif")
        );
        assert_eq!(resolve(&s, &["ui-rounded"]), ResolvedFamily::Document);
    }

    #[test]
    fn tailwind_sans_stack_resolves_to_the_platform_system_ui_face() {
        let s = snapshot(&[]);
        let stack = [
            "ui-sans-serif",
            "system-ui",
            "sans-serif",
            "Apple Color Emoji",
            "Segoe UI Emoji",
            "Segoe UI Symbol",
            "Noto Color Emoji",
        ];
        assert_eq!(resolve(&s, &stack), face("system-ui"));
    }

    #[test]
    fn an_absent_generic_face_passes_the_walk_on() {
        let mut s = snapshot(&["Ahem"]);
        let mut registry = (*s.registry).clone();
        let mut installed = (*registry.installed).clone();
        installed.remove(&GENERIC_SANS.to_ascii_lowercase());
        registry.installed = Rc::new(installed);
        s.registry = Rc::new(registry);
        assert_eq!(
            resolve(&s, &["sans-serif", "Ahem"]),
            ResolvedFamily::Named("Ahem")
        );
        assert_eq!(resolve(&s, &["Absent"]), ResolvedFamily::Document);
    }

    #[test]
    fn before_the_installed_list_is_known_the_first_entry_with_a_face_wins() {
        let s = FontRegistrySnapshot {
            environment: FontEnvironmentId::default(),
            generation: 0,
            registry: Rc::new(Registry::default()),
        };
        assert_eq!(
            resolve(&s, &["ui-sans-serif", "serif", "Ahem"]),
            face("serif")
        );
        assert_eq!(
            resolve(&s, &["Absent", "serif"]),
            ResolvedFamily::Named("Absent")
        );
    }
}
