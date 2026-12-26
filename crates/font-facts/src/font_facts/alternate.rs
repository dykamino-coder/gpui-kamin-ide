//! The system family that stands in for a family name the system does not have.
//!
//! As Blink `AlternateFamilyName` (`alternate_font_family.h`), asked by
//! `FontPlatformDataCache` after the lookup of the name itself failed: the
//! metric-compatible pairs Arial/Helvetica, Times New Roman/Times and
//! Courier New/Courier. On Windows also the bitmap families DirectWrite does not
//! list (`AdjustFamilyNameToAvoidUnsupportedFonts`). Only installed families
//! stand in: an `@font-face` rule is matched by its own name alone.

use super::FontRegistrySnapshot;

const ALTERNATES: &[(&str, &str)] = &[
    ("helvetica", "Arial"),
    ("times", "Times New Roman"),
    ("courier", "Courier New"),
    ("arial", "Helvetica"),
    ("times new roman", "Times"),
    #[cfg(not(target_os = "windows"))]
    ("courier new", "Courier"),
    #[cfg(target_os = "windows")]
    ("ms sans serif", "Microsoft Sans Serif"),
    #[cfg(target_os = "windows")]
    ("ms serif", "Times New Roman"),
];

impl FontRegistrySnapshot {
    /// The installed family used for `family`, which is neither installed nor
    /// provided by `@font-face`. `None` before the installed list is known.
    pub fn system_alternate(&self, family: &str) -> Option<&'static str> {
        if self.installed(family) || self.alias(family).is_some() {
            return None;
        }
        ALTERNATES
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(family))
            .map(|&(_, alternate)| alternate)
            .filter(|alternate| self.installed(alternate))
    }
}

#[cfg(test)]
mod tests {
    use super::super::{FamilyEntry, FontEnvironmentId, Registry, ResolvedFamily};
    use super::*;
    use std::rc::Rc;

    fn snapshot(installed: &[&str], provided: &[&str]) -> FontRegistrySnapshot {
        let lower = |names: &[&str]| -> Vec<String> {
            names.iter().map(|name| name.to_ascii_lowercase()).collect()
        };
        FontRegistrySnapshot {
            environment: FontEnvironmentId::default(),
            generation: 0,
            registry: Rc::new(Registry {
                installed: Rc::new(lower(installed).into_iter().collect()),
                aliases: lower(provided)
                    .into_iter()
                    .map(|name| (name.clone(), format!("face of {name}")))
                    .collect(),
                ..Default::default()
            }),
        }
    }

    fn named<'a>(s: &FontRegistrySnapshot, list: &[&'a str]) -> ResolvedFamily<'a> {
        s.resolve_family_list(list.iter().map(|&name| FamilyEntry::Named(name)))
    }

    #[test]
    fn an_absent_family_is_replaced_by_its_installed_alternate_in_list_order() {
        let s = snapshot(&["Arial", "Times New Roman", "Courier New", "Georgia"], &[]);
        for (name, alternate) in [
            ("Helvetica", "Arial"),
            ("TIMES", "Times New Roman"),
            ("courier", "Courier New"),
        ] {
            assert_eq!(
                named(&s, &["Absent", name, "Georgia"]),
                ResolvedFamily::Named(alternate)
            );
        }
        assert_eq!(
            named(&s, &["Georgia", "Helvetica"]),
            ResolvedFamily::Named("Georgia")
        );
    }

    #[test]
    fn a_family_the_document_or_the_system_has_keeps_its_name() {
        let s = snapshot(&["Arial", "Helvetica"], &["Times"]);
        assert_eq!(
            named(&s, &["Helvetica"]),
            ResolvedFamily::Named("Helvetica")
        );
        assert_eq!(named(&s, &["Times"]), ResolvedFamily::Named("Times"));
    }

    #[test]
    fn an_alternate_that_is_not_installed_passes_the_walk_on() {
        let s = snapshot(&["Georgia"], &["Arial"]);
        assert_eq!(
            named(&s, &["Helvetica", "Georgia"]),
            ResolvedFamily::Named("Georgia")
        );
        assert_eq!(s.system_alternate("Georgia"), None);
        assert_eq!(snapshot(&[], &[]).system_alternate("Helvetica"), None);
    }
}
