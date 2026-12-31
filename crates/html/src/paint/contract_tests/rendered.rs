//! Пробы готового документа: однократная краска реального HTML и видимые сплошные квады
//! в порядке краски (граница ∩ маска, после переноса). Для unit-тестов потребителей.

use gpui::{
    AnyElement, AvailableSpace, Bounds, Context, Hsla, IntoElement, ParentElement, Pixels, Render,
    Styled, TestAppContext, Window, canvas, point, px, size,
};
use std::{cell::RefCell, rc::Rc};

/// The key space the probed document records its hit entries in.
const SPACE: u64 = 1;

/// Visible quads with the paint group holding each (0: no group).
type Quads = Rc<RefCell<Vec<(Bounds<Pixels>, Hsla, usize)>>>;

/// The document's frame inside a real view (element state needs a current view);
/// every redraw builds the document element again.
struct Frame {
    build: Rc<dyn Fn() -> AnyElement>,
    sink: Quads,
    size: (f32, f32),
}

impl Render for Frame {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let (build, sink, (w, h)) = (self.build.clone(), self.sink.clone(), self.size);
        canvas(
            move |_, window, cx| {
                let mut root = build();
                root.layout_as_root(
                    size(
                        AvailableSpace::Definite(px(w)),
                        AvailableSpace::Definite(px(h)),
                    ),
                    window,
                    cx,
                );
                window.with_hit_space(SPACE, |window| {
                    root.prepaint_at(point(px(0.), px(0.)), window, cx)
                });
                root
            },
            move |_, mut root, window, cx| {
                let extent = Bounds::new(point(px(0.), px(0.)), size(px(w), px(h)));
                let (_, record) = window
                    .with_hit_space(SPACE, |window| {
                        window.record_paint(extent, cx, |window, cx| root.paint(window, cx))
                    })
                    .expect("document paint");
                let mut sink = sink.borrow_mut();
                sink.clear();
                collect(record.scene(), window.scale_factor(), &mut sink);
                // The frame shows what was recorded.
                window
                    .paint_plan(
                        &gpui::PaintPlan::record(record),
                        gpui::PaintPlacement {
                            source: point(px(0.), px(0.)),
                            destination: point(px(0.), px(0.)),
                            clip: extent,
                        },
                    )
                    .expect("document replay");
            },
        )
        .size_full()
    }
}

/// Visible solid quads of `html` laid out in a `w × h` viewport, in paint order.
pub(crate) fn quads(html: &str, w: f32, h: f32) -> Vec<(Bounds<Pixels>, Hsla)> {
    plain(open(html, Mode::Plain, w, h, |_, sink| sink.take()))
}

/// Visible quads with their paint group (one per effect instance; 0: none).
pub(crate) fn grouped(html: &str, w: f32, h: f32) -> Vec<(Bounds<Pixels>, Hsla, usize)> {
    open(html, Mode::Plain, w, h, |_, sink| sink.take())
}

fn plain(found: Vec<(Bounds<Pixels>, Hsla, usize)>) -> Vec<(Bounds<Pixels>, Hsla)> {
    found.into_iter().map(|(b, c, _)| (b, c)).collect()
}

/// The same for a print document on the default WPT page box (5in × 3in sheet,
/// 0.5in margins): sheets laid out by the page stack in a `w × h` window.
pub(crate) fn printed(html: &str, w: f32, h: f32) -> Vec<(Bounds<Pixels>, Hsla)> {
    plain(open(html, Mode::Print, w, h, |_, sink| sink.take()))
}

/// The cursor of the element the frame's hit entries name at each window
/// point (`host::pointer`: its `cursor`, the I-beam over text, else the arrow).
pub(crate) fn cursors(
    html: &str,
    print: bool,
    w: f32,
    h: f32,
    points: &[(f32, f32)],
) -> Vec<gpui::CursorStyle> {
    open(html, Mode::of(print), w, h, |vcx, _| {
        points
            .iter()
            .map(|&(x, y)| {
                vcx.update(
                    |window, _| match window.element_at(point(px(x), px(y)), SPACE) {
                        Some(target) => target.cursor.unwrap_or(if target.text {
                            gpui::CursorStyle::IBeam
                        } else {
                            gpui::CursorStyle::Arrow
                        }),
                        None => gpui::CursorStyle::Arrow,
                    },
                )
            })
            .collect()
    })
}

/// Every entry the frame's query tests at `(x, y)` (`Window::hit_trace`).
pub(crate) fn hit_trace(
    html: &str,
    print: bool,
    w: f32,
    h: f32,
    (x, y): (f32, f32),
) -> Vec<String> {
    open(html, Mode::of(print), w, h, |vcx, _| {
        vcx.update(|window, _| window.hit_trace(point(px(x), px(y)), SPACE))
    })
}

/// `quads` of the document the host keeps between frames
/// (`Document::render_viewport`).
pub(crate) fn kept_quads(html: &str, w: f32, h: f32) -> Vec<(Bounds<Pixels>, Hsla)> {
    plain(open(html, Mode::Kept, w, h, |_, sink| sink.take()))
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Plain,
    Kept,
    Print,
}

impl Mode {
    fn of(print: bool) -> Self {
        if print { Self::Print } else { Self::Plain }
    }
}

fn open<R>(
    html: &str,
    mode: Mode,
    w: f32,
    h: f32,
    inspect: impl FnOnce(&mut gpui::VisualTestContext, &Quads) -> R,
) -> R {
    let print = mode == Mode::Print;
    let document = Rc::new(
        crate::Document::builder(html, crate::BROWSER_CSS)
            .print(print)
            .build()
            .expect("test document"),
    );
    let (sheet, margin) = ((480., 288.), 48.);
    let area = (sheet.0 - 2. * margin, sheet.1 - 2. * margin);
    let options = crate::layout::options::RenderOpts {
        text: gpui::TextStyle::default(),
        viewport: if print { area } else { (w, h) },
        normal_line_height: 1.2,
        cx: Default::default(),
        frag: Default::default(),
    };
    let build: Rc<dyn Fn() -> AnyElement> = Rc::new(move || {
        if print {
            let geom_for: crate::layout::page::page_stack::PageGeomFn = Rc::new(
                move |_, _: &str| crate::layout::page::page_stack::PageGeom {
                    size: sheet,
                    margin: [margin; 4],
                    border: (0., gpui::black()),
                    outline: (0., 0., gpui::black()),
                    padding: [0.; 4],
                    bg: gpui::white(),
                    canvas: None,
                    area,
                    turn: 0,
                },
            );
            let stack = crate::layout::page::paged::render_paged_select(
                document.nodes(),
                &document.frame_opts(&options),
                geom_for,
                None,
                None,
            );
            gpui::div()
                .w(px(w))
                .h(px(h))
                .child(document.scoped(stack))
                .into_any_element()
        } else if mode == Mode::Kept {
            gpui::div()
                .size_full()
                .child(document.render_viewport(&options))
                .into_any_element()
        } else {
            gpui::div()
                .children(document.render(&options))
                .into_any_element()
        }
    });
    let sink: Quads = Rc::default();
    let mut cx = TestAppContext::single();
    let (_, vcx) = cx.add_window_view(|_, _| Frame {
        build,
        sink: sink.clone(),
        size: (w, h),
    });
    vcx.update(|window, app| {
        window.refresh();
        window.draw(app).clear(app);
    });
    inspect(vcx, &sink)
}

/// Colour of the last painted quad covering `(x, y)`.
pub(crate) fn top(quads: &[(Bounds<Pixels>, Hsla)], x: f32, y: f32) -> Option<Hsla> {
    quads
        .iter()
        .rev()
        .find(|(b, _)| b.contains(&point(px(x), px(y))))
        .map(|(_, c)| *c)
}

mod atoms;
mod below_flow;
mod collect;
mod continuations;
mod first_line;
mod float_groups;
mod floats;
use collect::collect;

mod positioned_float;
mod self_align;
mod stack_levels;
mod stack_queue;
