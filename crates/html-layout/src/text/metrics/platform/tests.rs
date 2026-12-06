//! Проверки снимков реестра, первого доступного семейства и ревизий загрузки.

use super::*;
use crate::document::state::DocState;
use crate::font_facts::{FontFactsError, FontInstanceFacts, FontRequest};
use crate::style::{computed::Computed, css::parse_decls};

fn document() -> Rc<DocState> {
    let fonts = FontContext {
        installed: Rc::new(
            ["ahem", "consolas", "ms gothic", "times new roman"]
                .map(str::to_owned)
                .into_iter()
                .collect(),
        ),
        ..Default::default()
    };
    let doc = DocState::new(Default::default());
    fonts.install(&doc.text, doc.values());
    doc
}

fn family(doc: &DocState, value: &str) -> Computed {
    let mut style = Computed::default();
    style.apply_decls(&parse_decls(&format!("font-family: {value}")), doc.values());
    style
}

#[test]
fn installed_alias_generic_mono_and_language_keep_the_existing_order() {
    let doc = document();
    assert_eq!(
        family(&doc, "Absent, aHeM").inh.font.font_family.as_deref(),
        Some("aHeM")
    );
    assert_eq!(
        family(&doc, "Absent, serif")
            .inh
            .font
            .font_family
            .as_deref(),
        Some("Times New Roman")
    );
    assert_eq!(
        family(&doc, "Absent").inh.font.font_family.as_deref(),
        Some("")
    );
    let mono = family(&doc, "monospace");
    assert_eq!(mono.inh.font.monospace, Some(true));
    assert_eq!(
        mono.inh.font.font_families.as_deref(),
        Some(["Consolas".into()].as_slice())
    );
    let snapshot = doc.values.font_snapshot();
    assert_eq!(snapshot.mono_family(None), "Consolas");
    assert_eq!(snapshot.mono_family(Some("JA-jp")), "MS Gothic");
    assert_eq!(snapshot.mono_family(Some("en")), "Consolas");
    // M preserves the old named-family-first branch; changing list order is S.
    assert_eq!(
        family(&doc, "serif, Ahem").inh.font.font_family.as_deref(),
        Some("Ahem")
    );
}

#[test]
fn immutable_registry_cold_warm_loading_and_two_documents() {
    let a = document();
    let b = document();
    let old = a.values.font_snapshot();
    assert_eq!(old, a.values.font_snapshot());
    assert!(Rc::ptr_eq(
        &old.registry,
        &a.values.font_snapshot().registry
    ));
    assert_ne!(old.environment(), b.values.font_snapshot().environment());
    let calls = Rc::new(std::cell::Cell::new(0));
    let count = calls.clone();
    a.text
        .metrics
        .font_context()
        .with_loader(move |_| {
            count.set(count.get() + 1);
            Some("Ahem".into())
        })
        .install(&a.text, a.values());
    // A valid empty sfnt directory is sufficient for the injected loader.
    let css = "@font-face { font-family: Alias; \
        src: url(data:font/ttf;base64,AAEAAAAAAAAAAAAA); unicode-range: U+41-5A }";
    crate::text::fonts::load_faces(css, &a.text, a.values()).unwrap();
    let cold = a.values.font_snapshot();
    assert!(cold.generation() > old.generation());
    assert_eq!(old.alias("Alias"), None);
    assert_eq!(cold.alias("aLIas").as_deref(), Some("Ahem"));
    assert!(!cold.covers_space("Alias"));
    assert_eq!(
        family(&a, "Alias, Ahem").inh.font.font_family.as_deref(),
        Some("Ahem")
    );
    assert!(cold.covers_space("Ahem"));
    assert_eq!(b.values.font_snapshot().alias("Alias"), None);
    crate::text::fonts::load_faces(css, &a.text, a.values()).unwrap();
    let warm = a.values.font_snapshot();
    assert!(warm.generation() > cold.generation());
    assert_eq!(warm.registry, cold.registry);
    assert_eq!(calls.get(), 1);
    let with_space = css.replace("U+41-5A", "U+20-7F");
    crate::text::fonts::load_faces(&with_space, &a.text, a.values()).unwrap();
    let later = a.values.font_snapshot();
    assert!(later.covers_space("Alias"));
    assert!(!cold.covers_space("Alias"));
    assert_eq!(
        family(&a, "Alias, Ahem").inh.font.font_family.as_deref(),
        Some("Alias")
    );
    assert_eq!(calls.get(), 1);
    assert_eq!(
        a.values
            .font_provider()
            .select(FontRequest::new("Alias", 16.0), &cold),
        Err(FontFactsError::StaleSnapshot)
    );
}

#[test]
fn backend_face_identity_is_native_document_scoped_and_revision_scoped() {
    let fonts = FontContext::new(Arc::new(gpui::TextSystem::new(Arc::new(
        gpui::NoopTextSystem::new(),
    ))));
    let a = DocState::new(Default::default());
    let b = DocState::new(Default::default());
    fonts.install(&a.text, a.values());
    fonts.install(&b.text, b.values());
    let request = FontRequest::new("Ahem", 16.0);
    let first = a
        .values
        .font_provider()
        .select(request, &a.values.font_snapshot())
        .unwrap();
    let warm = a
        .values
        .font_provider()
        .select(request, &a.values.font_snapshot())
        .unwrap();
    assert_eq!(first, warm);
    assert_eq!(first.face.backend_key, 1);
    assert_eq!(first.units_per_em, 1000);
    assert_eq!(first.instance, FontInstanceFacts::Absent);
    let other = b
        .values
        .font_provider()
        .select(request, &b.values.font_snapshot())
        .unwrap();
    assert_ne!(first.face, other.face);
    let mut unsupported = request;
    let variations = [("wght".into(), 700.0)];
    unsupported.variations = &variations;
    unsupported.optical_size = Some(16.0);
    unsupported.script = Some("Latn");
    let unsupported = a
        .values
        .font_provider()
        .select(unsupported, &a.values.font_snapshot())
        .unwrap();
    assert_eq!(unsupported.face, first.face);
    assert_eq!(
        unsupported.instance,
        FontInstanceFacts::Unsupported {
            variations: true,
            optical_size: true,
            script: true,
        }
    );
    crate::text::fonts::load_faces("", &a.text, a.values()).unwrap();
    let later = a
        .values
        .font_provider()
        .select(request, &a.values.font_snapshot())
        .unwrap();
    assert_ne!(first.face, later.face);
}

#[test]
fn generic_families_follow_the_platform_table_and_ui_generics_match_nothing() {
    let doc = document();
    let used = |value: &str| family(&doc, value).inh.font.font_family.clone();
    assert_eq!(used("sans-serif").as_deref(), Some("Arial"));
    assert_eq!(used("system-ui").as_deref(), Some("Segoe UI"));
    assert_eq!(used("Absent, serif").as_deref(), Some("Times New Roman"));
    assert_eq!(used("cursive").as_deref(), Some("Comic Sans MS"));
    assert_eq!(used("fantasy").as_deref(), Some("Impact"));
    assert_eq!(used("math").as_deref(), Some("Cambria Math"));
    assert_eq!(used("emoji").as_deref(), Some("Segoe UI Emoji"));
    // Unmapped generics (`ui-*`, `fangsong`) pass the walk to the next family.
    assert_eq!(
        used("ui-sans-serif, system-ui, sans-serif").as_deref(),
        Some("Segoe UI")
    );
    assert_eq!(used("ui-serif, serif").as_deref(), Some("Times New Roman"));
    assert_eq!(used("ui-rounded, sans-serif").as_deref(), Some("Arial"));
    assert_eq!(used("fangsong, serif").as_deref(), Some("Times New Roman"));
    assert_eq!(used("ui-monospace, Ahem").as_deref(), Some("Ahem"));
    // `ui-monospace` before `sans-serif` must not keep `monospace == Some(true)`.
    let ui_mono_sans = family(&doc, "ui-monospace, sans-serif");
    assert_eq!(ui_mono_sans.inh.font.font_family.as_deref(), Some("Arial"));
    assert_eq!(ui_mono_sans.inh.font.monospace, Some(false));
    assert_eq!(
        ui_mono_sans.inh.font.font_families.as_deref(),
        Some(["Arial".into()].as_slice())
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
        Some("Arial")
    );
    assert_eq!(before_install.inh.font.monospace, Some(false));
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
