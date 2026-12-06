//! Tests of the `font-family` list walk in the cascade: generic families from the
//! platform table, list order, the `monospace` flag and the document font.

use super::tests::{document, family};
use crate::document::state::DocState;
use crate::font_facts::generic_family;
use std::rc::Rc;

/// The platform face of a mapped generic, as the cascade must store it.
fn face(generic: &str) -> Option<&'static str> {
    Some(generic_family(generic).unwrap_or_else(|| panic!("{generic} has no face")))
}

#[test]
fn generic_families_follow_the_platform_table_and_ui_generics_match_nothing() {
    let doc = document();
    let used = |value: &str| family(&doc, value).inh.font.font_family.clone();
    for &(generic, _) in crate::font_facts::generic_table() {
        assert_eq!(used(generic).as_deref(), face(generic), "{generic}");
    }
    assert_eq!(used("Absent, serif").as_deref(), face("serif"));
    // Unmapped generics (`ui-*`, `fangsong`) pass the walk to the next family.
    assert_eq!(
        used("ui-sans-serif, system-ui, sans-serif").as_deref(),
        face("system-ui")
    );
    assert_eq!(used("ui-serif, serif").as_deref(), face("serif"));
    assert_eq!(
        used("ui-rounded, sans-serif").as_deref(),
        face("sans-serif")
    );
    assert_eq!(used("fangsong, serif").as_deref(), face("serif"));
    assert_eq!(used("ui-monospace, Ahem").as_deref(), Some("Ahem"));
    // `ui-monospace` before `sans-serif` must not keep `monospace == Some(true)`.
    let ui_mono_sans = family(&doc, "ui-monospace, sans-serif");
    assert_eq!(
        ui_mono_sans.inh.font.font_family.as_deref(),
        face("sans-serif")
    );
    assert_eq!(ui_mono_sans.inh.font.monospace, Some(false));
    assert_eq!(
        ui_mono_sans.inh.font.font_families.as_deref(),
        Some([face("sans-serif").unwrap().into()].as_slice())
    );
    // Unmapped generic before `monospace` still resolves to monospace.
    let ui_to_mono = family(&doc, "ui-sans-serif, monospace");
    assert_eq!(ui_to_mono.inh.font.font_family, None);
    assert_eq!(ui_to_mono.inh.font.monospace, Some(true));
    // With nothing after it, the document font remains.
    let ui_mono = family(&doc, "ui-monospace");
    assert_eq!(ui_mono.inh.font.font_family.as_deref(), Some(""));
    assert_eq!(ui_mono.inh.font.monospace, Some(false));
    // Even before `FontContext::install` (`!fonts_known`), `ui-*` must not leak literally.
    let detached = DocState::new(Default::default());
    let before_install = family(&detached, "ui-sans-serif, sans-serif");
    assert_eq!(
        before_install.inh.font.font_family.as_deref(),
        face("sans-serif")
    );
    assert_eq!(before_install.inh.font.monospace, Some(false));
}

#[cfg(target_os = "windows")]
#[test]
fn windows_generic_faces_are_chromes() {
    let doc = document();
    let used = |value: &str| family(&doc, value).inh.font.font_family.clone();
    assert_eq!(used("sans-serif").as_deref(), Some("Arial"));
    assert_eq!(used("system-ui").as_deref(), Some("Segoe UI"));
    assert_eq!(used("serif").as_deref(), Some("Times New Roman"));
    assert_eq!(used("cursive").as_deref(), Some("Comic Sans MS"));
    assert_eq!(used("fantasy").as_deref(), Some("Impact"));
    assert_eq!(used("math").as_deref(), Some("Cambria Math"));
    assert_eq!(used("emoji").as_deref(), Some("Segoe UI Emoji"));
}

#[test]
fn the_list_is_walked_in_order_generic_or_named() {
    let doc = document();
    let used = |value: &str| family(&doc, value).inh.font.font_family.clone();
    // Generic first wins over a later installed name.
    assert_eq!(used("serif, Ahem").as_deref(), face("serif"));
    assert_eq!(used("sans-serif, Ahem").as_deref(), face("sans-serif"));
    // A generic in the middle is reached only after absent names before it.
    assert_eq!(
        used("Absent, sans-serif, Ahem").as_deref(),
        face("sans-serif")
    );
    assert_eq!(used("Ahem, sans-serif").as_deref(), Some("Ahem"));
    // A quoted keyword is a family name, not the generic.
    assert_eq!(used("\"serif\", Ahem").as_deref(), Some("Ahem"));
    // Tailwind `font-sans`: the platform UI face, not the trailing emoji faces.
    let tailwind = "ui-sans-serif, system-ui, sans-serif, \"Apple Color Emoji\", \
                    \"Segoe UI Emoji\", \"Segoe UI Symbol\", \"Noto Color Emoji\"";
    assert_eq!(used(tailwind).as_deref(), face("system-ui"));
    let monospace_first = family(&doc, "monospace, Ahem");
    assert_eq!(monospace_first.inh.font.font_family, None);
    assert_eq!(monospace_first.inh.font.monospace, Some(true));
}

#[test]
fn monospace_flag_means_the_monospace_generic_not_a_name_that_looks_like_it() {
    let doc = document();
    for value in [
        "Monotype Corsiva, serif",
        "Absent Mono, serif",
        "Courier New, serif",
        "Ahem, monospace",
        "serif, monospace",
    ] {
        let style = family(&doc, value);
        assert_eq!(style.inh.font.monospace, Some(false), "{value}");
        assert!(style.inh.font.font_family.is_some(), "{value}");
    }
    for value in [
        "monospace",
        "Absent Mono, monospace",
        "ui-monospace, monospace",
    ] {
        let style = family(&doc, value);
        assert_eq!(style.inh.font.monospace, Some(true), "{value}");
        assert_eq!(style.inh.font.font_family, None, "{value}");
    }
}

#[test]
fn vmetrics_empty_family_uses_document_default_family() {
    let doc = document();
    crate::text::metrics::set_doc_family("Times New Roman", doc.values());
    let seen = Rc::new(std::cell::RefCell::new(String::new()));
    let seen_probe = seen.clone();
    crate::text::metrics::install_vprobe(
        move |name, _| {
            *seen_probe.borrow_mut() = name.to_string();
            (80.0, 20.0, 70.0)
        },
        &doc.text,
        doc.values(),
    );
    let _ = crate::text::metrics::vmetrics_px("", 16.0, &doc.text, doc.values());
    assert_eq!(seen.borrow().as_str(), "Times New Roman");
}
