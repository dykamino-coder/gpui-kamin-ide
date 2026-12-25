//! The BandFlow frame built from its measured plan.
use super::element::BandFlow;
use super::{Probe, plan};
use gpui::{
    App, AvailableSpace, Bounds, IntoElement, LayoutId, Pixels, Window, div, point, prelude::*, px,
    size,
};
impl BandFlow {
    pub(super) fn prepaint_plan(
        &mut self,
        bounds: Bounds<Pixels>,
        state: &mut LayoutId,
        window: &mut Window,
        cx: &mut App,
    ) {
        let _ = bounds;
        // One tree preserves the host's exact origin: boxes and text snap
        // from the same absolute place without moving its fractional part.
        let (vert, contain_floats) = (self.vert, self.contain_floats);
        let unr = window.layout_size_unrounded(*state);
        let cb = f32::from(if vert.is_some() {
            unr.height
        } else {
            unr.width
        });
        let origin = window.layout_origin_unrounded(*state);
        let cached = self.plan.get(cb);
        let p = match cached {
            Some(p) => p,
            None => {
                let kids = self.kids.clone();
                let begun = self.plan.begin();
                let mut engine = gpui::RetainedLayout::default();
                let retained = engine.clone();
                let plan = window.with_retained_layout(&mut engine, |window| {
                    let mut p = Probe::new(
                        window,
                        cx,
                        vert.is_some(),
                        self.fragment.as_ref(),
                        self.paint.clone(),
                        self.probe_scopes(),
                        self.build,
                    );
                    p.keep_prepared(retained);
                    plan(&kids, cb, contain_floats, &mut p)
                });
                self.plan.insert_made(plan, begun)
            }
        };
        self.built.clear();
        // One root snaps absolute edges (`taffy.rs` `layout_bounds`), so
        // adjacent floats meet. Separate roots would snap size apart from
        // position (`units-005`: a hundred 0.87em floats with red seams).
        // The host's physical size follows its inline and block axes.
        let (pw, ph) = if vert.is_some() {
            (p.height, cb)
        } else {
            (cb, p.height)
        };
        // CSS 2.1 Appendix E: block backgrounds (step 4) precede floats
        // (step 5, `clear-004`); inline runs (step 7) cover floats
        // (`shape-outside-content-box-001`: atoms wider than the exclusion).
        // Kids far from the mask are skipped (`cull`): the plan holds every
        // kid for its size, this frame builds only the near ones.
        let work = self.plan.keeper().map(|k| k.work());
        let cull = super::cull::Cull::new(origin, window, work)
            .filter(|_| self.fragment.is_none() && self.clamp.is_none());
        let at = super::holders::Placing {
            paint: &self.paint,
            build: &self.build,
            cb,
            height: p.height,
            vert,
            inline_up: self.inline_up,
            cull: cull.as_ref(),
        };
        let host = div()
            .relative()
            .w(px(pw))
            .h(px(ph))
            .children(super::holders::holders(
                &self.kids,
                &p.slots,
                &at,
                (0.0, 0.0),
            ));
        let mut el = host.into_any_element();
        el.layout_as_root_at(
            origin,
            size(
                AvailableSpace::Definite(px(pw)),
                AvailableSpace::Definite(px(ph)),
            ),
            window,
            cx,
        );
        el.prepaint_at(point(px(0.0), px(0.0)), window, cx);
        self.built.push(el);
        self.culled = cull;
    }
}
