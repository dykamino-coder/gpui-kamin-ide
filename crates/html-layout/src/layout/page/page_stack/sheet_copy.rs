//! How a copy is painted on its sheet, for a box of it that the root stacking
//! context paints before the flow of every sheet (CSS 2.1 Appendix E step 3;
//! `coordinator::below::copy`).

use super::PageStack;
use super::native::Records;
use super::replay::present;
use crate::layout::fragment::replay::{self, LATE, Routes};
use crate::layout::fragment::types::Frag;
use crate::paint::coordinator::below::copy::{Content, InCopy};
use gpui::{
    App, Bounds, ContentMask, PaintSegmentId, Pixels, Point, TransformationMatrix, Window, point,
    px, size,
};
use std::cell::RefCell;
use std::rc::Rc;

struct SheetCopy {
    records: Rc<RefCell<Records>>,
    /// The sheet whose records the slots of the copy replay.
    sheet: Option<usize>,
    matrix: TransformationMatrix,
    /// A turned sheet maps the masks of its content with its matrix.
    turned: bool,
    /// Under that matrix for a turned sheet, else in the window.
    mask: Bounds<Pixels>,
    origin: Point<Pixels>,
    scale: f32,
}

impl SheetCopy {
    fn paint(&self, content: Content<'_>, window: &mut Window, cx: &mut App) {
        let records = self.records.borrow().bare();
        let content = |window: &mut Window| match self.sheet {
            Some(sheet) => {
                let segment = PaintSegmentId(sheet as u64);
                crate::hooks::with_copy_segment(segment, records.as_ref(), window, |window| {
                    content(window, cx)
                })
            }
            None => content(window, cx),
        };
        let k = window.scale_factor();
        let matrix = TransformationMatrix {
            rotation_scale: self.matrix.rotation_scale,
            translation: self.matrix.translation.map(|v| v * k),
        };
        let mask = Some(ContentMask { bounds: self.mask });
        if self.turned {
            window.with_transformation_masked(matrix, |window| {
                window.with_content_mask(mask, content)
            });
            return;
        }
        window.with_transformation(matrix, |window| {
            window.with_content_mask(mask, |window| {
                window.with_mask_scale(self.origin, self.scale, content)
            })
        });
    }
}

impl PageStack {
    /// Content of sheet `i` under the mask `turned` or `mask`.
    fn on_sheet(
        &self,
        bounds: Bounds<Pixels>,
        i: usize,
        sheet: Option<usize>,
        (turned, mask): (Bounds<Pixels>, Bounds<Pixels>),
    ) -> InCopy {
        let turn = self.geom(i).turn % 2 == 1;
        let copy = SheetCopy {
            records: self.oof.records.clone(),
            sheet,
            matrix: if turn {
                self.sheet_matrix(bounds, i)
            } else {
                self.stack_matrix(bounds)
            },
            turned: turn,
            mask: if turn { turned } else { mask },
            origin: bounds.origin,
            scale: self.grid.get().1,
        };
        Rc::new(move |content, window, cx| copy.paint(content, window, cx))
    }

    /// The strip of the page area of `f`'s sheet from `top` of the piece.
    fn strip(&self, bounds: Bounds<Pixels>, f: &Frag, top: f32, h: f32) -> Bounds<Pixels> {
        let area = self.page_area(bounds, f.col);
        Bounds {
            origin: point(area.origin.x, area.origin.y + px(f.y + top)),
            size: size(area.size.width, px(h)),
        }
        .intersect(&area)
    }

    /// The copy of the piece `f`.
    pub(super) fn piece_in_copy(&self, bounds: Bounds<Pixels>, f: &Frag, scale: f32) -> InCopy {
        let page = self.area_mask(bounds, f.col);
        let mask = self.piece_mask(bounds, f, page, scale).bounds;
        let masks = (self.strip(bounds, f, 0., f.h), mask);
        self.on_sheet(bounds, f.col, Some(f.col), masks)
    }

    /// The copy of a repeated table section `h` high at `top` of the piece `f`.
    pub(super) fn band_in_copy(
        &self,
        bounds: Bounds<Pixels>,
        f: &Frag,
        (top, h): (f32, f32),
    ) -> InCopy {
        let band = self.strip(bounds, f, top, h);
        let masks = (band, present(bounds, self.grid.get().1, band));
        self.on_sheet(bounds, f.col, None, masks)
    }

    /// A layer of the initial containing block or of fixed boxes on sheet `i`.
    pub(super) fn layer_in_copy(&self, bounds: Bounds<Pixels>, i: usize) -> InCopy {
        let masks = (self.page_area(bounds, i), self.area_mask(bounds, i).bounds);
        self.on_sheet(bounds, i, Some(i), masks)
    }

    /// The recorded main copy of `kid`, played on the sheets of its pieces.
    pub(super) fn record_in_copy(
        &self,
        bounds: Bounds<Pixels>,
        plan: &[Frag],
        kid: usize,
        routes: Rc<Routes>,
        scale: f32,
    ) -> InCopy {
        let pieces: Vec<_> = plan
            .iter()
            .filter(|f| f.kid == kid)
            .map(|f| {
                let page = self.area_mask(bounds, f.col);
                let mask = self.piece_mask(bounds, f, page, scale).bounds;
                (f.copy, self.sheet_matrix(bounds, f.col), mask)
            })
            .collect();
        let own = self.oof.records.clone();
        let s = self.grid.get().1;
        Rc::new(move |content, window, cx| {
            let records = own.borrow().bare();
            let content = (content, None, records);
            routes.paint_placed(
                content,
                window,
                cx,
                |(records, _), segment, mask, window| {
                    let copy = segment & !(LATE as usize);
                    let Some((_, matrix, piece)) = pieces.iter().find(|p| p.0 == copy) else {
                        return;
                    };
                    let bounds = match mask {
                        Some(mask) if copy == segment => present(bounds, s, mask),
                        Some(mask) => present(bounds, s, mask).intersect(piece),
                        None => *piece,
                    };
                    window.with_content_mask(Some(ContentMask { bounds }), |window| {
                        let _ = window.with_paint_presentation(*matrix, |window| {
                            replay::paint_segment(records, segment, window)
                        });
                    });
                },
            );
        })
    }
}
