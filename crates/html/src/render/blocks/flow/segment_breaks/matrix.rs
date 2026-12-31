//! CSS Text 3 §4.1.1 and §4.1.3. Each cell covers plain whitespace
//! followed by a tab (first owner), and whitespace around LF (LF owner).
//! F = first run's spacing, L = first LF's spacing, - = no space.
//! Bidi controls are transparent, with ordinary text outside this table.

use super::*;
use crate::style::values::value::Len;

const ATOM: &str = "<button>X</button>";
const MARK: &str = "\u{200e}\u{200f}\u{61c}\u{202a}\u{202c}\u{2066}\u{2069}";
const ROWS: [(&str, [&str; 7]); 7] = [
    //         text  wide  punct ZWSP  atom  mark  br
    ("A", ["FL", "FL", "F-", "F-", "FL", "FL", "--"]),
    ("日", ["FL", "F-", "F-", "F-", "FL", "FL", "--"]),
    ("、", ["F-", "F-", "F-", "F-", "F-", "F-", "--"]),
    ("\u{200b}", ["F-", "F-", "F-", "F-", "F-", "F-", "--"]),
    (ATOM, ["FL", "FL", "F-", "F-", "FL", "FL", "--"]),
    (MARK, ["FL", "FL", "F-", "F-", "FL", "FL", "--"]),
    ("<br>", ["--", "--", "--", "--", "--", "--", "--"]),
];

fn collect(body: &str) -> Vec<Piece> {
    let html = format!("<div style='letter-spacing:10px'>{body}</div>");
    let doc = Document::builder(&html, "").build().unwrap();
    crate::style::cascade::materialize::materialize(
        doc.nodes(),
        &Rc::new(Computed::default()),
        doc.values(),
    );
    let parent = div(doc.nodes()).unwrap();
    inline::collect(
        &parent.children,
        &BoxStyle::shared(parent.style.used().style),
        &mut |e, _| (e.tag == "button").then(|| Piece::Atom(gpui::Empty.into_any_element())),
        &Default::default(),
    )
}

#[test]
fn space_owner_at_every_boundary() {
    for (left, row) in ROWS {
        for ((right, _), cell) in ROWS.into_iter().zip(row) {
            for (sep, expected) in ["\t", "\n"].into_iter().zip(cell.chars()) {
                let body = format!(
                    "a{left}<span style='word-spacing:40px'> </span>\
                    <span style='word-spacing:20px'>{sep}</span> {right}b"
                );
                let pieces = collect(&body);
                let owners: Vec<_> = pieces
                    .iter()
                    .filter_map(|p| match p {
                        Piece::Text { text, style } if text.contains(' ') => {
                            assert_eq!(text, " ", "{body:?}");
                            Some(style.inh.text_flow.word_spacing)
                        }
                        _ => None,
                    })
                    .collect();
                let want = match expected {
                    'F' => vec![Some(Len::Px(40.))],
                    'L' => vec![Some(Len::Px(20.))],
                    _ => vec![],
                };
                assert_eq!(owners, want, "{body:?}");
            }
        }
    }
}

#[test]
fn controls_do_not_hide_the_neighbour_and_survive_the_break() {
    for mark in MARK.chars() {
        let pieces = collect(&format!("a&#8203;{mark}<!---->\n<!---->b"));
        assert!(matches!(&pieces[..],[Piece::Text{text,..}] if *text==format!("a\u{200b}{mark}b")));
    }
}

#[test]
fn spacing_follows_the_surviving_character() {
    for inner in ["", "\n"] {
        let pieces = collect(&format!(
            "<span style='letter-spacing:20px'>日<span>{inner}</span></span>\
            <span style='letter-spacing:0'>本</span><br>x"
        ));
        let Piece::Text { text, style } = &pieces[0] else {
            panic!()
        };
        assert_eq!(text, "日");
        assert_eq!(
            style.reset_text_box.letter_spacing_after,
            Some(Len::Px(10.))
        );
    }
    let pieces = collect("<span style='word-spacing:40px'>A </span>\nB");
    assert!(
        matches!(&pieces[1],Piece::Text{text,style} if text==" B" && style.inh.text_flow.word_spacing.is_none())
    );
}
