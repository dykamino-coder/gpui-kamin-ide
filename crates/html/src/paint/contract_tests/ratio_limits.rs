//! A preferred aspect ratio starts from the width after its limits (css-sizing-4 §5).

use super::rendered::{quads, top};

/// Whether the box is `width` x `height` at the origin of a containing block of 120 px.
fn is(style: &str, content: &str, (width, height): (f32, f32)) -> bool {
    let html = format!(
        "<style>html,body{{margin:0}}main{{width:120px}}p{{margin:0;height:56px}}</style>\
         <main><div style='background:red;aspect-ratio:2;{style}'>{content}</div></main>"
    );
    let found = quads(&html, 600., 400.);
    let red = |x, y| top(&found, x, y).map(|color| color.to_rgb()) == Some(gpui::rgb(0xff0000));
    red(width - 1., height - 1.) && !red(width + 1., 1.) && !red(1., height + 1.)
}

#[test]
fn a_ratio_follows_the_relative_limits_of_a_definite_width() {
    for (style, size) in [
        ("width:400px;max-width:50%", (60., 30.)),
        ("width:20px;min-width:50%", (60., 30.)),
        ("width:400px;max-width:calc(100% - 40px)", (80., 40.)),
        ("width:400px;max-width:60px", (60., 30.)),
        ("max-width:50%", (60., 30.)),
    ] {
        assert!(is(style, "", size), "{style}");
    }
}

#[test]
fn only_the_own_maximum_limits_the_content_of_a_box_with_a_ratio() {
    let tall = "<p></p>";
    for (style, size) in [
        ("width:400px;max-width:50%", (60., 56.)),
        ("max-width:50%", (60., 56.)),
        ("width:400px;max-width:50%;max-height:40px", (60., 40.)),
        ("width:400px;max-width:50%;overflow:hidden", (60., 30.)),
    ] {
        assert!(is(style, tall, size), "{style}");
    }
}
