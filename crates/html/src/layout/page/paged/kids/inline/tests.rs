//! Page IFC factories retain current lines and preserve start-edge progress.
use super::*;
use crate::layout::fragment::token::{Space, fc::FcState};
use crate::style::values::value::Len;
use gpui::{AvailableSpace, point, px, size};

mod pages;

fn source() -> InlinePaint {
    let opts = RenderOpts {
        viewport: (400., 400.),
        normal_line_height: 1.2,
        text: Default::default(),
        cx: Default::default(),
        frag: Default::default(),
    };
    let mut root = opts.root_style();
    root.inh.font.line_height = Some(Len::Px(20.));
    root.inh.text_flow.preserve_newlines = Some(true);
    root.inh.text_flow.orphans = Some(1);
    root.inh.text_flow.widows = Some(1);
    paint_inline(&opts, &root, &[Node::Text("a\na\na".into())], (3., 7., 5.))
        .expect("anonymous IFC")
}

#[gpui::test]
fn anonymous_source_builds_only_current_lines_at_each_page_width(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    cx.draw(
        point(px(0.), px(0.)),
        size(px(400.), px(400.)),
        |window, app| {
            let source = source();
            let mut input = None;
            for (index, width) in [80., 40., 100.].into_iter().enumerate() {
                let space = Space {
                    inline_size: Some(width),
                    block_size: Some(25.),
                    ..Space::pages()
                };
                let (mut element, cursor) = source(space, 0., input).unwrap();
                let laid = element.layout_as_root(
                    size(
                        AvailableSpace::Definite(px(width)),
                        AvailableSpace::MaxContent,
                    ),
                    window,
                    app,
                );
                let selected = cursor.selected().unwrap();
                assert_eq!(selected.lines, 1);
                assert_eq!(selected.block_size, 20.);
                assert_eq!(f32::from(laid.height), if index == 0 { 25. } else { 20. });
                match &selected.next {
                    Some(token) => {
                        let FcState::Inline(state) = &token.fc else {
                            panic!("IFC token")
                        };
                        assert_eq!(state.text_pos, (index + 1) * 2);
                    }
                    None => assert_eq!(index, 2),
                }
                input = selected.next;
                element.prepaint_at(point(px(0.), px(0.)), window, app);
                let painted = cursor.selected().unwrap();
                assert_eq!((painted.lines, painted.block_size), (1, 20.));
            }
            assert!(input.is_none());
            gpui::div()
        },
    );
}

#[gpui::test]
fn start_padding_preserves_empty_page_progress_and_signed_margin_room(
    cx: &mut gpui::TestAppContext,
) {
    let cx = cx.add_empty_window();
    cx.draw(
        point(px(0.), px(0.)),
        size(px(400.), px(400.)),
        |window, app| {
            let source = source();
            for (offset, expected_lines) in [(0., 1), (-15., 1), (1., 0)] {
                let space = Space {
                    inline_size: Some(80.),
                    block_size: Some(10.),
                    ..Space::pages()
                };
                let (mut element, cursor) = source(space, offset, None).unwrap();
                let laid = element.layout_as_root(
                    size(
                        AvailableSpace::Definite(px(80.)),
                        AvailableSpace::MaxContent,
                    ),
                    window,
                    app,
                );
                let selected = cursor.selected().unwrap();
                assert_eq!(selected.lines, expected_lines, "offset {offset}");
                let next = selected.next.expect("remaining text");
                if expected_lines > 0 {
                    assert_eq!(f32::from(laid.height), 25.);
                    assert_eq!(next.consumed, 20.);
                } else {
                    assert_eq!(next.seq, 0);
                    assert_eq!(next.consumed, 0.);
                    assert!(next.flags.break_before);
                }
            }
            gpui::div()
        },
    );
}
