//! Дорожки сетки: имена линий, размещение, repeat(auto-fill), разбор дорожек.

use crate::style::computed::*;
use crate::style::values::value::Len;

mod auto_fill;
mod line_names;
mod track_list;
pub(super) use auto_fill::{
    auto_fill_body, auto_fill_body_tracks, auto_fill_fit_px, auto_fill_intrinsic, auto_fill_max,
    auto_fill_min, auto_fill_pct, auto_fill_tracks, auto_repeat_needs_basis,
    auto_repeat_outside_intrinsic,
};
use line_names::line_name_tokens;
pub(super) use line_names::{parse_line_names, parse_named_placement, parse_placement};
use track_list::tokenize_tracks;
pub(super) use track_list::{count_tracks, parse_tracks};

/// Одна дорожка сетки в терминах CSS.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Track {
    Px(f32),
    Fr(f32),
    /// Доля ШИРИНЫ СЕТКИ (`25%`) — не путать с долей остатка (`fr`).
    Pct(f32),
    /// A length that waits for the font of the element or the viewport
    /// (`2em`, `10vw`), or a sum or a math function of a percentage
    /// (`calc(100% - 2em)`, `min(100%, 25ch)`), whose percentage is of the
    /// grid's size and resolved by layout (css-grid-2 section 7.2.1).
    Len(Len),
    Auto,
    MinContent,
    MaxContent,
    /// Предел `fit-content(N)` — только как ВЕРХНЯЯ грань `minmax(auto, …)`:
    /// дорожка по содержимому, зажатая N (css-grid-2 §7.2.4,
    /// `fit-content( <length-percentage> )`), а не фиксированный максимум.
    FitPx(f32),
    FitPct(f32),
    /// `fit-content()` of a length that waits, as in `Len`.
    Fit(Len),
}

impl Track {
    /// The length that waits for its base.
    fn deferred(&self) -> Option<Len> {
        match *self {
            Track::Len(l) | Track::Fit(l) => Some(l),
            _ => None,
        }
    }

    /// Gives the length that waits its value by `fold`. A fixed result past
    /// the `[0,∞]` range of a track breadth is clamped (css-values-4 section
    /// 10.12, css-grid-2 section 7.2.1).
    fn fold(&mut self, fold: impl Fn(Len) -> Len) {
        let Some(length) = self.deferred() else {
            return;
        };
        let cap = matches!(self, Track::Fit(_));
        *self = match (fold(length), cap) {
            (Len::Px(v), false) => Track::Px(v.max(0.0)),
            (Len::Px(v), true) => Track::FitPx(v.max(0.0)),
            (Len::Pct(p), false) => Track::Pct(p),
            (Len::Pct(p), true) => Track::FitPct(p),
            (other, false) => Track::Len(other),
            (other, true) => Track::Fit(other),
        };
    }
}

impl TrackSize {
    /// Every breadth of the entry, those of a repetition too.
    pub fn each(&mut self, f: &mut impl FnMut(&mut Track)) {
        match self {
            TrackSize::Single(t) => f(t),
            TrackSize::MinMax(a, b) => {
                f(a);
                f(b);
            }
            TrackSize::AutoRepeat { tracks, .. } => tracks.iter_mut().for_each(|t| t.each(f)),
        }
    }

    /// Whether a length that waits is one of `of`.
    pub fn waits(&self, of: &impl Fn(Len) -> bool) -> bool {
        let one = |t: &Track| t.deferred().is_some_and(of);
        match self {
            TrackSize::Single(t) => one(t),
            TrackSize::MinMax(a, b) => one(a) || one(b),
            TrackSize::AutoRepeat { tracks, .. } => tracks.iter().any(|t| t.waits(of)),
        }
    }

    /// Gives the lengths that wait their values.
    pub fn fold(&mut self, fold: impl Fn(Len) -> Len) {
        self.each(&mut |t| t.fold(&fold));
    }
}

impl ResetGrid {
    /// The sizes of every list of tracks, explicit and implicit.
    pub fn tracks(&self) -> impl Iterator<Item = &TrackSize> {
        let lists = [
            self.grid_tracks.as_deref(),
            self.grid_rows.as_deref(),
            self.auto_repeat_body_cols.as_deref(),
            self.auto_repeat_body_rows.as_deref(),
            Some(self.grid_auto_cols.as_slice()),
            Some(self.grid_auto_rows.as_slice()),
            Some(self.grid_auto_cols_list.as_slice()),
            Some(self.grid_auto_rows_list.as_slice()),
        ];
        lists.into_iter().flatten().flatten()
    }

    pub fn tracks_mut(&mut self) -> impl Iterator<Item = &mut TrackSize> {
        let lists = [
            self.grid_tracks.as_deref_mut(),
            self.grid_rows.as_deref_mut(),
            self.auto_repeat_body_cols.as_deref_mut(),
            self.auto_repeat_body_rows.as_deref_mut(),
            Some(self.grid_auto_cols.as_mut_slice()),
            Some(self.grid_auto_rows.as_mut_slice()),
            Some(self.grid_auto_cols_list.as_mut_slice()),
            Some(self.grid_auto_rows_list.as_mut_slice()),
        ];
        lists.into_iter().flatten().flatten()
    }
}

/// Дорожка целиком: одиночная либо пара граней `minmax(a, b)`.
///
/// Обе грани нужны по-настоящему: `minmax(120px, 1fr)` — это «не уже 120, а
/// дальше забирай остаток». Сведение к одной грани меняет ширину колонки.
#[derive(Clone, Debug, PartialEq)]
pub enum TrackSize {
    Single(Track),
    MinMax(Track, Track),
    /// `repeat(auto-fill | auto-fit, …)` — сколько дорожек влезет; при
    /// `fit` пустые схлопываются (css-grid-2 §auto-repeat). Считает это
    /// раскладка: на разборе ширины контейнера ещё нет.
    AutoRepeat {
        fit: bool,
        tracks: Vec<TrackSize>,
    },
}

/// Разбор списка дорожек. `repeat(n, X)` разворачивается в n одинаковых;
/// `minmax()` сводится к своей верхней грани — нижняя у нас всегда
/// `min-content`, чего достаточно для разметки документов.
/// Повтор «сколько влезет»: `repeat(auto-fill | auto-fit, <дорожка>)`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct AutoRepeat {
    /// `auto-fit` — пустые дорожки схлопываются, остаток делят непустые.
    pub fit: bool,
    /// Размер дорожки в точках; `None` — дорожка по содержимому (`auto`).
    pub track: Option<f32>,
    /// Доля контейнера, если дорожка задана процентом: `repeat(auto-fill,
    /// 25%)` — четыре дорожки в трёхстах точках. В точки её переводит
    /// раскладка: на разборе ширины контейнера ещё нет
    /// (`column-auto-repeat-002`).
    pub track_pct: Option<f32>,
    /// Дорожка ПО СОДЕРЖИМОМУ (`max-content`/`min-content`/`fit-content`):
    /// число повторов задают сами элементы — по дорожке на каждого
    /// (row-auto-repeat-max-content-001).
    pub intrinsic: bool,
    /// Дорожка названа `min-content`: меряется САМЫМ УЗКИМ местом
    /// содержимого, а не самым широким.
    pub intrinsic_min: bool,
    /// Потолок `fit-content(N)`: дорожка по содержимому, но не шире N.
    pub fit_px: Option<f32>,
    /// Максимум `minmax(N, auto)`: дорожка растягивается остатком
    /// (css-grid-2 §12.8 «Stretch auto Tracks»); прежде терялся, и живые
    /// дорожки `auto-fit` оставались минимумом
    /// (`grid-content-distribution-with-collapsed-tracks-004`).
    pub max_auto: bool,
    /// Максимум `minmax(N, k fr)`: доля остатка.
    pub max_fr: Option<f32>,
    /// Сколько дорожек в ТЕЛЕ повтора: `repeat(auto-fill, fit-content(100px)
    /// fit-content(100px))` — две. Число повторов делит место на ВСЁ тело
    /// (css-grid-2 §7.2.3.2; Blink `CalculateAutomaticRepetitions`,
    /// `repeater_size`), а скалярная ветка раскладки видела одну дорожку.
    pub body: usize,
}

#[cfg(test)]
mod tests;
