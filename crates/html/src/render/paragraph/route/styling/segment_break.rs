//! Cascade and first-line boundaries through the actual paragraph adapters.

use super::*;
use crate::document::Document;
use crate::dom::{Element, Node};
use crate::hooks::IntoHooked;
use crate::layout::options::RenderOpts;
use crate::render::paragraph::route::{NativeRequest, paragraph_pieces_routed};
use crate::style::values::value::Len;
use gpui::{AvailableSpace, IntoElement, ParentElement, Styled, div, point, px, size};
use std::{cell::Cell, rc::Rc};

fn owner(nodes: &[Node]) -> Option<&Element> {
    nodes.iter().find_map(|node| match node {
        Node::Element(e) if e.tag == "section" => Some(e),
        Node::Element(e) => owner(&e.children),
        _ => None,
    })
}

fn setup(css: &str, text: &str) -> (Document, RenderOpts, BoxStyle) {
    let doc = Document::builder(&format!(
        "<style>section{{font:10px/10px monospace;color:black}}section::first-line{{color:red}}{css}</style><section>{text}</section>"
    ), "").build().unwrap();
    let opts = doc.frame_opts(&RenderOpts {
        text: Default::default(),
        viewport: (300., 300.),
        normal_line_height: 1.2,
        cx: crate::render::child_builder::bound_cx(),
        frag: Default::default(),
    });
    crate::style::cascade::materialize::materialize(
        doc.nodes(),
        opts.root_style().style_rc(),
        doc.values(),
    );
    let e = owner(doc.nodes()).unwrap();
    let mut style = BoxStyle::shared(e.style.used().style);
    crate::layout::box_tree::pseudo_line_layers::install(e, &mut style, doc.values());
    (doc, opts, style)
}

fn pair(line: &str, letter: &str) -> (BoxStyle, BoxStyle, BoxStyle) {
    let (doc, opts, block) = setup(
        &format!("section::first-line{{{line}}}section::first-letter{{{letter}}}"),
        "AB",
    );
    let pieces = inline::collect(
        &owner(doc.nodes()).unwrap().children,
        &block,
        &mut |_, _| None,
        &opts.cx,
    );
    let dressed = style_pieces(
        pieces,
        &block,
        2,
        block.reset_text_box.first_line.as_deref().unwrap(),
        opts.cx.text_fonts(),
        doc.values(),
    );
    let [
        inline::Piece::Text { style: a, .. },
        inline::Piece::Text { style: b, .. },
    ] = dressed.as_slice()
    else {
        panic!("expected two styled runs")
    };
    (a.clone(), b.clone(), block)
}

#[test]
fn segment_break_letter_inherits_size() {
    let (a, b, _) = pair("font-size:20px", "color:red");
    assert_eq!(b.inh.font.font_size, Some(Len::Px(20.)));
    assert_eq!(a.inh.font.font_size, b.inh.font.font_size);
}

#[test]
fn segment_break_explicit_block_color() {
    let (a, b, block) = pair("color:red", "color:black");
    assert_ne!(b.inh.ui.color, block.inh.ui.color);
    assert_eq!(a.inh.ui.color, block.inh.ui.color);
}

#[test]
fn segment_break_shared_properties() {
    let (a, b, _) = pair(
        "font-size:20px;font-weight:700;line-height:28px;word-spacing:4px;letter-spacing:3px",
        "font-weight:400;font-size:125%;background:lime;opacity:0.5;text-decoration:underline;vertical-align:3px",
    );
    assert_eq!(a.inh.font.font_size, Some(Len::Px(25.)));
    assert_eq!(a.inh.font.font_weight, Some(400));
    assert_eq!(a.inh.font.line_height, Some(Len::Px(28.)));
    assert_eq!(a.inh.text_flow.word_spacing, Some(Len::Px(4.)));
    assert_eq!(a.inh.text_flow.letter_spacing, Some(Len::Px(3.)));
    assert_eq!(a.reset_effects.opacity, Some(0.5));
    assert!(a.reset_text_box.td_lines.is_some());
    assert_eq!(a.reset_text_box.vertical_shift_px, Some(-3.));
    assert!(a.inline_decoration.band_color.is_some());
    assert!(b.inline_decoration.band_color.is_none());
}

fn measure(cx: &mut gpui::TestAppContext, css: &str, atom: &str) -> usize {
    let (doc, opts, block) = setup(css, &format!("AA BB{atom}"));
    let nodes = owner(doc.nodes()).unwrap().children.clone();
    let result = Rc::new(Cell::new(usize::MAX));
    let seen = result.clone();
    let cx = cx.add_empty_window();
    cx.draw(
        point(px(0.), px(0.)),
        size(px(300.), px(300.)),
        move |window, app| {
            let mut row =
                crate::layout::float::split_flow::FirstLine(Rc::new(move |at, width, report| {
                    seen.set(at);
                    let request = NativeRequest {
                        style: &block,
                        built: &Cell::new(false),
                        first_line: Some(report),
                    };
                    let para = paragraph_pieces_routed(
                        &nodes,
                        &block,
                        &opts,
                        at,
                        block.reset_text_box.first_line.as_deref().unwrap(),
                        Some(&request),
                    );
                    div().w(width).child(para).into_any_element()
                }))
                .hooked();
            row.layout_as_root(
                size(
                    AvailableSpace::Definite(px(21.)),
                    AvailableSpace::MinContent,
                ),
                window,
                app,
            );
            div()
        },
    );
    result.get()
}

#[gpui::test]
fn segment_break_percentage_row(cx: &mut gpui::TestAppContext) {
    for width in ["20%", "calc(20% + 1px)"] {
        let atom = format!("<span style='display:inline-block;width:{width};height:1px'></span>");
        let at = measure(cx, "", &atom);
        assert!(
            (2..=3).contains(&at),
            "{width}: BB must be outside first line, got {at}"
        );
    }
}

#[gpui::test]
fn segment_break_routes(cx: &mut gpui::TestAppContext) {
    for css in [
        "",
        "section{user-select:none;pointer-events:none}",
        "section{cursor:pointer;user-select:none}",
    ] {
        for atom in [
            "",
            "<span style='display:inline-block;width:4px;height:1px'></span>",
        ] {
            let at = measure(cx, css, atom);
            assert!((2..=3).contains(&at), "{css} {atom}: {at}");
        }
    }
}
