//! `<svg>` с `<foreignObject>`: внутри — независимый контекст форматирования HTML в порядке
//! покраски SVG. Каждый `foreignObject` раскладывается и снимается в PNG отдельным слоем, слой
//! подставляется в дерево как `<image>`, и весь рисунок растрируется как обычный `<svg>`;
//! единственный вклад с `mix-blend-mode` смешивается с подложкой хоста.
mod geometry;
mod layer;
use crate::dom::{Element, Node};
use crate::layout::options::RenderOpts;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, px};

pub(super) fn contains(e: &Element) -> bool {
    e.tag.eq_ignore_ascii_case("foreignObject")
        || e.children
            .iter()
            .any(|node| matches!(node, Node::Element(child) if gpui::descend(|| contains(child))))
}

pub(super) fn element(input: super::SvgContent<'_>, opts: &RenderOpts) -> Option<AnyElement> {
    let e = input.element;
    let root_paint = input.root_paint;
    let frame = opts.cx.frame();
    let values = frame.values.keep();
    let (w, h) = crate::layout::replaced::svg_size::size_of(e);
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let tree = e.clone();
    let opts = opts.clone();
    let mut wrapper = gpui::div().w(px(w)).h(px(h)).flex_shrink_0();
    if let Some(bg) = e
        .style
        .used()
        .reset_background
        .background
        .filter(|_| input.root_paint == super::RootPaint::Svg)
    {
        wrapper = wrapper.bg(bg.to_hsla());
    }
    let blend = geometry::sole_blend(e);
    let element = wrapper
        .child(
            gpui::canvas(
                move |_, window, cx| {
                    let mut tree = tree;
                    let zoom = tree.style.used().inh.font.zoom_eff.unwrap_or(1.0);
                    let viewport = crate::dom::resource_facts::view_box_ratio(&tree)
                        .unwrap_or((w / zoom, h / zoom));
                    let scale = (w / viewport.0).max(h / viewport.1);
                    let mut layers = Vec::new();
                    layer::prepare(
                        &mut tree,
                        &opts.root_style(),
                        &opts,
                        viewport,
                        scale,
                        window,
                        cx,
                        &mut layers,
                    );
                    (tree, layers)
                },
                move |mut bounds, (mut tree, layers), window, cx| {
                    let vcx = values.vcx();
                    for mut layer in layers {
                        let uri = match layer.cached.take() {
                            Some(uri) => Some(uri),
                            None => window
                                .paint_scene_to_png(layer.size, layer.density, |window| {
                                    if let Some(element) = &mut layer.element {
                                        element.paint(window, cx);
                                    }
                                })
                                .ok()
                                .map(|png| layer::cache(layer.key, &png, vcx)),
                        };
                        if let Some(uri) = uri {
                            layer::set_image(&mut tree, layer.node_id, uri);
                        }
                    }
                    let markup = super::serialize::serialize_sized(&tree, w, h, 0.0, 0.0, vcx);
                    let request = super::raster::request(w, h, root_paint);
                    if let Some(image) = super::raster::rasterize_request(&markup, request, vcx) {
                        bounds.size = gpui::size(px(w), px(h));
                        super::device_image::paint(window, bounds, image);
                    }
                },
            )
            .absolute()
            .size_full(),
        )
        .into_any_element();
    let style = crate::style::computed::Computed {
        reset_effects: crate::style::computed::StyleGroup::new(
            crate::style::computed::ResetEffects {
                blend,
                ..Default::default()
            },
        ),
        ..Default::default()
    };
    Some(crate::paint::effects::grouped::grouped(
        element,
        &crate::style::computed::BoxStyle::new(style),
        frame,
    ))
}
