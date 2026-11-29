//! Масштаб `zoom`: абсолютные длины внутри составных вычисленных значений —
//! эллиптические радиусы, ширина и вынос `border-image`, радиус размытия
//! фильтра, дорожки сетки (`minmax`, авто-повтор, списки `grid-auto-*`);
//! доли и `fr` остаются как есть.

use crate::style::computed::{BorderImageWidth, Computed, Track, TrackSize};
use crate::style::values::value::Len;

fn track(t: &mut Track, k: f32) {
    match t {
        Track::Px(v) | Track::FitPx(v) => *v *= k,
        _ => {}
    }
}

fn tracks(t: &mut TrackSize, k: f32) {
    match t {
        TrackSize::Single(t) => track(t, k),
        TrackSize::MinMax(a, b) => {
            track(a, k);
            track(b, k);
        }
        TrackSize::AutoRepeat { tracks: ts, .. } => {
            for t in ts {
                gpui::descend(|| tracks(t, k));
            }
        }
    }
}

pub(super) fn scale(c: &mut Computed, k: f32) {
    if let Some(corners) = &mut c.reset_border.radius_ell {
        for (x, y) in corners.iter_mut().flatten() {
            for len in [x, y] {
                match len {
                    Len::Px(v) | Len::EmPx(_, v) | Len::LhPx(_, v) => *v *= k,
                    _ => {}
                }
            }
        }
    }
    if let Some(image) = &mut c.reset_border.border_image {
        for width in image.width.iter_mut().chain(image.outset.iter_mut()) {
            if let BorderImageWidth::Px(v) = width {
                *v *= k;
            }
        }
    }
    if let Some(filter) = &mut c.reset_effects.filter {
        filter.blur *= k;
    }
    for list in {
        let group_0 = &mut *c.reset_grid;
        [
            &mut group_0.grid_tracks,
            &mut group_0.grid_rows,
            &mut group_0.auto_repeat_body_cols,
            &mut group_0.auto_repeat_body_rows,
        ]
    }
    .into_iter()
    .flatten()
    {
        for t in list {
            tracks(t, k);
        }
    }
    for t in {
        let group_0 = &mut *c.reset_grid;
        [&mut group_0.grid_auto_cols, &mut group_0.grid_auto_rows]
    }
    .into_iter()
    .flatten()
    {
        tracks(t, k);
    }
    let grid = &mut *c.reset_grid;
    for t in grid
        .grid_auto_cols_list
        .iter_mut()
        .chain(grid.grid_auto_rows_list.iter_mut())
    {
        tracks(t, k);
    }
    for value in {
        let group_0 = &mut *c.reset_grid;
        [
            &mut group_0.grid_auto_fill_min,
            &mut group_0.grid_auto_fill_row,
        ]
    }
    .into_iter()
    .flatten()
    {
        *value *= k;
    }
    for value in &mut c.reset_grid.grid_auto_fill_tracks {
        *value *= k;
    }
    for repeat in {
        let group_0 = &mut *c.reset_grid;
        [&mut group_0.auto_repeat_cols, &mut group_0.auto_repeat_rows]
    }
    .into_iter()
    .flatten()
    {
        repeat.track = repeat.track.map(|v| v * k);
        repeat.fit_px = repeat.fit_px.map(|v| v * k);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_keeps_fractions_and_scales_nested_absolute_lengths() {
        let doc = crate::values::DocumentValues::detached(crate::style::css::Media::default());
        let vcx = doc.values();
        let mut c = Computed::default();
        c.apply_one("grid-template-columns", "minmax(10px, 1fr) 25%", vcx);
        c.apply_one("border-image-width", "2 10px 20% auto", vcx);
        scale(&mut c, 2.0);
        assert_eq!(
            c.reset_grid.grid_tracks,
            Some(vec![
                TrackSize::MinMax(Track::Px(20.0), Track::Fr(1.0)),
                TrackSize::Single(Track::Pct(0.25)),
            ])
        );
        assert_eq!(
            c.reset_border.border_image.clone().unwrap().width,
            [
                BorderImageWidth::Times(2.0),
                BorderImageWidth::Px(20.0),
                BorderImageWidth::Pct(0.2),
                BorderImageWidth::Auto,
            ]
        );
    }
}
