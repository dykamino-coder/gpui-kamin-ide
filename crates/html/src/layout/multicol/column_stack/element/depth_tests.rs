//! Deep phase traversal independently of DOM admission and reflow limits.

use super::*;
use crate::hooks::{IntoHooked, Wrap};
use crate::layout::fragment::types::{FragmentHandle, StackAxis};
use crate::layout::multicol::deferred::Recipe;
use crate::layout::options::RenderOpts;
use gpui::{AnyElement, AvailableSpace, IntoElement, ParentElement, Styled, size};
use std::{cell::Cell, cell::RefCell, rc::Rc};

struct PrepaintOnly(AnyElement);

struct LaidChild(AnyElement, LayoutId);

impl Wrap for LaidChild {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.0
    }
    fn prepaint_async<'a, 'env: 'a>(
        &'a mut self,
        stack: &'a mut gpui::PrepaintStack,
        _: Bounds<Pixels>,
        context: gpui::PrepaintContext<'env>,
    ) -> gpui::PrepaintFuture<'a, ()> {
        Box::pin(async move {
            self.0.prepaint_async(stack, context).await;
        })
    }

    fn request_layout(&mut self, _: &mut Window, _: &mut App) -> LayoutId {
        self.1
    }
}

impl Wrap for PrepaintOnly {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.0
    }
    fn prepaint_async<'a, 'env: 'a>(
        &'a mut self,
        stack: &'a mut gpui::PrepaintStack,
        _: Bounds<Pixels>,
        context: gpui::PrepaintContext<'env>,
    ) -> gpui::PrepaintFuture<'a, ()> {
        Box::pin(async move {
            self.0.prepaint_async(stack, context).await;
        })
    }

    fn paint(&mut self, _: Bounds<Pixels>, _: &mut Window, _: &mut App) {}
}

#[test]
fn multicol_prepaint_at_four_times_browser_depth_on_eight_mib() {
    std::thread::Builder::new()
        .stack_size(8 * 1024 * 1024)
        .spawn(|| {
            let mut app = gpui::TestAppContext::single();
            let window = app.add_empty_window();
            let visits = Rc::new(Cell::new(0));
            let leaf = visits.clone();
            window.draw(
                point(px(0.), px(0.)),
                size(px(20.), px(20.)),
                |window, app| {
                    let recipe = recipe();
                    let mut inner =
                        gpui::canvas(move |_, _, _| leaf.set(leaf.get() + 1), |_, _, _, _| {})
                            .w(px(2.))
                            .h(px(1.))
                            .into_any_element();
                    // Prepare each layout before adding its parent. This isolates
                    // prepaint from the separately bounded DOM and layout builders.
                    for _ in 0..4 * 1026 {
                        let slot = Rc::new(RefCell::new(Some(inner)));
                        let copy = FragmentHandle::new(move || slot.borrow_mut().take().unwrap());
                        let mut children = recipe.children(1., window, app);
                        assert_eq!(children.len(), 1);
                        let child = &mut children[0];
                        child.el = copy.element();
                        child.frags.clear();
                        child.fragment_builders.clear();
                        child.copier = None;
                        child.regrow = None;
                        child.paginate = None;
                        child.breaks_w = None;
                        child.measure = None;
                        child.watched = None;
                        let stack = ColumnStack::new(
                            children,
                            2,
                            0.,
                            Some(1.),
                            None,
                            None,
                            None,
                            Default::default(),
                        );
                        inner = gpui::div()
                            .w(px(2.))
                            .h(px(1.))
                            .child(stack.into_hooked())
                            .into_any_element();
                        let layout = inner.request_layout(window, app);
                        inner.layout_as_root(
                            size(
                                AvailableSpace::Definite(px(2.)),
                                AvailableSpace::Definite(px(1.)),
                            ),
                            window,
                            app,
                        );
                        inner = LaidChild(inner, layout).hooked();
                    }
                    PrepaintOnly(inner).into_hooked()
                },
            );
            assert_eq!(
                visits.get(),
                1,
                "the complete prepaint walk must reach the leaf"
            );
        })
        .unwrap()
        .join()
        .unwrap();
}

fn recipe() -> Rc<Recipe> {
    let tree = crate::document::parsed::parse(
        "<section style='column-count:2;column-gap:0'><div style='width:2px;height:1px'></div></section>",
        "",
    );
    let mut opts = RenderOpts {
        viewport: (20., 20.),
        normal_line_height: 1.2,
        text: Default::default(),
        cx: Default::default(),
        frag: Default::default(),
    };
    opts.cx.values.doc = crate::layout::cx::BuildDoc::of(tree.doc.clone());
    opts.cx.values.viewport = opts.viewport;
    crate::style::cascade::materialize::materialize(
        &tree,
        opts.root_style().style_rc(),
        opts.cx.vcx(),
    );
    let host = tree
        .iter()
        .find_map(|node| match node {
            crate::dom::Node::Element(element) if element.tag == "html" => {
                element.children.iter().find_map(|node| match node {
                    crate::dom::Node::Element(body) if body.tag == "body" => {
                        body.children.iter().find_map(|node| match node {
                            crate::dom::Node::Element(section) if section.tag == "section" => {
                                Some(section)
                            }
                            _ => None,
                        })
                    }
                    _ => None,
                })
            }
            _ => None,
        })
        .expect("authored multicol");
    let merged = crate::style::cascade::materialize::box_style(
        &opts.root_style(),
        &host.style,
        opts.cx.vcx(),
    );
    Recipe::new(
        host,
        &merged,
        &opts,
        2,
        Some(1.),
        StackAxis::Horizontal,
        None,
    )
    .unwrap()
}
