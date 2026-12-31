//! First-line inheritance and authored directional marks.

use super::*;

#[test]
fn boxless_children_inherit_on_the_first_line() {
    let (doc, mut style) = paragraph(
        "<style>div::first-line{color:red}</style>A<span style='display:contents;color:blue'>B</span>",
    );
    crate::layout::box_tree::pseudo_line_layers::install(
        div(doc.nodes()).unwrap(),
        &mut style,
        doc.values(),
    );
    let first = style.reset_text_box.first_line.as_deref().unwrap();
    let runs = pieces(&doc, &style);
    let color = |runs: &[Piece]| {
        runs.iter()
            .find_map(|p| match p {
                Piece::Text { text, style } if text == "B" => style.inh.ui.color,
                _ => None,
            })
            .unwrap()
    };
    let blue = color(&runs);
    assert_ne!(Some(blue), first.inh.ui.color);
    assert_eq!(
        color(&inline::style_first_line(runs, 2, first, &style)),
        blue
    );
}

#[test]
fn authored_marks_at_collapsible_edges() {
    for mark in ['\u{200e}', '\u{200f}', '\u{061c}'] {
        assert_eq!(
            display(&format!("{mark}<!---->\n<!---->A B")),
            format!("{mark}A B")
        );
        assert_eq!(
            display(&format!("A B\n<span>{mark}</span>")),
            format!("A B{mark}")
        );
        assert_eq!(
            display(&format!("<span style='white-space:pre'>{mark} A</span>")),
            format!("{mark} A")
        );
    }
}
