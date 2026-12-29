//! First-letter layout must paint like a real box at the source position.

use super::quads;

fn same_box(container: &str, content: &str, rule: &str) {
    let page = |explicit: bool| {
        let selector = if explicit {
            ".letter"
        } else {
            ".host::first-letter"
        };
        let body = if explicit {
            content
                .replace('[', "<span class=letter>")
                .replace(']', "</span>")
        } else {
            content.replace(['[', ']'], "")
        };
        let body = container.replace(
            "{}",
            &format!("{body}<span style='background:#123'>z</span>"),
        );
        format!(
            "<!doctype html><style>body,p,ul{{margin:0}} body{{font:18px/1.2 monospace}}\
            .host{{width:155px}} {selector}{{{rule}}}</style>{body}"
        )
    };
    let reference = quads(&page(true), 300., 300.);
    assert!(!reference.is_empty(), "{container}");
    assert_eq!(
        quads(&page(false), 300., 300.),
        reference,
        "{container} {content} {rule}"
    );
}

const P: &str = "<p class=host>{}</p>";
const EDGES: &str =
    "padding:3px 6px;margin:0 7px;border:2px solid blue;background:lime;font-size:1.5em";

#[test]
fn edges_and_background_belong_to_the_letter() {
    for rule in [
        EDGES,
        "margin-left:17px;margin-right:8px",
        "border:4px solid red;padding:3px",
        "background:linear-gradient(red,blue);padding:2px",
        "vertical-align:super;background:lime",
    ] {
        same_box(P, "[A]bc", rule);
    }
}

#[test]
fn float_wraps_text_over_multiple_lines() {
    for side in ["left", "right"] {
        same_box(
            P,
            "[M]any words wrap around this large initial letter and run below it.",
            &format!("float:{side};font-size:2em;line-height:1.1;margin:0 6px;background:lime"),
        );
    }
}

#[test]
fn innermost_parent_and_explicit_block_value() {
    same_box(P, "<b><i>[A]bc</i></b>", EDGES);
    same_box(
        "<p class=host style='font-size:24px'>{}</p>",
        "<b style='font-size:12px'><i>[A]bc</i></b>",
        "font-size:24px;background:lime",
    );
    same_box(P, "<b>[“A\u{301}!”]bc</b>", EDGES);
}

#[test]
fn first_formatted_line_of_block_containers() {
    for container in [
        "<div class=host><p>{}</p><p>Later</p></div>",
        "<ul><li class=host>{}</li></ul>",
        "<table><tr><td class=host>{}</td></tr></table>",
        "<span class=host style='display:inline-block'>{}</span>",
        "<p dir=rtl class=host>{}</p>",
        "<p class=host style='writing-mode:vertical-rl;height:180px'>{}</p>",
    ] {
        same_box(container, "[A]bc", EDGES);
    }
}

#[test]
fn a_generated_opening_quote_and_the_letter_are_both_styled() {
    let render = |style: &str, body: &str| {
        quads(
            &format!("<style>p{{font:16px monospace}}{style}</style><p>{body}</p>"),
            300.,
            150.,
        )
    };
    let expected = render("span{font-size:40px;background:lime}", "<span>“A</span>bc");
    assert!(!expected.is_empty());
    assert_eq!(
        render(
            "p:before{content:'“'}p:first-letter{font-size:40px;background:lime}",
            "Abc"
        ),
        expected
    );
}

#[test]
fn preceding_atoms_and_forced_breaks_exclude_later_text() {
    for prefix in [
        "<br>",
        "<img style='width:8px;height:8px'>",
        "<span style='display:inline-block'>X</span>",
    ] {
        let page = |rule: &str| {
            quads(
                &format!("<style>p::first-letter{{{rule}}}</style><p>{prefix}Abc</p>"),
                300.,
                150.,
            )
        };
        assert_eq!(page(EDGES), page(""), "{prefix}");
    }
}

#[test]
fn nested_initial_letter_sizes_the_whole_unit() {
    let page = |content: &str| {
        quads(
            &format!(
                "<style>p{{font:16px/20px monospace;width:155px}}p:first-letter{{initial-letter:2;background:red}}</style><p>{content}</p>"
            ),
            300.,
            200.,
        )
    };
    let direct = page("“A!”bc def ghi jkl mno");
    let nested = page("<span>“A!”bc def ghi jkl mno</span>");
    assert_eq!(nested, direct);
    let single = page("Abc def ghi jkl mno");
    assert!(!nested.is_empty());
    assert!(
        nested[0].0.size.width > single[0].0.size.width,
        "{nested:?}"
    );
}

#[test]
fn paused_keyframes_style_the_letter_alone() {
    let page = |rule: &str| {
        quads(
            &format!(
                "<style>@keyframes paint{{from,to{{background:lime}}}}p:first-letter{{{rule}}}</style><p>Abc</p>"
            ),
            300.,
            150.,
        )
    };
    let expected = page("background:lime");
    assert_ne!(expected, page(""));
    assert_eq!(page("animation:paint 1s both paused"), expected);
}

#[test]
fn out_of_flow_content_does_not_consume_the_letter() {
    for prefix in [
        "<span style='float:right'>X</span>",
        "<i style='position:absolute'>X</i>",
        "<span style='display:none'>X</span>",
        "<br style='display:contents'>",
    ] {
        same_box(P, &format!("{prefix}[A]bc"), EDGES);
    }
}

#[test]
fn inline_and_float_fragments_keep_source_identity() {
    use crate::dom::{Element, Node};
    use crate::style::computed::{BoxStyle, Computed};
    use std::rc::Rc;
    fn get(nodes: &[Node]) -> Option<&Element> {
        nodes.iter().find_map(|n| match n {
            Node::Element(e) if e.tag == "p" => Some(e),
            Node::Element(e) => get(&e.children),
            _ => None,
        })
    }
    for rule in ["color:red", "float:left", "initial-letter:2"] {
        let doc = crate::Document::builder(
            &format!("<style>p:first-letter{{{rule}}}</style><p><i>“A\u{301}!”bc</i></p>"),
            "",
        )
        .build()
        .unwrap();
        crate::style::cascade::materialize::materialize(
            doc.nodes(),
            &Rc::new(Computed::default()),
            doc.values(),
        );
        let block = get(doc.nodes()).unwrap();
        let opts = crate::layout::options::RenderOpts {
            text: Default::default(),
            viewport: (300., 200.),
            normal_line_height: 1.2,
            cx: Default::default(),
            frag: Default::default(),
        };
        let wrapped = crate::layout::box_tree::first_letter::wrap(
            block.children.to_vec(),
            &BoxStyle::shared(block.style.used().style),
            &doc.frame_opts(&opts),
        );
        let Node::Element(original) = &block.children[0] else {
            panic!()
        };
        let Node::Text(source) = &original.children[0] else {
            panic!()
        };
        let Node::Element(inner) = &wrapped[0] else {
            panic!()
        };
        let [Node::Element(letter), Node::Text(rest)] = &inner.children[..] else {
            panic!("missing letter for {rule}")
        };
        assert_eq!(letter.tag, "::first-letter");
        let Node::Text(first) = &letter.children[0] else {
            panic!()
        };
        assert!(source.source().is_some());
        assert_eq!(first.source(), source.source());
        assert_eq!(rest.source(), source.source());
        assert_eq!(first.as_str(), "“A\u{301}!”");
        assert_eq!(format!("{first}{rest}"), source.as_str());
    }
}
