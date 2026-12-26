//! First-letter layout must paint like a real box at the source position.

use super::quads;

fn same_box(container: &str, content: &str, rule: &str) {
    let page = |explicit: bool| {
        let selector = if explicit { ".letter" } else { ".host::first-letter" };
        let body = if explicit {
            content.replace('[',"<span class=letter>").replace(']',"</span>")
        } else {
            content.replace(['[',']'],"")
        };
        let body = container.replace("{}", &body);
        format!("<!doctype html><style>body,p,ul{{margin:0}} body{{font:18px/1.2 monospace}}\
            .host{{width:155px}} {selector}{{{rule}}}</style>{body}")
    };
    let reference = quads(&page(true),300.,300.);
    assert!(!reference.is_empty(),"{container}");
    assert_eq!(quads(&page(false),300.,300.),reference,"{container} {content} {rule}");
}

const P: &str = "<p class=host>{}</p>";
const EDGES: &str = "padding:3px 6px;margin:0 7px;border:2px solid blue;background:lime;font-size:1.5em";

#[test]
fn edges_and_background_belong_to_the_letter() {
    for rule in [EDGES, "margin-left:17px;margin-right:8px", "border:4px solid red;padding:3px",
        "background:linear-gradient(red,blue);padding:2px", "vertical-align:super;background:lime"] {
        same_box(P, "[A]bc", rule);
    }
}

#[test]
fn float_wraps_text_over_multiple_lines() {
    for side in ["left","right"] {
        same_box(P,"[M]any words wrap around this large initial letter and run below it.",
            &format!("float:{side};font-size:2em;line-height:1.1;margin:0 6px;background:lime"));
    }
}

#[test]
fn innermost_parent_and_explicit_block_value() {
    same_box(P,"<b><i>[A]bc</i></b>", EDGES);
    same_box("<p class=host style='font-size:24px'>{}</p>",
        "<b style='font-size:12px'><i>[A]bc</i></b>", "font-size:24px;background:lime");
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
    let render = |rule:&str| quads(&format!(
        "<style>p:before{{content:'“'}}p{{font:16px monospace}}{rule}</style><p>Abc</p>"
    ),300.,150.);
    let styled = render("p:first-letter{font-size:40px;background:lime}");
    let glyphs = |scene: &[(gpui::Bounds<gpui::Pixels>,gpui::Hsla)]| scene.iter()
        .filter(|(_,c)|c.a == 0.999).map(|(b,_)|f32::from(b.size.height)).collect::<Vec<_>>();
    let plain = glyphs(&render(""));
    let large = glyphs(&styled);
    assert_eq!(large.len(),4);
    assert!(large[0]>plain[0] && large[1]>plain[1]);
    assert_eq!(large[2..],plain[2..]);
}

#[test]
fn preceding_atoms_and_forced_breaks_exclude_later_text() {
    for prefix in ["<br>","<img style='width:8px;height:8px'>","<span style='display:inline-block'>X</span>"] {
        let page = |rule:&str|quads(&format!("<style>p::first-letter{{{rule}}}</style><p>{prefix}Abc</p>"),300.,150.);
        assert_eq!(page(EDGES),page(""),"{prefix}");
    }
}

#[test]
fn nested_initial_letter_sizes_the_whole_unit() {
    let page = |content: &str| quads(&format!(
        "<style>p{{font:16px/20px monospace;width:155px}}p:first-letter{{initial-letter:2;background:red}}</style><p>{content}</p>"
    ),300.,200.);
    let direct=page("“A!”bc def ghi jkl mno");
    let nested=page("<span>“A!”bc def ghi jkl mno</span>");
    assert_eq!(nested,direct);
    let heights:Vec<_>=nested.iter().filter(|(_,c)|c.a==0.999).map(|(b,_)|f32::from(b.size.height)).collect();
    assert!(heights[1]>heights[4],"{heights:?}");
}

#[test]
fn paused_keyframes_style_the_letter_alone() {
    let page=|rule:&str| quads(&format!(
        "<style>@keyframes paint{{from,to{{background:lime}}}}p:first-letter{{{rule}}}</style><p>Abc</p>"
    ),300.,150.);
    let expected=page("background:lime");
    assert_ne!(expected,page(""));
    assert_eq!(page("animation:paint 1s both paused"),expected);
}

#[test]
fn out_of_flow_content_does_not_consume_the_letter() {
    for prefix in ["<span style='float:right'>X</span>","<i style='position:absolute'>X</i>","<span style='display:none'>X</span>","<br style='display:contents'>"] {
        same_box(P,&format!("{prefix}[A]bc"),EDGES);
    }
}
