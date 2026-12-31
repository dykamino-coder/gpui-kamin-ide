//! Geometry with a paint-only first line should match ordinary line layout.

use super::quads;
use gpui::{Bounds, Hsla, Pixels, px};

fn scene(block: &str, rule: &str, content: &str) -> Vec<(Bounds<Pixels>, Hsla)> {
    quads(
        &format!(
            "<!doctype html><style>body{{margin:0}}div{{font:10px/10px monospace;width:100px;background:yellow;{block}}}{rule}</style><div>{content}</div>"
        ),
        300.,
        300.,
    )
}

const FIRST: &str = "div::first-line{color:red}";

fn same(block: &str, body: &str) {
    let reference = scene(block, "", body);
    assert!(!reference.is_empty());
    assert_eq!(scene(block, FIRST, body), reference, "{block} {body}");
}

#[test]
fn painted_metrics() {
    for paint in [
        "background:yellow",
        "background:red;border:2px solid blue;padding:1px",
        "border:1px solid blue",
        "",
    ] {
        for rule in ["", FIRST] {
            let render = |value: &str| {
                scene(
                    "font:16px/20px monospace",
                    rule,
                    &format!("<span style='line-height:100px;{paint}'>{value}</span>x<br>y"),
                )
            };
            let empty = render("");
            assert_eq!(empty[0].0.size.height, px(120.), "{paint} {rule}");
            for blank in ["\n", " ", "\t", "\n\t"] {
                let result = render(blank);
                assert_eq!(
                    result[0].0.size.height, empty[0].0.size.height,
                    "{paint} {rule} {blank:?}"
                );
            }
        }
    }
}

#[test]
fn wrap_policy() {
    for flow in ["nowrap", "pre", "normal"] {
        for suffix in ["", "<br>X"] {
            let block = format!("width:65px;white-space:{flow}");
            let content = format!(
                "A <span style='display:inline-block;width:50px;height:1px'></span> B{suffix}"
            );
            same(&block, &content);
            if flow != "normal" {
                let h = if suffix.is_empty() { 10. } else { 20. };
                assert_eq!(scene(&block, FIRST, &content)[0].0.size.height, px(h));
            }
        }
    }
}

#[test]
fn line_metrics() {
    for style in [
        "line-height:60px",
        "font-size:26px;line-height:45px",
        "line-height:12px",
    ] {
        same("", &format!("<i style='{style}'>A</i> B<br>x"));
    }
    let styled = scene("", "div::first-line{line-height:30px}", "A B<br>x");
    assert_eq!(styled[0].0.size.height, px(40.));
}

fn atom(align: &str) -> String {
    format!(
        "<span style='display:inline-block;vertical-align:{align};width:20px;height:70px'></span>"
    )
}

#[test]
fn aligned_atoms() {
    for align in ["top", "bottom", "middle", "baseline"] {
        let atom = atom(align);
        for body in [
            format!("A{atom}<br>B"),
            format!("A<br>B{atom}"),
            format!("A {atom} B"),
        ] {
            same("", &body);
        }
    }
}

#[test]
fn atom_only_line() {
    let body = format!("{}<br>X", atom("top"));
    let reference = scene("", "", &body);
    assert_eq!(reference[0].0.size.height, px(80.));
    assert_eq!(scene("", FIRST, &body), reference);
    assert_eq!(
        scene(
            "",
            "div::first-letter{background:red;font-size:50px}",
            &body
        ),
        reference
    );
}

#[test]
fn decoration_and_spacing() {
    for style in [
        "text-decoration:underline",
        "word-spacing:25px",
        "letter-spacing:6px",
    ] {
        for sep in ["\n", " "] {
            same(
                &format!("width:54px;{style}"),
                &format!("<span>A</span>{sep}<span>B C D E</span>"),
            );
        }
    }
}

#[test]
fn nested_initial() {
    for direction in ["ltr", "rtl"] {
        for rule in [
            "div::first-letter{background:lime;font-size:24px}",
            "div::first-letter{background:lime;font-size:24px}div::first-line{color:red}",
        ] {
            let run = |value: &str| {
                scene(
                    &format!("direction:{direction}"),
                    rule,
                    &format!("<b><i style='color:blue'>{value}“A!”bc</i></b><br>x"),
                )
            };
            let expected = run("");
            assert!(expected.len() > 1);
            assert_eq!(run("\n"), expected);
            assert_eq!(run(" "), expected);
        }
    }
}

#[test]
fn smaller_suffix_cannot_undo_first_wrap() {
    let rule = "div::first-line{font-size:20px;color:red}";
    let mut split = false;
    for w in (15..63).step_by(4) {
        let block = format!("width:{w}px;line-height:20px");
        let expected = scene(&format!("{block};font-size:20px"), "", "A B")[0]
            .0
            .size
            .height;
        split |= expected == px(40.);
        assert_eq!(scene(&block, rule, "A B")[0].0.size.height, expected, "{w}");
    }
    assert!(split);
}

#[test]
fn relative_initial_uses_first_line_parent() {
    let render = |size: &str| {
        scene(
            "line-height:20px",
            &format!(
                "div::first-line{{font-size:20px}}div::first-letter{{font-size:{size};background:red}}"
            ),
            "AB",
        )
    };
    let expected = render("20px");
    assert!(expected.len() > 1);
    assert_eq!(render("100%"), expected);
}
