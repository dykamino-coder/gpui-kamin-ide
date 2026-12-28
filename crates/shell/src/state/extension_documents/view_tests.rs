//! Scrolling to lines and reading of styles.
use super::*;

#[test]
fn reveal_moves_as_the_extension_asked() {
    let lines = |from, to| Lines {
        start_line: from,
        start_char: 0,
        end_line: to,
        end_char: 0,
    };
    // Ten visible lines of twenty pixels in a text of a hundred, now at line 20.
    let go = |line, how| scrolled(&lines(line, line), how, 400.0, 200.0, 20.0, 2000.0);
    assert_eq!(go(25, 0), 400.0, "a visible line stays where it is");
    assert_eq!(go(5, 0), 100.0, "from above it becomes the first");
    assert_eq!(go(40, 0), 620.0, "from below it becomes the last");
    assert_eq!(go(25, 1), 410.0);
    assert_eq!(go(25, 2), 400.0);
    assert_eq!(go(40, 2), 710.0);
    assert_eq!(go(25, 3), 500.0);
    assert_eq!(go(99, 3), 1800.0, "never past the end");
}

#[test]
fn a_style_keeps_only_what_it_can_draw() {
    let style: Style = serde_json::from_value(serde_json::json!({
        "backgroundColor": "#ff000080", "color": "var(--x)", "fontWeight": "bold",
        "textDecoration": "underline wavy red", "cursor": "pointer"
    }))
    .unwrap();
    let drawn = style.highlight();
    assert!((drawn.background_color.unwrap().a - 0.5).abs() < 0.01);
    assert_eq!((drawn.color, drawn.font_style), (None, None));
    assert_eq!(drawn.font_weight, Some(FontWeight::BOLD));
    assert!(drawn.underline.is_some() && drawn.strikethrough.is_none());
}
