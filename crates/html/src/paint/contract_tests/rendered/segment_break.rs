//! CSS 2 margin collapse through a phantom inline line.

use super::quads;

#[test]
fn blank_inline_does_not_separate_margins() {
    let render = |middle: &str| {
        quads(
            &format!(
                "<div style='border:1px solid'><div style='height:1px;background:red;margin-bottom:30px'></div>{middle}<div style='height:1px;margin-top:20px;background:blue'></div></div>"
            ),
            300.,
            180.,
        )
    };
    let joined = render("");
    assert!(!joined.is_empty());
    for blank in ["\n", "\t", " ", "\n\t"] {
        assert_eq!(render(&format!("<span>{blank}</span>")), joined);
        assert_eq!(render(&format!("<span><i>{blank}</i></span>")), joined);
    }
    for line in [
        "<span>x</span>",
        "<span style='white-space:pre'>\n</span>",
        "<span><br></span>",
    ] {
        assert_ne!(render(line), joined, "{line}");
    }
}

#[test]
fn trimmed_break_keeps_empty_inline_metrics() {
    let render = |content: &str| {
        quads(
            &format!(
                "<div style='font:16px/20px monospace;background:red'><span style='line-height:100px'>{content}</span>x<br>y</div>"
            ),
            300.,
            200.,
        )
    };
    let reference = render("");
    assert!(!reference.is_empty());
    assert_eq!(render("\n"), reference);
    assert_eq!(render(" "), reference);
}

#[test]
fn first_line_reserves_space_for_inline_block() {
    let render = |width: usize| {
        quads(
            &format!(
                "<style>div{{font:10px/10px monospace;width:65px;background:red}}div::first-line{{color:red}}</style><div>A <span style='display:inline-block;width:{width}px'>XXXX</span> B</div>"
            ),
            180.,
            100.,
        )
    };
    let short = render(5);
    let long = render(50);
    assert!(!short.is_empty());
    assert_ne!(short, long);
    assert_eq!(long[0].0.size.height, gpui::px(20.));
}

#[test]
fn end_trim_stops_at_bottom_padding_before_phantom_inline() {
    let render = |trim: &str| {
        quads(
            &format!(
                "<div style='margin-trim:{trim}'><div style='padding-bottom:1px;background:red'><div style='height:1px;margin-bottom:20px'></div></div><span><i></i></span></div>"
            ),
            300.,
            180.,
        )
    };
    let reference = render("none");
    assert_eq!(reference[0].0.size.height, gpui::px(22.));
    assert_eq!(render("block-end"), reference);
}

mod shared;
