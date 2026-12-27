//! Предраскладка фрагментов по листам и слоёв ICB/fixed.

use super::{PageGeom, PageStack};
use crate::layout::fragment::types::{Frag, Kid};
use crate::paint::coordinator::below::copy as below;
use gpui::{App, Bounds, Pixels, Window, point, px, size};
use std::rc::Rc;

impl PageStack {
    #[allow(clippy::too_many_arguments)]
    // Page indices address both the plan and parallel per-page layout state.
    pub(super) fn prepaint_pages(
        &mut self,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut App,
        g: PageGeom,
        aw: f32,
        ah: f32,
        kids: Vec<Kid>,
        geoms: &[PageGeom],
        plan: &Vec<Frag>,
        pages: usize,
    ) {
        // ICB and `fixed` layers are laid out BEFORE the kid copies prepaint:
        // an abspos split by `source_paint::split` keeps its layout half in a
        // layer and prepaints from its source-order half inside the kid
        // (CSS 2.1 Appendix E), so the layer's layout must exist by then
        // (`transform-023-print` aborted with "must call request_layout
        // before prepaint"). Every copy is laid out: copy `c` of a kid pairs
        // with layer copy `c`, wherever the kid lands.
        let space = size(
            gpui::AvailableSpace::Definite(px(aw)),
            gpui::AvailableSpace::Definite(px(ah)),
        );
        for el in self.icb.iter_mut().chain(self.fixed.iter_mut()).flatten() {
            el.layout_as_root(space, window, cx);
        }
        for f in plan {
            let (sx, sy) = self.sheet_origin(f.col);
            let pg = geoms.get(f.col).copied().unwrap_or(g);
            let (ax, ay) = pg.area_origin();
            let aw = pg.area.0.max(1.0);
            let leaf = self.kids[f.kid].leaf.as_ref().map(|l| {
                (l.geometry)(crate::layout::fragment::token::Space {
                    inline_size: Some(pg.area.0.max(1.0)),
                    block_size: Some(pg.area.1.max(1.0)),
                    ..crate::layout::fragment::token::Space::pages()
                })
            });
            let clone_leaf = leaf.is_some_and(|l| l.edges.clone);
            let full_h = if clone_leaf {
                f.h
            } else if let Some(leaf) = leaf {
                leaf.content_block + leaf.edges.sum()
            } else {
                self.measured
                    .get(&(f.kid, f.copy))
                    .map_or(kids[f.kid].h, |m| m.kid.h)
            };
            let inner_top = self.kids[f.kid].inner_top;
            // The copy is laid out WHOLE and shifted onto its slice; physical
            // box by the root's block axis (`page_stack/axis.rs`).
            let (x, y, w, h) = if self.axis.is_vertical() {
                // CSS Writing Modes §6.2: вынесенное в Kid поле надо снять
                // и по вертикальной блочной оси. Обёртке остаётся полный
                // margin box, иначе flex-ряд сожмёт заданную ширину ребёнка.
                self.area_slice(
                    &pg,
                    f.y - f.from - inner_top,
                    full_h + inner_top + self.kids[f.kid].mb,
                )
            } else {
                (
                    ax,
                    ay + f.y - if clone_leaf { 0.0 } else { f.from } - inner_top,
                    aw,
                    full_h,
                )
            };
            // The copy is hit through its sheet's matrix; its slots report it.
            let sheet = self.sheet_matrix(bounds, f.col);
            let segment = gpui::PaintSegmentId(f.col as u64);
            let scopes = self.oof.slot_scopes.clone();
            // A child replayed from its main copy lays out and prepaints only that copy.
            let replay = self.page_routes(f.kid, plan, bounds, window).map(Rc::new);
            if let Some(mut r) = self.kids[f.kid].repeat.take() {
                r.place_bands(f, |el, at, band| {
                    el.layout_as_root(
                        size(
                            gpui::AvailableSpace::Definite(px(w)),
                            gpui::AvailableSpace::Definite(px(h)),
                        ),
                        window,
                        cx,
                    );
                    let copy = below::enter(window, || self.band_in_copy(bounds, f, band));
                    below::begin(copy.as_ref(), window);
                    el.prepaint_at(
                        point(
                            bounds.origin.x + px(sx + ax),
                            bounds.origin.y + px(sy + ay + f.y + at - inner_top),
                        ),
                        window,
                        cx,
                    );
                    below::leave(copy, window);
                });
                self.kids[f.kid].repeat = Some(r);
            }
            if replay.is_some() && f.copy != 0 {
                continue;
            }
            let scale = window.scale_factor();
            let copy = below::enter(window, || match &replay {
                Some(routes) => self.record_in_copy(bounds, plan, f.kid, routes.clone(), scale),
                None => self.piece_in_copy(bounds, f, scale),
            });
            let kid = &mut self.kids[f.kid];
            let Some(el) =
                crate::layout::fragment::types::frag_copy(&mut kid.el, &mut kid.frags, f.copy)
            else {
                below::leave(copy, window);
                continue;
            };
            el.layout_as_root(
                size(
                    gpui::AvailableSpace::Definite(px(w)),
                    gpui::AvailableSpace::Definite(px(h)),
                ),
                window,
                cx,
            );
            window.with_hitbox_transform(sheet, |window| {
                crate::hooks::with_copy_hits(segment, &scopes, window, |window| {
                    let at = point(bounds.origin.x + px(sx + x), bounds.origin.y + px(sy + y));
                    match &replay {
                        Some(routes) => {
                            let _ = routes.prepaint(window, cx, |window, cx| {
                                below::begin(copy.as_ref(), window);
                                el.prepaint_at(at, window, cx);
                            });
                        }
                        None => {
                            below::begin(copy.as_ref(), window);
                            el.prepaint_at(at, window, cx);
                        }
                    }
                })
            });
            below::leave(copy, window);
        }
        // Слой ICB поднят на сумму предшествующих area: непрерывный поток
        // абсолютов разрезается страницами с их действительными размерами.
        let mut lift = 0.0;
        for p in 0..pages.min(self.icb.len()) {
            let (sx, sy) = self.sheet_origin(p);
            let (ax, ay) = geoms[p].area_origin();
            let sheet = self.sheet_matrix(bounds, p);
            let scopes = self.oof.slot_scopes.clone();
            let copy = below::enter(window, || self.layer_in_copy(bounds, p));
            below::begin(copy.as_ref(), window);
            for el in &mut self.icb[p] {
                window.with_hitbox_transform(sheet, |window| {
                    let segment = gpui::PaintSegmentId(p as u64);
                    crate::hooks::with_copy_hits(segment, &scopes, window, |window| {
                        el.prepaint_at(
                            point(
                                bounds.origin.x + px(sx + ax),
                                bounds.origin.y + px(sy + ay - lift),
                            ),
                            window,
                            cx,
                        )
                    })
                });
            }
            below::leave(copy, window);
            lift += self.area_logical(&geoms[p]).1;
        }
        // Слой `fixed` — копия `p` на листе `p` без сдвига: page area каждого
        // листа — его содержащий блок.
        for p in 0..pages.min(self.fixed.len()) {
            let (sx, sy) = self.sheet_origin(p);
            // Размер содержащего блока — page area ПЕРВОГО листа: Blink
            // раскладывает `fixed` один раз от начального содержащего блока и
            // повторяет на каждом листе (`fixedpos-010-print`: `right: -100px`
            // при листе 400 — за краем, на листах 500 — в правом нижнем углу).
            let (ax, ay) = geoms[p].area_origin();
            let sheet = self.sheet_matrix(bounds, p);
            let scopes = self.oof.slot_scopes.clone();
            let copy = below::enter(window, || self.layer_in_copy(bounds, p));
            below::begin(copy.as_ref(), window);
            for el in &mut self.fixed[p] {
                window.with_hitbox_transform(sheet, |window| {
                    let segment = gpui::PaintSegmentId(p as u64);
                    crate::hooks::with_copy_hits(segment, &scopes, window, |window| {
                        el.prepaint_at(
                            point(bounds.origin.x + px(sx + ax), bounds.origin.y + px(sy + ay)),
                            window,
                            cx,
                        )
                    })
                });
            }
            below::leave(copy, window);
        }
    }
}
