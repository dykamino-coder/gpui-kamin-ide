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
