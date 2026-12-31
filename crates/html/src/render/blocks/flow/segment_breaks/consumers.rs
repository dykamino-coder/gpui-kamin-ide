//! The paragraph consumer table in PR 2321, from source through hit testing.

use super::*;
use crate::layout::cx::LayoutCx;
use crate::style::values::value::Len;

fn paragraph(body: &str) -> (Document, BoxStyle) {
    let doc = Document::builder(&format!("<div>{body}</div>"), "")
        .build()
        .unwrap();
    crate::style::cascade::materialize::materialize(
        doc.nodes(),
        &Rc::new(Computed::default()),
        doc.values(),
    );
    let style = BoxStyle::shared(div(doc.nodes()).unwrap().style.used().style);
    (doc, style)
}

fn pieces(doc: &Document, style: &BoxStyle) -> Vec<Piece> {
    let mut pieces = inline::collect(
        &div(doc.nodes()).unwrap().children,
        style,
        &mut |_, _| None,
        &LayoutCx::default(),
    );
    inline::collapse_across_pieces(&mut pieces);
    inline::hyphenate_pieces(&mut pieces);
    inline::space_transform_pieces(&mut pieces);
    inline::trim_edge_spaces_solid_atoms(&mut pieces);
    pieces
}

fn display(body: &str) -> String {
    let (doc, style) = paragraph(body);
    inline::text_and_runs(
        &pieces(&doc, &style),
        &Default::default(),
        doc.values(),
        None,
    )
    .unwrap()
    .0
}

#[test]
fn full_width_respects_collapsibility() {
    for (lead, expected) in [("A ", "A B"), ("", "B")] {
        assert_eq!(
            display(&format!(
                "{lead}<span style='text-transform:full-width'>\n</span>B"
            )),
            expected
        );
    }
    assert_eq!(
        display("A<span style='white-space:pre;text-transform:full-width'> z</span>"),
        "A\u{3000}ｚ"
    );
}

#[test]
fn removed_soft_hyphen_cannot_take_tracking() {
    for soft in ["", "&shy;"] {
        let (doc, style) = paragraph(&format!(
            "<span style='letter-spacing:10px'><span style='letter-spacing:20px'>A<span style='hyphens:none'>{soft}</span></span><span style='letter-spacing:0'>B</span><br>x</span>"
        ));
        let result = pieces(&doc, &style);
        let Piece::Text { text, style } = &result[0] else {
            panic!()
        };
        assert_eq!(text, "A");
        assert_eq!(
            style.reset_text_box.letter_spacing_after,
            Some(Len::Px(10.))
        );
    }
}

#[test]
fn first_line_and_pieces_agree() {
    for (body, want) in [
        ("日<!---->\n<!---->本<!---->\n<!---->語<br>xy", "日本語\nxy"),
        ("<span>A</span>\n<span>B</span><br>xy", "A B\nxy"),
        (
            "a<span style='text-transform:uppercase'>ß</span><br>x",
            "aSS\nx",
        ),
        ("<span style='white-space:pre'>A\nB</span>", "A\nB"),
        ("\n    first\n    line", "first line"),
    ] {
        let (doc, style) = paragraph(body);
        let runs = pieces(&doc, &style);
        let measured = first_line_input(&runs);
        assert_eq!(measured, want, "{body}");
        assert_eq!(measured, display(body));
        let mut layer = Computed::default();
        layer.inh.font.italic = Some(true);
        let at = measured.split('\n').next().unwrap().len();
        let dressed = inline::style_first_line(pieces(&doc, &style), at, &layer, &style);
        let styled: String = dressed
            .iter()
            .filter_map(|p| match p {
                Piece::Text { text, style } if style.inh.font.italic == Some(true) => {
                    Some(text.as_str())
                }
                _ => None,
            })
            .collect();
        assert_eq!(styled, &measured[..at]);
    }
}

const OWNED: &str =
    "<span>A </span><span style='font-size:27px;word-spacing:7px'>\n</span><span>B</span>";

#[test]
fn separator_runs_keep_their_owner() {
    let (doc, style) = paragraph(OWNED);
    let out = pieces(&doc, &style);
    let (text, runs) =
        inline::text_and_runs(&out, &Default::default(), doc.values(), None).unwrap();
    assert_eq!(text, "A B");
    assert_eq!(runs.iter().map(|r| r.len).collect::<Vec<_>>(), [1, 1, 1]);
    assert_eq!(runs[1].font_size, Some(gpui::px(27.)));
    assert!(
        matches!(&out[1],Piece::Text{style,..} if style.inh.text_flow.word_spacing==Some(Len::Px(7.)))
    );
}

#[test]
fn pointer_on_separator_uses_its_owner() {
    let (doc, style) = paragraph(OWNED);
    let out = pieces(&doc, &style);
    let Node::Element(owner) = &div(doc.nodes()).unwrap().children[1] else {
        panic!()
    };
    let spans = inline::pointer_spans(&out, |_| gpui::CursorStyle::IBeam);
    assert!(
        spans.contains(&(1..2, owner.node_id, Some(gpui::CursorStyle::IBeam))),
        "{spans:?}"
    );
}

#[test]
fn search_input_distinguishes_source_from_display() {
    let body = "A<!---->\n<!---->B";
    let (doc, _) = paragraph(body);
    let raw = crate::text::content::raw(&div(doc.nodes()).unwrap().children, &Default::default());
    assert_eq!(raw.find("A\nB"), Some(0));
    assert_eq!(display(body).find("A B"), Some(0));
}

#[test]
fn copied_range_uses_rendered_bytes() {
    let text = display("é<span>A </span>\n\t<span>B</span>語");
    assert_eq!(&text["é".len()..text.len() - "語".len()], "A B");
    assert_eq!(display("日\n<span>本</span>"), "日本");
}

#[test]
fn authored_feff_is_not_a_layout_spacer() {
    for end in ["<br>x", ""] {
        let reference = display(&format!("日\n&#xfeff;本{end}"));
        assert!(reference.starts_with("日 \u{feff}本"), "{reference:?}");
        assert_eq!(
            display(&format!("日\n<span>&#xfeff;</span>本{end}")),
            reference
        );
    }
}

#[test]
fn isolated_edges() {
    for direction in ["ltr", "rtl"] {
        for isolation in ["isolate", "embed", "bidi-override", "isolate-override"] {
            let mark =
                format!("<span style='direction:{direction};unicode-bidi:{isolation}'>\n</span>");
            for body in [
                format!("{mark}A B<br>x"),
                format!("<b>{mark}</b>A B<br>x"),
                format!("A B<br>x{mark}"),
            ] {
                let (doc, style) = paragraph(&body);
                let runs = pieces(&doc, &style);
                assert_eq!(first_line_input(&runs), "A B\nx", "{body}");
            }
        }
    }
}

fn first_line_input(runs: &[Piece]) -> String {
    let mut text = String::new();
    let mut raw = 0;
    for piece in runs {
        if let Piece::Text { text: part, style } = piece {
            raw += part.len();
            if !style.reset_context.inline_control {
                text.push_str(part);
            }
            assert_eq!(
                crate::render::first_line_text::text_offset(runs, raw),
                text.find('\n').unwrap_or(text.len())
            );
        }
    }
    text
}

mod boundaries;
