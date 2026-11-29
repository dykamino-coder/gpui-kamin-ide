//! The page consumer installs current IFC elements and places their local lines.
use super::*;
use crate::hooks::Hooks;
use crate::layout::page::page_stack::{PageGeom, PageStack};

fn geom(index: usize) -> PageGeom {
    let area = [(80., 25.), (40., 20.), (100., 20.)][index.min(2)];
    PageGeom {
        size: area,
        area,
        margin: [0.; 4],
        padding: [0.; 4],
        border: (0., gpui::black()),
        outline: (0., 0., gpui::black()),
        bg: gpui::white(),
        canvas: None,
        turn: 0,
    }
}

#[gpui::test]
fn page_stack_installs_current_ifc_outputs_beyond_the_initial_copy_supply(
    cx: &mut gpui::TestAppContext,
) {
    let cx = cx.add_empty_window();
    cx.draw(
        point(px(0.), px(0.)),
        size(px(400.), px(400.)),
        |window, app| {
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
            let nodes = vec![Node::Text("a\na\na".into())];
            let percentages =
                crate::layout::fragment::flow::PagePercentages::collect(&nodes, &root, &opts);
            let mut kids = Vec::new();
            let mut icb = vec![Vec::new()];
            let mut fixed = vec![Vec::new()];
            super::super::super::page_kids_from_groups(
                &opts,
                &root,
                &percentages,
                3.,
                7.,
                5.,
                String::new(),
                crate::layout::fragment::ShapeCx {
                    paged: true,
                    viewport: Some(opts.viewport),
                },
                &mut icb,
                &mut fixed,
                &mut kids,
                None,
                true,
                80.,
                25.,
                |els| els,
                |_| false,
                vec![nodes],
                None,
            );
            assert_eq!(kids.len(), 1);
            assert!(kids[0].inline.is_some());
            assert!(kids[0].frags.is_empty());
            let mut stack = PageStack::new(kids, Rc::new(|i, _| geom(i)), icb, fixed, None);
            let bounds = gpui::Bounds {
                origin: point(px(0.), px(0.)),
                size: size(px(400.), px(400.)),
            };
            stack.prepaint(bounds, &mut (), window, app);
            assert!(stack.has_complete_plan());
            assert_eq!(stack.pages.get(), 3);
            assert_eq!(stack.kids[0].frags.len(), 2);
            assert_eq!(
                stack
                    .plan
                    .borrow()
                    .iter()
                    .map(|f| (f.copy, f.col, f.y, f.from, f.h))
                    .collect::<Vec<_>>(),
                [
                    (0, 0, 0., 0., 25.),
                    (1, 1, 0., 25., 20.),
                    (2, 2, 0., 45., 20.)
                ]
            );
            gpui::div()
        },
    );
}
