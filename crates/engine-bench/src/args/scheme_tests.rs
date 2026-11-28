//! Explicit color-preference parsing preserves independent CLI sessions.
use super::Args;

#[test]
fn color_scheme_is_explicit_and_unknown_values_are_rejected() {
    let page =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("corpus/review4/astra/baseline.html");
    let parse = |scheme: Option<&str>| {
        let mut args = vec![page.to_str().unwrap().to_owned()];
        if let Some(scheme) = scheme {
            args.extend(["--color-scheme".to_owned(), scheme.to_owned()]);
        }
        Args::parse(args)
    };
    assert_eq!(parse(None).unwrap().unwrap().preferred_dark, None);
    assert_eq!(
        parse(Some("light")).unwrap().unwrap().preferred_dark,
        Some(false)
    );
    assert_eq!(
        parse(Some("dark")).unwrap().unwrap().preferred_dark,
        Some(true)
    );
    assert!(parse(Some("automatic")).is_err());
}
