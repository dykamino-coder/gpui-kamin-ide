//! Layout and routes for a fragment, including heap-backed visits to its decorations.

use super::copies::layout_frag;
use crate::layout::fragment::{replay::Routes, static_coordinates::Places, types::Frag};
use crate::layout::multicol::column_stack::ColumnStack;
use gpui::{Bounds, Pixels, Point, PrepaintContext, PrepaintStack, point, px};

pub(super) struct Prepared {
    pub(super) replay: Option<Routes>,
    pub(super) mapping: Option<(usize, Point<Pixels>, Places)>,
    pub(super) width: f32,
}

impl ColumnStack {
    #[inline(never)]
    pub(super) async fn prepare_prepaint_frag(
        &mut self,
        stack: &mut PrepaintStack,
        f: &Frag,
        plan: &[Frag],
        (bounds, col_w, step): (Bounds<Pixels>, f32, f32),
        context: PrepaintContext<'_>,
    ) -> Option<Box<Prepared>> {
        let (replay, clone, full_h, x, y) = context.with(|window, _| {
            let spill = Self::spill(bounds, window);
            // A recorded child lays out only the principal source copy.
            let replay = if self.replays(f.kid, plan) {
                self.replay_routes(
                    f.kid,
                    plan,
                    bounds,
                    (col_w, step, spill),
                    window.scale_factor(),
                )
            } else {
                None
            };
            // A clone is the fragment box itself, with its own height and decorations.
            // It must not be laid out at the complete source height and shifted.
            // The recorded root is continuous; decoration-only copies sit at each fragment.
            let clone = self.children[f.kid].clone_dec.is_some() && replay.is_none();
            let full_h = if clone { f.h } else { self.children[f.kid].h };
            // Column position is relative to its row.
            let (c, ry) = self.place(f.col);
            // Apply the fragment shift here (css-break-3 section 5.5);
            // layout_as_root does not read the root margins.
            let rel = self.children[f.kid].rel;
            let x = bounds.origin.x + px(c as f32 * step + rel.0);
            let x = x + px(self.children[f.kid].par.dx);
            let y = bounds.origin.y + px(ry + f.y + rel.1);
            (replay, clone, full_h, x, y)
        });
        let kid = &mut self.children[f.kid];
        // Repeated header and footer bands use separate complete table copies,
        // shifted to their fragment placement and admitted by the paint mask.
        if let Some(r) = kid.repeat.as_mut() {
            for (el, band) in r.placement_bands(f) {
                context.with(|window, cx| {
                    el.layout_as_root_at(
                        point(x, y + px(band)),
                        gpui::size(
                            gpui::AvailableSpace::Definite(px(col_w)),
                            gpui::AvailableSpace::Definite(px(full_h)),
                        ),
                        window,
                        cx,
                    )
                });
                let _offset = context.absolute_offset(point(px(0.), px(0.)));
                el.prepaint_async(stack, context.clone()).await;
            }
        }
        let decos = kid.clone_deco.as_mut().map(|d| &mut d.decos[..]);
        let deco = decos.and_then(|d| d.iter_mut().nth(f.copy));
        if let Some(deco) = deco.filter(|_| replay.is_some()) {
            let rtl = kid.par.rtl_root_in_ltr;
            context
                .with(|window, cx| layout_frag(deco, point(x, y), (col_w, f.h), rtl, window, cx));
            deco.prepaint_async(stack, context.clone()).await;
        }
        if replay.is_some() && f.copy != 0 {
            return None;
        }
        let el = crate::layout::fragment::types::frag_copy(&mut kid.el, &mut kid.frags, f.copy)?;
        // Lay out the complete copy and shift it to its slice. The paint mask
        // admits the fragment without compressing the complete box.
        let at = point(x, if clone { y } else { y - px(f.from) });
        let laid = context.with(|window, cx| {
            layout_frag(el, at, (col_w, full_h), kid.par.rtl_root_in_ltr, window, cx)
        });
        let mapping = self
            .static_places
            .as_ref()
            .filter(|_| !clone)
            .map(|places| (f.kid, point(x, y - px(f.from)), places.clone()));
        Some(Box::new(Prepared {
            replay,
            mapping,
            width: f32::from(laid.width),
        }))
    }
}
