//! A keyed text leaf is claimed across passes with its cache and its lines.

use crate::{
    AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement,
    LayoutId, ParentElement as _, Pixels, Styled as _, StyledText, TestAppContext, Window, div,
    point, px, size,
};

/// Requests its child with layout keys honoured, as a host that vouches for
/// its keys does (`Window::with_layout_keys`).
struct Keyed(AnyElement);

impl IntoElement for Keyed {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

impl Element for Keyed {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        let child = &mut self.0;
        (
            window.with_layout_keys(true, |window| child.request_layout(window, cx)),
            (),
        )
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.0.prepaint(window, cx);
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.0.paint(window, cx);
    }
}

fn words(second: &'static str) -> AnyElement {
    Keyed(
        div()
            .w(px(60.))
            .child(StyledText::new("several words that wrap"))
            .child(StyledText::new(second))
            .into_any_element(),
    )
    .into_any_element()
}

/// Measures (performed and probes) of one draw of `words(second)`.
fn measures(window: &mut crate::VisualTestContext, second: &'static str) -> (u64, u64) {
    let before = crate::taffy::layout_work();
    window.draw(
        point(px(0.), px(0.)),
        size(px(200.), px(200.)),
        move |_, _| words(second),
    );
    let work = crate::taffy::layout_work().since(&before);
    (
        work.measures_performed + work.measures_probed,
        work.nodes_claimed,
    )
}

#[crate::test]
fn an_unchanged_text_leaf_is_not_measured_again(cx: &mut TestAppContext) {
    let window = cx.add_empty_window();
    let (first, _) = measures(window, "tail");
    assert!(first > 0, "the first pass measures its texts");
    // Painting the second pass reads the lines the claimed leaves inherited
    // (a leaf without them panics: "measurement has not been performed").
    let (again, claimed) = measures(window, "tail");
    assert_eq!(
        again, 0,
        "unchanged texts at unchanged widths are not measured"
    );
    assert!(
        claimed >= 3,
        "both leaves and their parent are claimed, got {claimed}"
    );
    let (changed, _) = measures(window, "another tail");
    assert!(changed > 0, "a changed text is measured");
}
