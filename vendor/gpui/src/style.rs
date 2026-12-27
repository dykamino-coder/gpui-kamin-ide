pub(crate) mod border_snap;
mod sizing_keyword;
pub use sizing_keyword::CssSizingKeyword;

use std::{
    hash::{Hash, Hasher},
    iter, mem,
    ops::Range,
};

use crate::{
    AbsoluteLength, App, Background, BackgroundTag, BorderStyle, Bounds, ContentMask, Corners,
    CornersRefinement, CursorStyle, DefiniteLength, DevicePixels, Edges, EdgesRefinement, Font,
    FontFallbacks, FontFeatures, FontStyle, FontWeight, GridAutoFlow, GridLocation, GridTrack,
    Hsla, Length,
    Pixels, Point,
    PointRefinement, Rgba, SharedString, Size, SizeRefinement, Styled, TextRun, Window, black, phi,
    point, px, quad, rems, size,
};
use collections::HashSet;
use refineable::Refineable;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Use this struct for interfacing with the 'debug_below' styling from your own elements.
/// If a parent element has this style set on it, then this struct will be set as a global in
/// GPUI.
#[cfg(debug_assertions)]
pub struct DebugBelow;

#[cfg(debug_assertions)]
impl crate::Global for DebugBelow {}

/// How to fit the image into the bounds of the element.
pub enum ObjectFit {
    /// The image will be stretched to fill the bounds of the element.
    Fill,
    /// The image will be scaled to fit within the bounds of the element.
    Contain,
    /// The image will be scaled to cover the bounds of the element.
    Cover,
    /// The image will be scaled down to fit within the bounds of the element.
    ScaleDown,
    /// The image will maintain its original size.
    None,
}

impl ObjectFit {
    /// Get the bounds of the image within the given bounds.
    pub fn get_bounds(
        &self,
        bounds: Bounds<Pixels>,
        image_size: Size<DevicePixels>,
    ) -> Bounds<Pixels> {
        let image_size = image_size.map(|dimension| Pixels::from(u32::from(dimension)));
        let image_ratio = image_size.width / image_size.height;
        let bounds_ratio = bounds.size.width / bounds.size.height;

        match self {
            ObjectFit::Fill => bounds,
            ObjectFit::Contain => {
                let new_size = if bounds_ratio > image_ratio {
                    size(
                        image_size.width * (bounds.size.height / image_size.height),
                        bounds.size.height,
                    )
                } else {
                    size(
                        bounds.size.width,
                        image_size.height * (bounds.size.width / image_size.width),
                    )
                };

                Bounds {
                    origin: point(
                        bounds.origin.x + (bounds.size.width - new_size.width) / 2.0,
                        bounds.origin.y + (bounds.size.height - new_size.height) / 2.0,
                    ),
                    size: new_size,
                }
            }
            ObjectFit::ScaleDown => {
                // Check if the image is larger than the bounds in either dimension.
                if image_size.width > bounds.size.width || image_size.height > bounds.size.height {
                    // If the image is larger, use the same logic as Contain to scale it down.
                    let new_size = if bounds_ratio > image_ratio {
                        size(
                            image_size.width * (bounds.size.height / image_size.height),
                            bounds.size.height,
                        )
                    } else {
                        size(
                            bounds.size.width,
                            image_size.height * (bounds.size.width / image_size.width),
                        )
                    };

                    Bounds {
                        origin: point(
                            bounds.origin.x + (bounds.size.width - new_size.width) / 2.0,
                            bounds.origin.y + (bounds.size.height - new_size.height) / 2.0,
                        ),
                        size: new_size,
                    }
                } else {
                    // If the image is smaller than or equal to the container, display it at its original size,
                    // centered within the container.
                    let original_size = size(image_size.width, image_size.height);
                    Bounds {
                        origin: point(
                            bounds.origin.x + (bounds.size.width - original_size.width) / 2.0,
                            bounds.origin.y + (bounds.size.height - original_size.height) / 2.0,
                        ),
                        size: original_size,
                    }
                }
            }
            ObjectFit::Cover => {
                let new_size = if bounds_ratio > image_ratio {
                    size(
                        bounds.size.width,
                        image_size.height * (bounds.size.width / image_size.width),
                    )
                } else {
                    size(
                        image_size.width * (bounds.size.height / image_size.height),
                        bounds.size.height,
                    )
                };

                Bounds {
                    origin: point(
                        bounds.origin.x + (bounds.size.width - new_size.width) / 2.0,
                        bounds.origin.y + (bounds.size.height - new_size.height) / 2.0,
                    ),
                    size: new_size,
                }
            }
            ObjectFit::None => Bounds {
                // KaminIDE patch: CSS `object-fit: none` кладёт рисунок по
                // `object-position`, чей дефолт 50% 50% — ЦЕНТР коробки, а не
                // левый верх (object-fit-none-png-*).
                origin: point(
                    bounds.origin.x + (bounds.size.width - image_size.width) / 2.0,
                    bounds.origin.y + (bounds.size.height - image_size.height) / 2.0,
                ),
                size: image_size,
            },
        }
    }
}

/// The minimum size of a column or row in a grid layout
#[derive(
    Copy, Clone, PartialEq, Eq, PartialOrd, Ord, Debug, Default, JsonSchema, Serialize, Deserialize,
)]
pub enum GridTemplateMinSize {
    /// The column or row size may be 0
    #[default]
    Zero,
    /// The column or row size can be determined by the min content
    MinContent,
    /// The column or row size can be determined by the max content
    MaxContent,
}

/// A simplified representation of the grid-template-* value
#[derive(
    Copy,
    Clone,
    Refineable,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Debug,
    Default,
    JsonSchema,
    Serialize,
    Deserialize,
)]
pub struct GridTemplate {
    /// How this template directive should be repeated
    pub repeat: u16,
    /// The minimum size in the repeat(<>, minmax(_, 1fr)) equation
    pub min_size: GridTemplateMinSize,
}

/// KaminIDE patch: the classic scrollbars layout decides (`taffy::style::ScrollbarLayout`).
/// `overflow` of an `auto` axis is the bar layout starts with (`Scroll` or `Hidden`), and
/// `overflow_clip_offset` holds its gutter; after layout the box takes the bars layout
/// decided (`Div::prepaint`).
#[derive(Copy, Clone, PartialEq, Debug, Default, JsonSchema, Serialize, Deserialize)]
pub struct KaminScrollbars {
    /// Axes of `overflow` whose bar layout decides from the content.
    pub auto: [bool; 2],
    /// The box is the viewport, whose gutter `root_gutter` boxes follow.
    pub viewport: bool,
    /// The box sizes its parent's scroll range from a range measured before.
    pub proxy: bool,
    /// An out-of-flow box built for this root gutter (left, top, right, bottom).
    pub root_gutter: Option<[f32; 4]>,
    /// The `root_gutter` box covers the gutter instead of stopping at it.
    pub root_gutter_grow: bool,
    /// The vertical bar's gutter is on the left (`overflow_clip_offset`).
    pub bar_left: bool,
}
/// The CSS styling that can be applied to an element via the `Styled` trait
#[derive(Clone, Refineable, Debug)]
#[refineable(Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Style {
    /// What layout strategy should be used?
    pub display: Display,

    /// Should the element be painted on screen?
    pub visibility: Visibility,

    // Overflow properties
    /// How children overflowing their container should affect layout
    #[refineable]
    pub overflow: Point<Overflow>,
    /// KaminIDE patch: сдвиг края обрезки от padding-box наружу по сторонам
    /// (`overflow-clip-margin`, css-overflow-3 §5): верх/право/низ/лево в
    /// логических точках. Отрицательный — внутрь (отсчёт от content-box).
    pub overflow_clip_offset: Option<[f32; 4]>,
    /// How much space (in points) should be reserved for the scrollbars of `Overflow::Scroll` and `Overflow::Auto` nodes.
    pub scrollbar_width: AbsoluteLength,
    /// Whether both x and y axis should be scrollable at the same time.
    pub allow_concurrent_scroll: bool,
    /// Whether scrolling should be restricted to the input gesture's axis.
    ///
    /// Pixel-based scroll gestures are locked to their initially dominant axis. The lock may be
    /// released when the gesture changes direction strongly. Touch phases delimit gestures when
    /// available, with a timeout fallback for platforms that only emit moved events.
    ///
    /// This also prevents input from being remapped to another axis. For example, horizontal input
    /// will not scroll a container that only has vertical overflow enabled. Mouse wheel platforms
    /// typically report ordinary wheel input on the Y axis and Shift-modified input on the X axis.
    ///
    /// ## Motivation
    ///
    /// On the web when scrolling with the mouse wheel, scrolling up and down will always scroll the Y axis, even when
    /// the mouse is over a horizontally-scrollable element.
    ///
    /// The only way to scroll horizontally is to hold down `Shift` while scrolling, which then changes the scroll axis
    /// to the X axis.
    ///
    /// Currently, GPUI operates differently from the web in that it will scroll an element in either the X or Y axis
    /// when scrolling with just the mouse wheel. This causes problems when scrolling in a vertical list that contains
    /// horizontally-scrollable elements, as when you get to the horizontally-scrollable elements the scroll will be
    /// hijacked.
    ///
    /// Ideally we would match the web's behavior and not have a need for this, but right now we're adding this opt-in
    /// style property to limit the potential blast radius.
    pub restrict_scroll_to_axis: bool,

    /// KaminIDE patch: the classic bars layout decides from the content (`overflow: auto`)
    /// and the boxes that follow the viewport's bars (`taffy::style::ScrollbarLayout`).
    pub kamin_scrollbars: KaminScrollbars,

    // Position properties
    /// What should the `position` value of this struct use as a base offset?
    pub position: Position,
    /// How should the position of this element be tweaked relative to the layout defined?
    #[refineable]
    pub inset: Edges<Length>,

    // Size properties
    /// Sets the initial size of the item
    #[refineable]
    pub size: Size<Length>,
    /// Controls the minimum size of the item
    #[refineable]
    pub min_size: Size<Length>,
    /// Controls the maximum size of the item
    #[refineable]
    pub max_size: Size<Length>,
    /// Sets the preferred aspect ratio for the item. The ratio is calculated as width divided by height.
    pub aspect_ratio: Option<f32>,
    /// Preferred border-box size transferred through an authored aspect ratio.
    pub aspect_ratio_preferred_size: [Option<f32>; 2],
    /// Intrinsic width and height passed directly to the native layout.
    pub sizing_keywords: [Option<CssSizingKeyword>; 2],
    /// KaminIDE patch: intrinsic `max-width`/`max-height` keywords (`min-content`,
    /// `max-content`) passed to the native layout; `None` keeps `max_size`.
    pub max_sizing_keywords: [Option<CssSizingKeyword>; 2],
    /// Authored intrinsic minimum dimensions, resolved by native flex layout.
    pub min_sizing_keywords: [Option<CssSizingKeyword>; 2],
    /// Content-box intrinsic sizes for contained physical axes, in logical pixels.
    pub contained_intrinsic_size: [Option<f32>; 2],

    // Spacing Properties
    /// How large should the margin be on each side?
    #[refineable]
    pub margin: Edges<Length>,
    /// How large should the padding be on each side?
    #[refineable]
    pub padding: Edges<DefiniteLength>,
    /// How large should the border be on each side?
    #[refineable]
    pub border_widths: Edges<AbsoluteLength>,

    // Alignment properties
    /// How this node's children aligned in the cross/block axis?
    pub align_items: Option<AlignItems>,
    /// How this node should be aligned in the cross/block axis. Falls back to the parents [`AlignItems`] if not set
    pub align_self: Option<AlignSelf>,
    /// How should content contained within this item be aligned in the cross/block axis
    pub align_content: Option<AlignContent>,
    /// How should contained within this item be aligned in the main/inline axis
    pub justify_content: Option<JustifyContent>,
    /// KaminIDE patch: приставка `safe` у выравнивания (css-align-3 §4.4) —
    /// `align_items`, `align_self`, `align_content`, `justify_content`.
    pub safe_alignment: (bool, bool, bool, bool),
    /// Safety of inline-axis item/self alignment, projected with grid axes.
    pub safe_justify_alignment: (bool, bool),
    /// How large should the gaps between items in a flex container be?
    #[refineable]
    pub gap: Size<DefiniteLength>,

    // Flexbox properties
    /// Which direction does the main axis flow in?
    pub flex_direction: FlexDirection,
    /// Should elements wrap, or stay in a single line?
    pub flex_wrap: FlexWrap,
    /// KaminIDE patch: `flex-wrap: balance` — 0 = обычный перенос; N ≥ 1 =
    /// балансировка строк с минимумом N строк (`flex-line-count`).
    pub flex_balance_lines: u16,
    /// KaminIDE patch: поперечная ось ОДНОСТРОЧНОГО контейнера идёт
    /// от физического конца (cross-start справа): гибкая колонка при
    /// `direction: rtl` (css-flexbox-1 §2 «cross-start … inline-start»).
    /// Выравнивание читает это как `wrap-reverse`, перенос строк — нет.
    pub flex_cross_reverse: bool,
    /// KaminIDE patch: a flex column emulating a block container takes its baselines from
    /// the first/last child that has one (taffy `Style::block_baselines`).
    pub block_baselines: bool,
    /// KaminIDE patch: the box is a block container (taffy `Style::block_container`).
    pub block_container: bool,
    /// KaminIDE patch: размеры — `content-box` (CSS `box-sizing`). Обычно
    /// html-слой сам прибавляет отбивки к размеру, но долю отступа он в точки
    /// не переведёт — тогда пересчёт делает раскладка (`taffy::BoxSizing`).
    pub content_box: bool,
    /// KaminIDE patch: анонимный ряд строки — не коробка CSS (CSS 2.1 §10.1:
    /// содержащий блок строчного атома — блок-контейнер). Доли высоты детей
    /// решаются от высоты РОДИТЕЛЯ ряда, а не от самого ряда.
    pub percent_basis_from_parent: bool,
    /// KaminIDE patch: `calc-size()` у `width`, `height`, `min-width`,
    /// `min-height`: `(mul, add, max, min)` в логических точках (см.
    /// `taffy::Style::calc_size`).
    pub calc_size: [Option<(f32, f32, f32, f32)>; 4],
    /// KaminIDE patch: calculations use the CSS content box before adding edges.
    pub calc_size_content_box: bool,
    /// Sizing keyword basis retained independently of the calculation.
    pub calc_size_basis: [Option<CssSizingKeyword>; 6],
    /// Maximum-size calculations, X/Y.
    pub calc_size_max: [Option<(f32, f32, f32, f32)>; 2],
    /// KaminIDE patch: узел не отдаёт базовые линии родителю
    /// (css-contain-2 §3.2 п.7, `contain: layout`).
    pub hides_baseline: bool,
    /// KaminIDE patch: наружу отдаётся ПОСЛЕДНЯЯ базовая (`inline-block`,
    /// css-inline-3 §baseline-source).
    pub baseline_from_last: bool,
    /// The box has no exportable baseline, independently of layout containment.
    pub baseline_unavailable: bool,
    /// KaminIDE patch: a table box or its wrapper — contributes no baseline to an
    /// enclosing `inline-block` (CSS 2.1 §10.8.1; Blink `PropagateBaselineFromBlockChild`).
    pub no_inline_block_baseline: bool,
    /// KaminIDE patch: table cell with `vertical-align: baseline` (taffy
    /// `Style::table_cell_baseline`): the row aligns its content by the
    /// baseline, the cell box still fills the row.
    pub table_cell_baseline: bool,
    /// Table rows to collapse after intrinsic sizing; true selects physical columns.
    pub table_collapsed_tracks: Option<(bool, Vec<u16>)>,
    /// KaminIDE patch: собственная базовая линия по оси x (повёрнутый
    /// вертикальный абзац): смещение и «от правого края».
    pub baseline_x_hint: Option<(f32, bool)>,
    /// KaminIDE patch: биты выравнивания по базовой по оси x (taffy
    /// `Style::baseline_x_flags`): 1 — группа у правого края, 2 —
    /// центральный синтез, 4 — своя базовая по x.
    pub baseline_x_flags: u8,
    /// KaminIDE patch: `margin-trim` (css-box-4 §margin-trim) гибкого
    /// контейнера и сетки — ФИЗИЧЕСКИЕ края: 1 верх, 2 право, 4 низ, 8 лево.
    pub margin_trim: u8,
    /// KaminIDE patch: контейнер-сетка раскладывается ЛУНКАМИ (css-grid-3).
    pub grid_lanes: Option<crate::GridLanesFlow>,
    /// Physical grid track ordering after the caller projects writing mode: x and y.
    pub grid_axis_reversed: [bool; 2],
    /// Native block writing axes: vertical, reversed block flow, reversed inline flow.
    pub block_flow: Option<[bool; 3]>,
    /// KaminIDE patch: ПОДСЕТКА (css-grid-2 §9) — физические биты taffy:
    /// 1 колонки, 2 ряды подсеточные; 4 / 8 — зазор колонок / рядов `normal`
    /// (зазор родителя). 0 — не подсетка.
    pub grid_subgrid: u8,
    /// KaminIDE patch: имена линий и именованные грани сетки (см.
    /// [`crate::GridLineNames`]).
    pub grid_line_names: Option<Box<crate::GridLineNames>>,
    /// KaminIDE patch: наружная коробка ТАБЛИЦЫ (`crates/html` `render::table`).
    /// Гибкая раскладка не ужимает такой элемент по главной оси ниже
    /// min-content его содержимого (css-tables-3 §3.9: GRIDMIN сильнее
    /// `min-width`/`max-width`/`flex-shrink`).
    pub item_is_table: bool,
    /// KaminIDE patch: preserve replaced sizing through the native layout adapter.
    pub item_is_replaced: bool,
    /// KaminIDE patch: which intrinsic dimensions actually exist before fallback.
    pub replaced_natural_axes: [bool; 2],
    /// Transfer the ratio between content sizes independently of box-sizing.
    pub replaced_ratio_uses_content_box: bool,
    /// KaminIDE patch: a block-level box whose kind or orthogonal flow keeps its automatic
    /// inline size in a block container (taffy `Style::item_fit_content_inline`).
    pub fit_content_inline: bool,
    /// Sets the initial main axis size of the item
    pub flex_basis: Length,
    /// The relative rate at which this item grows when it is expanding to fill space, 0.0 is the default value, and this value must be positive.
    pub flex_grow: f32,
    /// The relative rate at which this item shrinks when it is contracting to fit into space, 1.0 is the default value, and this value must be positive.
    pub flex_shrink: f32,

    /// The fill color of this element
    pub background: Option<Fill>,

    /// The border color of this element
    pub border_color: Option<Hsla>,

    /// The border style of this element
    pub border_style: BorderStyle,

    /// Явная привязка прямоугольных границ к пикселям устройства.
    pub snap_to_device_pixels: bool,
    /// The radius of the corners of this element
    #[refineable]
    pub corner_radii: Corners<AbsoluteLength>,
    /// KaminIDE patch: quarter-ellipse corners (css-backgrounds-3 §5.1,
    /// `EllipseRadii`); with them `corner_radii` is unused.
    pub corner_ellipse: Option<Box<EllipseRadii>>,

    /// Box shadow of the element
    pub box_shadow: Vec<BoxShadow>,

    /// KaminIDE patch: внутренние тени (`box-shadow: inset`).
    ///
    /// Отдельным списком, а не признаком у `BoxShadow`: сама структура
    /// строится макросом из внешнего пакета, и новое обязательное поле
    /// сломало бы его сгенерированный код.
    pub inset_box_shadow: Vec<BoxShadow>,

    /// KaminIDE patch: the leases of the math function lengths of this style
    /// (`DefiniteLength::Math`): their expressions live while it does
    /// (`MathLength::collect_leases`). Not a value: equality ignores it.
    pub math_leases: crate::MathLeases,

    /// The text style of this element
    #[refineable]
    pub text: TextStyleRefinement,

    /// The mouse cursor style shown when the mouse pointer is over an element.
    pub mouse_cursor: Option<CursorStyle>,

    /// The opacity of this element
    pub opacity: Option<f32>,

    /// The grid columns of this element
    /// Roughly equivalent to the Tailwind `grid-cols-<number>`
    pub grid_cols: Option<GridTemplate>,

    /// Minimal track width for `grid-template-columns:
    /// repeat(auto-fill, minmax(<min>, 1fr))`.
    /// Takes precedence over `grid_cols` when set.
    pub grid_cols_min: Option<Pixels>,
    /// KaminIDE patch: `repeat(auto-fit, …)` — пустые дорожки схлопываются,
    /// остаток делят непустые (css-grid-2 §auto-repeat).
    pub grid_cols_fit: bool,

    /// The row span of this element
    /// Equivalent to the Tailwind `grid-rows-<number>`
    pub grid_rows: Option<GridTemplate>,

    /// KaminIDE patch: произвольный список дорожек колонок.
    ///
    /// Штатный `grid_cols` умеет только «N равных колонок», а taffy под ним
    /// поддерживает полный CSS Grid. Из-за этого была недостижима самая
    /// частая задача разметки — колонка шириной по содержимому: именно так
    /// раскладываются таблицы, и без неё их приходилось делать равными
    /// долями. Список дорожек имеет приоритет над `grid_cols`.
    pub grid_template_cols: Option<Vec<GridTrack>>,

    /// KaminIDE patch: то же для строк.
    pub grid_template_rows: Option<Vec<GridTrack>>,

    /// KaminIDE patch: `justify-items` — выравнивание содержимого ячеек
    /// сетки вдоль главной оси. Штатно задавалось только поперечное.
    pub justify_items: Option<AlignItems>,

    /// KaminIDE patch: `justify-self` — то же для одной ячейки.
    pub justify_self: Option<AlignItems>,

    /// KaminIDE patch: `grid-auto-flow`.
    pub grid_auto_flow: Option<GridAutoFlow>,

    /// KaminIDE patch: размер неявных строк (`grid-auto-rows`).
    pub grid_auto_rows: Option<GridTrack>,

    /// KaminIDE patch: размер неявных колонок (`grid-auto-columns`).
    pub grid_auto_cols: Option<GridTrack>,

    /// KaminIDE patch: `grid-auto-columns: A B C` — НЕСКОЛЬКО неявных дорожек,
    /// раскладка их циклит. Одиночного `grid_auto_cols` для этого мало, а
    /// менять его тип значило бы трогать всех, кто его читает.
    pub grid_auto_cols_list: Vec<GridTrack>,

    /// KaminIDE patch: то же для неявных РЯДОВ (`grid-auto-rows: A B C`).
    pub grid_auto_rows_list: Vec<GridTrack>,

    /// The grid location of this element
    pub grid_location: Option<GridLocation>,

    /// Whether to draw a red debugging outline around this element
    #[cfg(debug_assertions)]
    pub debug: bool,

    /// Whether to draw a red debugging outline around this element and all of its conforming children
    #[cfg(debug_assertions)]
    pub debug_below: bool,
}

impl Styled for StyleRefinement {
    fn style(&mut self) -> &mut StyleRefinement {
        self
    }
}

impl StyleRefinement {
    /// The grid location of this element
    pub fn grid_location_mut(&mut self) -> &mut GridLocation {
        self.grid_location.get_or_insert_default()
    }

    /// KaminIDE patch: whether `bars` (horizontal, vertical), which layout decided, differ
    /// from the bars this style was built with (`KaminScrollbars::auto`).
    pub fn differs_from_layout_scrollbars(&self, bars: [bool; 2]) -> bool {
        let Some(k) = self.kamin_scrollbars else {
            return false;
        };
        let built = [self.overflow.x, self.overflow.y].map(|o| o == Some(Overflow::Scroll));
        (0..2).any(|axis| k.auto[axis] && built[axis] != bars[axis])
    }

    /// KaminIDE patch: take the bars layout decided: their axes scroll, and the clip of
    /// the overflow excludes their gutters instead of the guessed ones.
    pub fn adopt_layout_scrollbars(&mut self, bars: [bool; 2]) {
        let Some(k) = self.kamin_scrollbars else {
            return;
        };
        let width = match self.scrollbar_width {
            Some(AbsoluteLength::Pixels(width)) => f32::from(width),
            _ => 0.0,
        };
        for axis in 0..2 {
            let overflow = if axis == 0 {
                &mut self.overflow.x
            } else {
                &mut self.overflow.y
            };
            if !k.auto[axis] || (*overflow == Some(Overflow::Scroll)) == bars[axis] {
                continue;
            }
            *overflow = Some(if bars[axis] {
                Overflow::Scroll
            } else {
                Overflow::Hidden
            });
            // Top, right, bottom, left: a horizontal bar takes the bottom.
            let side = match axis {
                0 => 2,
                _ if k.bar_left => 3,
                _ => 1,
            };
            let mut clip = self.overflow_clip_offset.unwrap_or([0.0; 4]);
            clip[side] += if bars[axis] { -width } else { width };
            self.overflow_clip_offset = Some(clip);
        }
    }
}

/// The value of the visibility property, similar to the CSS property `visibility`
#[derive(Default, Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, JsonSchema)]
pub enum Visibility {
    /// The element should be drawn as normal.
    #[default]
    Visible,
    /// The element should not be drawn, but should still take up space in the layout.
    Hidden,
}

/// The possible values of the box-shadow property
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct BoxShadow {
    /// What color should the shadow have?
    pub color: Hsla,
    /// How should it be offset from its element?
    pub offset: Point<Pixels>,
    /// How much should the shadow be blurred?
    pub blur_radius: Pixels,
    /// How much should the shadow spread?
    pub spread_radius: Pixels,
    /// Whether this is an inset shadow (drawn inside the element's bounds).
    pub inset: bool,
}

impl BoxShadow {
    /// Creates a new [`BoxShadow`] with the given offset and color, matching the order
    /// of the CSS `box-shadow` property. Use the builder methods to set blur radius,
    /// spread radius, and inset.
    pub fn new(offset_x: Pixels, offset_y: Pixels, color: Hsla) -> Self {
        Self {
            color,
            offset: point(offset_x, offset_y),
            blur_radius: px(0.),
            spread_radius: px(0.),
            inset: false,
        }
    }

    /// Sets the shadow blur radius.
    pub fn blur_radius(mut self, blur_radius: Pixels) -> Self {
        self.blur_radius = blur_radius;
        self
    }

    /// Sets the shadow spread radius.
    pub fn spread_radius(mut self, spread_radius: Pixels) -> Self {
        self.spread_radius = spread_radius;
        self
    }

    /// Marks the shadow as inset (drawn inside the element's bounds).
    pub fn inset(mut self) -> Self {
        self.inset = true;
        self
    }
}

/// How to handle whitespace in text
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum WhiteSpace {
    /// Normal line wrapping when text overflows the width of the element
    #[default]
    Normal,
    /// No line wrapping, text will overflow the width of the element
    Nowrap,
}

/// How to truncate text that overflows the width of the element
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum TextOverflow {
    /// Truncate the text at the end when it doesn't fit, and represent this truncation by
    /// displaying the provided string (e.g., "very long te…").
    Truncate(SharedString),
    /// Truncate the text at the start when it doesn't fit, and represent this truncation by
    /// displaying the provided string at the beginning (e.g., "…ong text here").
    /// Typically more adequate for file paths where the end is more important than the beginning.
    TruncateStart(SharedString),
    /// Truncate the text in the middle when it doesn't fit, preserving both the start and end
    /// of the string (e.g., "long fi…name.rs"). Useful for filenames where both the prefix
    /// and the extension are important context.
    TruncateMiddle(SharedString),
}

/// How to align text within the element
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum TextAlign {
    /// Align the text to the left of the element
    #[default]
    Left,

    /// Center the text within the element
    Center,

    /// Align the text to the right of the element
    Right,

    /// KaminIDE patch: выключка по ширине (`text-align: justify`).
    ///
    /// Остаток строки раздаётся её пробелам, кроме последней строки абзаца —
    /// так и делает браузер. Прежде значение сводилось к прижиму влево, и
    /// правый край колонки оставался рваным.
    Justify,
}

/// The properties that can be used to style text in GPUI
#[derive(Refineable, Clone, Debug, PartialEq)]
#[refineable(Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TextStyle {
    /// The color of the text
    pub color: Hsla,

    /// The font family to use
    pub font_family: SharedString,

    /// The font features to use
    pub font_features: FontFeatures,

    /// The fallback fonts to use
    pub font_fallbacks: Option<FontFallbacks>,

    /// The font size to use, in pixels or rems.
    pub font_size: AbsoluteLength,

    /// The line height to use, in pixels or fractions
    pub line_height: DefiniteLength,

    /// The font weight, e.g. bold
    pub font_weight: FontWeight,

    /// The font style, e.g. italic
    pub font_style: FontStyle,

    /// KaminIDE patch: ширина начертания (`font-stretch`).
    pub font_stretch: crate::FontStretch,

    /// The background color of the text
    pub background_color: Option<Hsla>,

    /// The underline style of the text
    pub underline: Option<UnderlineStyle>,

    /// The strikethrough style of the text
    pub strikethrough: Option<StrikethroughStyle>,

    /// KaminIDE patch: трекинг (`letter-spacing`), пиксели. 0 = как было.
    /// Доходит до глифов только у ОДНОСТРОЧНОГО текста без переноса —
    /// см. `layout_wrapped_line_spaced` (план 99).
    pub letter_spacing: Pixels,

    /// How to handle whitespace in the text
    pub white_space: WhiteSpace,

    /// The text should be truncated if it overflows the width of the element
    pub text_overflow: Option<TextOverflow>,

    /// How the text should be aligned within the element
    pub text_align: TextAlign,

    /// The number of lines to display before truncating the text
    pub line_clamp: Option<usize>,
}

impl Default for TextStyle {
    fn default() -> Self {
        TextStyle {
            font_stretch: crate::FontStretch::default(),
            color: black(),
            // todo(linux) make this configurable or choose better default
            font_family: ".SystemUIFont".into(),
            font_features: FontFeatures::default(),
            font_fallbacks: None,
            font_size: rems(1.).into(),
            line_height: phi(),
            font_weight: FontWeight::default(),
            font_style: FontStyle::default(),
            background_color: None,
            letter_spacing: crate::px(0.),
            underline: None,
            strikethrough: None,
            white_space: WhiteSpace::Normal,
            text_overflow: None,
            text_align: TextAlign::default(),
            line_clamp: None,
        }
    }
}

impl TextStyle {
    /// Create a new text style with the given highlighting applied.
    pub fn highlight(mut self, style: impl Into<HighlightStyle>) -> Self {
        let style = style.into();
        if let Some(weight) = style.font_weight {
            self.font_weight = weight;
        }
        if let Some(style) = style.font_style {
            self.font_style = style;
        }

        if let Some(color) = style.color {
            self.color = self.color.blend(color);
        }

        if let Some(factor) = style.fade_out {
            self.color.fade_out(factor);
        }

        if let Some(background_color) = style.background_color {
            self.background_color = Some(background_color);
        }

        if let Some(underline) = style.underline {
            self.underline = Some(underline);
        }

        if let Some(strikethrough) = style.strikethrough {
            self.strikethrough = Some(strikethrough);
        }

        self
    }

    /// Get the font configured for this text style.
    pub fn font(&self) -> Font {
        Font {
            family: self.font_family.clone(),
            features: self.font_features.clone(),
            fallbacks: self.font_fallbacks.clone(),
            weight: self.font_weight,
            style: self.font_style,
            // KaminIDE patch: ширина начертания живёт в стиле текста.
            stretch: self.font_stretch,
        }
    }

    /// Returns the rounded line height in pixels.
    pub fn line_height_in_pixels(&self, rem_size: Pixels) -> Pixels {
        self.line_height.to_pixels(self.font_size, rem_size).round()
    }

    /// Convert this text style into a [`TextRun`], for the given length of the text.
    pub fn to_run(&self, len: usize) -> TextRun {
        TextRun {
            len,
            font: Font {
                family: self.font_family.clone(),
                features: self.font_features.clone(),
                fallbacks: self.font_fallbacks.clone(),
                weight: self.font_weight,
                style: self.font_style,
                stretch: self.font_stretch,
            },
            color: self.color,
            background_color: self.background_color,
            // KaminIDE patch: кегль прогона задаёт разметка; у стиля он один
            // на блок, поэтому здесь его нет.
            font_size: None,
            // KaminIDE patch: поля строчного бокса задаёт разметка, а не
            // текстовый стиль — здесь их нет.
            background_pad: Default::default(),
            background_radius: Default::default(),
            background_line_gap: false,
            background_owner: 0,
            background_border: None,
            underline: self.underline,
            strikethrough: self.strikethrough,
        }
    }
}

/// A highlight style to apply, similar to a `TextStyle` except
/// for a single font, uniformly sized and spaced text.
#[derive(Copy, Clone, Debug, Default, PartialEq)]
pub struct HighlightStyle {
    /// The color of the text
    pub color: Option<Hsla>,

    /// The font weight, e.g. bold
    pub font_weight: Option<FontWeight>,

    /// The font style, e.g. italic
    pub font_style: Option<FontStyle>,

    /// The background color of the text
    pub background_color: Option<Hsla>,

    /// The underline style of the text
    pub underline: Option<UnderlineStyle>,

    /// The underline style of the text
    pub strikethrough: Option<StrikethroughStyle>,

    /// Similar to the CSS `opacity` property, this will cause the text to be less vibrant.
    pub fade_out: Option<f32>,
}

impl Eq for HighlightStyle {}

impl Hash for HighlightStyle {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.color.hash(state);
        self.font_weight.hash(state);
        self.font_style.hash(state);
        self.background_color.hash(state);
        self.underline.hash(state);
        self.strikethrough.hash(state);
        state.write_u32(u32::from_be_bytes(
            self.fade_out.map(|f| f.to_be_bytes()).unwrap_or_default(),
        ));
    }
}

impl Style {
    /// Returns true if the style is visible and the background is opaque.
    pub fn has_opaque_background(&self) -> bool {
        self.background
            .as_ref()
            .is_some_and(|fill| fill.color().is_some_and(|color| !color.is_transparent()))
    }

    /// Get the text style in this element style.
    pub fn text_style(&self) -> Option<&TextStyleRefinement> {
        if self.text.is_some() {
            Some(&self.text)
        } else {
            None
        }
    }

    /// Get the content mask for this element style, based on the given bounds.
    /// If the element does not hide its overflow, this will return `None`.
    pub fn overflow_mask(
        &self,
        bounds: Bounds<Pixels>,
        rem_size: Pixels,
    ) -> Option<ContentMask<Pixels>> {
        match self.overflow {
            Point {
                x: Overflow::Visible,
                y: Overflow::Visible,
            } => None,
            _ => {
                let mut min = bounds.origin;
                let mut max = bounds.bottom_right();

                // KaminIDE patch: край обрезки — padding-box ВСЕГДА
                // (css-overflow-3 §3, overflow clip edge): рамка вычитается и
                // прозрачная — прозрачность цвета не двигает край.
                {
                    min.x += self.border_widths.left.to_pixels(rem_size);
                    max.x -= self.border_widths.right.to_pixels(rem_size);
                    min.y += self.border_widths.top.to_pixels(rem_size);
                    max.y -= self.border_widths.bottom.to_pixels(rem_size);
                }
                // KaminIDE patch: край обрезки отодвигается наружу на
                // заданное поле (внутрь — при отсчёте от content-box).
                if let Some([top, right, bottom, left]) = self.overflow_clip_offset {
                    min.x -= crate::px(left);
                    max.x += crate::px(right);
                    min.y -= crate::px(top);
                    max.y += crate::px(bottom);
                }

                let bounds = match (
                    self.overflow.x == Overflow::Visible,
                    self.overflow.y == Overflow::Visible,
                ) {
                    // x and y both visible
                    (true, true) => return None,
                    // KaminIDE patch: оси были ПЕРЕПУТАНЫ — при «x видима,
                    // y прячется» маска резала X по коробке и отпускала Y.
                    // Свободная ось не ограничивается вовсе (широкий запас):
                    // однокоординатная обрезка режет только свою ось.
                    // x visible, y hidden
                    (true, false) => Bounds::from_corners(
                        point(crate::px(-1_000_000.0), min.y),
                        point(crate::px(1_000_000.0), max.y),
                    ),
                    // x hidden, y visible
                    (false, true) => Bounds::from_corners(
                        point(min.x, crate::px(-1_000_000.0)),
                        point(max.x, crate::px(1_000_000.0)),
                    ),
                    // both hidden
                    (false, false) => Bounds::from_corners(min, max),
                };

                Some(ContentMask { bounds })
            }
        }
    }

    /// KaminIDE patch: the rounded overflow clip of a box at `bounds` (its
    /// border box): the curve's rectangle with each corner's radii. `None`
    /// unless overflow is clipped on both axes (a single-axis clip has no
    /// corners, Gecko nsIFrame.cpp ShouldApplyOverflowClipping + Blink
    /// paint_property_tree_builder `NeedsOverflowClip`) and a corner is
    /// rounded. Radii in the order top left, top right, bottom right, bottom
    /// left; horizontal then vertical.
    ///
    /// A `hidden`/`scroll`/`auto` clip is the padding edge rounded by the
    /// outer radii less the adjoining border (css-overflow-3 Overview.bs:
    /// 511-516 → css-backgrounds-3 §corner-shaping): neither a scrollbar's
    /// gutter nor a line clamp's reach (both in `overflow_clip_offset`, the
    /// clip rectangle's) moves the curve (Blink rounds the padding box
    /// apart from the scrollbar-less OverflowClip rect,
    /// paint_property_tree_builder.cc:3116-3134; Gecko clips the scroll port
    /// with the padding box radii, ScrollContainerFrame.cpp:4066-4069 and
    /// nsIFrame.cpp:2021-2026). `clip` on both axes rounds the overflow clip
    /// edge (`overflow-clip-margin`, the whole offset) like a box-shadow
    /// spread from the border edge (css-overflow-3 Overview.bs:614-620):
    /// outward by the outset-adjusted radius (css-backgrounds-3
    /// Overview.bs:2509-2518, `CornerClip::outset_radius`; Blink
    /// OutsetWithCornerCorrection, :3112), inward by the radius less the inset.
    pub fn overflow_corner_clip(&self, bounds: Bounds<Pixels>, rem_size: Pixels) -> Option<(Bounds<Pixels>, [f32; 4], [f32; 4])> {
        if self.overflow.x == Overflow::Visible || self.overflow.y == Overflow::Visible {
            return None;
        }
        let (rx, ry) = match self.corner_ellipse.as_deref() {
            Some(e) => e.to_pixels(bounds.size, rem_size),
            None => {
                let c = self.corner_radii.to_pixels(rem_size).clamp_radii_for_quad_size(bounds.size);
                let r = [c.top_left, c.top_right, c.bottom_right, c.bottom_left];
                (r, r)
            }
        };
        if rx.iter().zip(&ry).all(|(x, y)| x.0 <= 0. || y.0 <= 0.) {
            return None;
        }
        let w = &self.border_widths;
        let [t, r, b, l] = [w.top, w.right, w.bottom, w.left].map(|w| w.to_pixels(rem_size).0);
        let clip = self.overflow.x == Overflow::Clip && self.overflow.y == Overflow::Clip;
        // The edge's outset from the border edge, per side (top, right, bottom, left).
        let [ot, or, ob, ol] = if clip { self.overflow_clip_offset.unwrap_or_default() } else { [0.; 4] };
        let [st, sr, sb, sl] = [ot - t, or - r, ob - b, ol - l];
        let edge = Bounds::from_corners(
            crate::point(bounds.left() - crate::px(sl), bounds.top() - crate::px(st)),
            crate::point(bounds.right() + crate::px(sr), bounds.bottom() + crate::px(sb)),
        );
        // Horizontal radii meet the left or right side, vertical ones the top or bottom.
        let (sx, sy) = ([sl, sr, sr, sl], [st, st, sb, sb]);
        let coverage: [f32; 4] = std::array::from_fn(|i| 2. * (rx[i].0 / bounds.size.width.0).min(ry[i].0 / bounds.size.height.0));
        let shape = |radii: [Pixels; 4], by: [f32; 4]| std::array::from_fn(|i| crate::CornerClip::outset_radius(radii[i].0, by[i], coverage[i]));
        Some((edge, shape(rx, sx), shape(ry, sy)))
    }

    /// KaminIDE patch: `overflow_mask` of an HTML box (`snap_to_device_pixels`)
    /// computed from its unrounded geometry, each edge snapped to the device
    /// pixel grid like its border edges (`border_snap`): Blink clips to the
    /// pixel-snapped clip rect, so a clip edge and a border edge at the same
    /// exact position cover the same device pixels (`overflow-clip-margin-013`,
    /// `clip-under-filter-003`).
    pub fn overflow_mask_snapped(
        &self,
        bounds: Bounds<Pixels>,
        window: &Window,
    ) -> Option<ContentMask<Pixels>> {
        let exact = window
            .raster_frame.exact_bounds
            .filter(|(snapped, _)| *snapped == bounds)
            .map(|(_, exact)| exact);
        let exact = match exact {
            Some(exact)
                if self.snap_to_device_pixels
                    && window.current_transformation()
                        == crate::TransformationMatrix::unit() =>
            {
                exact
            }
            _ => return self.overflow_mask(bounds, window.rem_size()),
        };
        let mask = self.overflow_mask(exact, window.rem_size())?;
        let scale = window.scale_factor();
        let at = |v: Pixels| crate::px((f32::from(v) * scale).round() / scale);
        let b = mask.bounds;
        Some(ContentMask {
            bounds: Bounds::from_corners(
                point(at(b.left()), at(b.top())),
                point(at(b.right()), at(b.bottom())),
            ),
        })
    }

    /// Paints the background of an element styled with this style.
    pub fn paint(
        &self,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut App,
        continuation: impl FnOnce(&mut Window, &mut App),
    ) {
        self.paint_box(bounds, window, cx);
        self.paint_after_box(window, cx, continuation);
    }

    /// Общая точка собственной краски: локальный callback меняет только геометрию.
    pub fn paint_with_box(
        &self,
        bounds: Bounds<Pixels>,
        painter: Option<&crate::BoxPainter>,
        window: &mut Window,
        cx: &mut App,
        continuation: impl FnOnce(&mut Window, &mut App),
    ) {
        self.paint_box_with(bounds, painter, window, cx);
        self.paint_after_box(window, cx, continuation);
    }

    /// Завершает callback собственной краски до рекурсивного обхода детей.
    #[inline(never)]
    pub fn paint_box_with(
        &self,
        bounds: Bounds<Pixels>,
        painter: Option<&crate::BoxPainter>,
        window: &mut Window,
        cx: &mut App,
    ) {
        if !painter.is_some_and(|painter| (painter.0)(self, bounds, window, cx)) {
            self.paint_box(bounds, window, cx);
        }
    }

    /// Продолжает обход после собственной краски и завершает debug scope.
    #[inline(always)]
    pub fn paint_after_box(
        &self,
        window: &mut Window,
        cx: &mut App,
        continuation: impl FnOnce(&mut Window, &mut App),
    ) {
        continuation(window, cx);

        #[cfg(debug_assertions)]
        if self.debug_below {
            cx.remove_global::<DebugBelow>();
        }
    }

    /// Собственная краска общего painter по явному border-box, без обхода детей.
    // Finish shadows, background and border temporaries before painting children.
    #[inline(never)]
    pub fn paint_box(&self, bounds: Bounds<Pixels>, window: &mut Window, _cx: &mut App) {
        #[cfg(debug_assertions)]
        if self.debug_below {
            _cx.set_global(DebugBelow)
        }

        #[cfg(debug_assertions)]
        if self.debug || _cx.has_global::<DebugBelow>() {
            window.paint_quad(crate::outline(bounds, crate::red(), BorderStyle::default()));
        }

        let rem_size = window.rem_size();
        // KaminIDE patch: elliptical corners resolve against the box here.
        let (corner_radii, ellipse) = match self.corner_ellipse.as_deref() {
            Some(e) => {
                let (x, y) = e.to_pixels(bounds.size, rem_size);
                let [top_left, top_right, bottom_right, bottom_left] = x;
                (Corners { top_left, top_right, bottom_right, bottom_left }, Some((y, u32::from(e.double), e.side_colors)))
            }
            None => (self.corner_radii.to_pixels(rem_size).clamp_radii_for_quad_size(bounds.size), None),
        };
        window.with_corner_ellipse(ellipse, |window| self.paint_own_box(bounds, corner_radii, rem_size, window));
    }

    /// KaminIDE patch: the element's own shadows, fill and borders, under
    /// its corner ellipse (`Style::paint_box`).
    fn paint_own_box(&self, bounds: Bounds<Pixels>, corner_radii: Corners<Pixels>, rem_size: Pixels, window: &mut Window) {

        window.paint_drop_shadows(bounds, corner_radii, &self.box_shadow);

        let background_color = self.background.as_ref().and_then(Fill::color);
        // KaminIDE patch: a box without fill keeps where its fill would lie,
        // for a later recording of its run in a scene layer.
        window.note_box_fill(self, bounds);
        if background_color.is_some_and(|color| !color.is_transparent()) {
            let mut border_color = match background_color {
                Some(color) => match color.tag {
                    BackgroundTag::AnalyticGradient | BackgroundTag::Solid
                    | BackgroundTag::PatternSlash
                    | BackgroundTag::Checkerboard => color.solid,
                    // KaminIDE patch: радиальный хранит цвета там же, где
                    // линейный, — берём первый стоп.
                    BackgroundTag::RadialGradient => color
                        .colors
                        .first()
                        .map(|stop| stop.color)
                        .unwrap_or_default(),
                    BackgroundTag::LinearGradient => color
                        .colors
                        .first()
                        .map(|stop| stop.color)
                        .unwrap_or_default(),
                },
                None => Hsla::default(),
            };
            border_color.a = 0.;
            // KaminIDE patch: a box recorded again into a scene layer fills
            // the bounds its first recording placed (`Window::box_fill_bounds`).
            let fill = quad(
                window.box_fill_bounds(self, bounds),
                corner_radii,
                background_color.unwrap_or_default(),
                Edges::default(),
                border_color,
                self.border_style,
            );
            // KaminIDE patch: a scene layer may rewrite this fill in place.
            window.with_paint_value(crate::LayerValue::Background, |window| window.paint_quad(fill));
        }

        // Upstream's own inset shadows (`BoxShadow::inset` in `box_shadow`),
        // cast from the border box; HTML uses `inset_box_shadow` below.
        window.paint_inset_shadows(bounds, corner_radii, &self.box_shadow);

        // KaminIDE patch: внутренние тени рисуются ПОСЛЕ квада фона — они
        // лежат поверх заливки (css-backgrounds-3 §box-shadow: «inner
        // shadows … immediately above the background»). Прежде вызов стоял
        // до квада, и непрозрачный фон закрывал тень целиком
        // (border-shape-inset-shadow-blur: красная тень не видна вовсе).
        if !self.inset_box_shadow.is_empty() {
            // KaminIDE patch: внутренняя тень отсчитывается от PADDING-box
            // (css-backgrounds-3 §box-shadow: «an inner box-shadow casts a
            // shadow as if everything outside the padding edge were opaque»),
            // радиусы внутреннего края — внешние минус рамка (§5.4). Прежде
            // тень шла от border-box и первые `border-width` точек прятались
            // под рамкой (border-shape-inset-shadow-blur: тень бледнее эталона).
            let bw = self.border_widths.to_pixels(rem_size);
            let inner = Bounds::from_corners(
                bounds.origin + point(bw.left, bw.top),
                bounds.bottom_right() - point(bw.right, bw.bottom),
            );
            let shrink = |r: Pixels, a: Pixels, b: Pixels| (r - a.max(b)).max(Pixels::ZERO);
            let inner_radii = Corners {
                top_left: shrink(corner_radii.top_left, bw.top, bw.left),
                top_right: shrink(corner_radii.top_right, bw.top, bw.right),
                bottom_right: shrink(corner_radii.bottom_right, bw.bottom, bw.right),
                bottom_left: shrink(corner_radii.bottom_left, bw.bottom, bw.left),
            };
            let inset: smallvec::SmallVec<[BoxShadow; 2]> = self
                .inset_box_shadow
                .iter()
                .map(|shadow| BoxShadow {
                    inset: true,
                    ..shadow.clone()
                })
                .collect();
            window.paint_inset_shadows(inner, inner_radii, &inset);
        }

        border_snap::paint(self, bounds, corner_radii, rem_size, window);
    }

    fn is_border_visible(&self) -> bool {
        self.border_color
            .is_some_and(|color| !color.is_transparent())
            && self.border_widths.any(|length| !length.is_zero())
    }
}

/// KaminIDE patch: the radii of a box's quarter-ellipse corners (top left,
/// top right, bottom right, bottom left; css-backgrounds-3 §5.1): `x`
/// horizontal, a fraction of the box's width, `y` vertical, of its height.
/// Blink draws such a box as one rounded rectangle with elliptical radii
/// (`SkRRect`), not through a mask.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct EllipseRadii {
    /// Horizontal radius per corner.
    pub x: [DefiniteLength; 4],
    /// Vertical radius per corner.
    pub y: [DefiniteLength; 4],
    /// The border is `double` (css-backgrounds-3 §4.2): two lines of a third
    /// of each side's width, the quad drawing both along the corners.
    pub double: bool,
    /// Top, right, bottom and left border colours when the sides differ.
    pub side_colors: Option<[Hsla; 4]>,
}

impl EllipseRadii {
    /// The horizontal and vertical radii in pixels for a box of `size`, all
    /// reduced by the one factor of §5.5 when adjacent radii overlap.
    pub fn to_pixels(&self, size: Size<Pixels>, rem_size: Pixels) -> ([Pixels; 4], [Pixels; 4]) {
        let resolve = |v: &[DefiniteLength; 4], base: Pixels| v.map(|l| l.to_pixels(AbsoluteLength::Pixels(base), rem_size).max(Pixels::ZERO));
        let (x, y) = (resolve(&self.x, size.width), resolve(&self.y, size.height));
        let fit = |side: Pixels, a: Pixels, b: Pixels| if a + b > side { side / (a + b) } else { 1.0 };
        let f = fit(size.width, x[0], x[1])
            .min(fit(size.width, x[3], x[2]))
            .min(fit(size.height, y[0], y[3]))
            .min(fit(size.height, y[1], y[2]))
            .max(0.0);
        (x.map(|v| v * f), y.map(|v| v * f))
    }
}

impl Default for Style {
    fn default() -> Self {
        Style {
            safe_alignment: (false, false, false, false),
            safe_justify_alignment: (false, false),
            display: Display::Block,
            visibility: Visibility::Visible,
            overflow: Point {
                x: Overflow::Visible,
                y: Overflow::Visible,
            },
            overflow_clip_offset: None,
            allow_concurrent_scroll: false,
            restrict_scroll_to_axis: false,
            kamin_scrollbars: KaminScrollbars::default(),
            scrollbar_width: AbsoluteLength::default(),
            position: Position::Relative,
            inset: Edges::auto(),
            margin: Edges::<Length>::zero(),
            padding: Edges::<DefiniteLength>::zero(),
            border_widths: Edges::<AbsoluteLength>::zero(),
            size: Size::auto(),
            min_size: Size::auto(),
            max_size: Size::auto(),
            aspect_ratio: None,
            aspect_ratio_preferred_size: [None; 2],
            sizing_keywords: [None; 2],
            max_sizing_keywords: [None; 2],
            min_sizing_keywords: [None; 2],
            contained_intrinsic_size: [None; 2],
            gap: Size::default(),
            // Alignment
            align_items: None,
            align_self: None,
            align_content: None,
            justify_content: None,
            // KaminIDE patch
            justify_items: None,
            justify_self: None,
            grid_auto_flow: None,
            grid_auto_rows: None,
            grid_auto_cols: None,
            grid_auto_cols_list: Vec::new(),
            grid_auto_rows_list: Vec::new(),
            // Flexbox
            flex_direction: FlexDirection::Row,
            flex_wrap: FlexWrap::NoWrap,
            flex_balance_lines: 0,
            flex_cross_reverse: false,
            block_baselines: false,
            block_container: false,
            content_box: false,
            percent_basis_from_parent: false,
            calc_size: [None; 4],
            calc_size_content_box: false,
            calc_size_basis: [None; 6],
            calc_size_max: [None; 2],
            hides_baseline: false,
            baseline_from_last: false,
            baseline_unavailable: false,
            no_inline_block_baseline: false,
            table_cell_baseline: false,
            table_collapsed_tracks: None,
            baseline_x_hint: None,
            baseline_x_flags: 0,
            margin_trim: 0,
            grid_lanes: None,
            grid_axis_reversed: [false; 2],
            block_flow: None,
            grid_subgrid: 0,
            grid_line_names: None,
            flex_grow: 0.0,
            flex_shrink: 1.0,
            item_is_table: false,
            item_is_replaced: false,
            replaced_natural_axes: [false; 2],
            replaced_ratio_uses_content_box: false,
            fit_content_inline: false,
            flex_basis: Length::Auto,
            background: None,
            border_color: None,
            border_style: BorderStyle::default(),
            snap_to_device_pixels: false,
            corner_radii: Corners::default(),
            corner_ellipse: None,
            box_shadow: Default::default(),
            inset_box_shadow: Default::default(),
            math_leases: Default::default(),
            text: TextStyleRefinement::default(),
            mouse_cursor: None,
            opacity: None,
            grid_rows: None,
            grid_cols: None,
            grid_cols_min: None,
            grid_cols_fit: false,
            grid_template_cols: None,
            grid_template_rows: None,
            grid_location: None,

            #[cfg(debug_assertions)]
            debug: false,
            #[cfg(debug_assertions)]
            debug_below: false,
        }
    }
}

/// The properties that can be applied to an underline.
#[derive(
    Refineable, Copy, Clone, Default, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema,
)]
pub struct UnderlineStyle {
    /// The thickness of the underline.
    pub thickness: Pixels,

    /// The color of the underline.
    pub color: Option<Hsla>,

    /// Whether the underline should be wavy, like in a spell checker.
    pub wavy: bool,
}

/// The properties that can be applied to a strikethrough.
#[derive(
    Refineable, Copy, Clone, Default, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema,
)]
pub struct StrikethroughStyle {
    /// The thickness of the strikethrough.
    pub thickness: Pixels,

    /// The color of the strikethrough.
    pub color: Option<Hsla>,
}

/// The kinds of fill that can be applied to a shape.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub enum Fill {
    /// A solid color fill.
    Color(Background),
}

impl Fill {
    /// Unwrap this fill into a solid color, if it is one.
    ///
    /// If the fill is not a solid color, this method returns `None`.
    pub fn color(&self) -> Option<Background> {
        match self {
            Fill::Color(color) => Some(*color),
        }
    }
}

impl Default for Fill {
    fn default() -> Self {
        Self::Color(Background::default())
    }
}

impl From<Hsla> for Fill {
    fn from(color: Hsla) -> Self {
        Self::Color(color.into())
    }
}

impl From<Rgba> for Fill {
    fn from(color: Rgba) -> Self {
        Self::Color(color.into())
    }
}

impl From<Background> for Fill {
    fn from(background: Background) -> Self {
        Self::Color(background)
    }
}

impl From<TextStyle> for HighlightStyle {
    fn from(other: TextStyle) -> Self {
        Self::from(&other)
    }
}

impl From<&TextStyle> for HighlightStyle {
    fn from(other: &TextStyle) -> Self {
        Self {
            color: Some(other.color),
            font_weight: Some(other.font_weight),
            font_style: Some(other.font_style),
            background_color: other.background_color,
            underline: other.underline,
            strikethrough: other.strikethrough,
            fade_out: None,
        }
    }
}

impl HighlightStyle {
    /// Create a highlight style with just a color
    pub fn color(color: Hsla) -> Self {
        Self {
            color: Some(color),
            ..Default::default()
        }
    }
    /// Blend this highlight style with another.
    /// Non-continuous properties, like font_weight and font_style, are overwritten.
    #[must_use]
    pub fn highlight(self, other: HighlightStyle) -> Self {
        Self {
            color: other
                .color
                .map(|other_color| {
                    if let Some(color) = self.color {
                        color.blend(other_color)
                    } else {
                        other_color
                    }
                })
                .or(self.color),
            font_weight: other.font_weight.or(self.font_weight),
            font_style: other.font_style.or(self.font_style),
            background_color: other.background_color.or(self.background_color),
            underline: other.underline.or(self.underline),
            strikethrough: other.strikethrough.or(self.strikethrough),
            fade_out: other
                .fade_out
                .map(|source_fade| {
                    self.fade_out
                        .map(|dest_fade| (dest_fade * (1. + source_fade)).clamp(0., 1.))
                        .unwrap_or(source_fade)
                })
                .or(self.fade_out),
        }
    }
}

impl From<Hsla> for HighlightStyle {
    fn from(color: Hsla) -> Self {
        Self {
            color: Some(color),
            ..Default::default()
        }
    }
}

impl From<FontWeight> for HighlightStyle {
    fn from(font_weight: FontWeight) -> Self {
        Self {
            font_weight: Some(font_weight),
            ..Default::default()
        }
    }
}

impl From<FontStyle> for HighlightStyle {
    fn from(font_style: FontStyle) -> Self {
        Self {
            font_style: Some(font_style),
            ..Default::default()
        }
    }
}

impl From<Rgba> for HighlightStyle {
    fn from(color: Rgba) -> Self {
        Self {
            color: Some(color.into()),
            ..Default::default()
        }
    }
}

/// Combine and merge the highlights and ranges in the two iterators.
pub fn combine_highlights(
    a: impl IntoIterator<Item = (Range<usize>, HighlightStyle)>,
    b: impl IntoIterator<Item = (Range<usize>, HighlightStyle)>,
) -> impl Iterator<Item = (Range<usize>, HighlightStyle)> {
    let mut endpoints = Vec::new();
    let mut highlights = Vec::new();
    for (range, highlight) in a.into_iter().chain(b) {
        if !range.is_empty() {
            let highlight_id = highlights.len();
            endpoints.push((range.start, highlight_id, true));
            endpoints.push((range.end, highlight_id, false));
            highlights.push(highlight);
        }
    }
    endpoints.sort_unstable_by_key(|(position, _, _)| *position);
    let mut endpoints = endpoints.into_iter().peekable();

    let mut active_styles = HashSet::default();
    let mut ix = 0;
    iter::from_fn(move || {
        while let Some((endpoint_ix, highlight_id, is_start)) = endpoints.peek() {
            let prev_index = mem::replace(&mut ix, *endpoint_ix);
            if ix > prev_index && !active_styles.is_empty() {
                let current_style = active_styles
                    .iter()
                    .fold(HighlightStyle::default(), |acc, highlight_id| {
                        acc.highlight(highlights[*highlight_id])
                    });
                return Some((prev_index..ix, current_style));
            }

            if *is_start {
                active_styles.insert(*highlight_id);
            } else {
                active_styles.remove(highlight_id);
            }
            endpoints.next();
        }
        None
    })
}

/// Used to control how child nodes are aligned.
/// For Flexbox it controls alignment in the cross axis
/// For Grid it controls alignment in the block axis
///
/// [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/align-items)
#[derive(Copy, Clone, PartialEq, Eq, Debug, Serialize, Deserialize, JsonSchema)]
// Copy of taffy::style type of the same name, to derive JsonSchema.
pub enum AlignItems {
    /// Items are packed toward the start of the axis
    Start,
    /// Items are packed toward the end of the axis
    End,
    /// Items are packed towards the flex-relative start of the axis.
    ///
    /// For flex containers with flex_direction RowReverse or ColumnReverse this is equivalent
    /// to End. In all other cases it is equivalent to Start.
    FlexStart,
    /// Items are packed towards the flex-relative end of the axis.
    ///
    /// For flex containers with flex_direction RowReverse or ColumnReverse this is equivalent
    /// to Start. In all other cases it is equivalent to End.
    FlexEnd,
    /// Items are packed along the center of the cross axis
    Center,
    /// Items are aligned such as their baselines align
    Baseline,
    /// Stretch to fill the container
    Stretch,
    /// KaminIDE patch: `last baseline` — выравнивание по ПОСЛЕДНИМ базовым
    /// линиям с прижимом группы к концу оси (css-align-3 §4.2, §9.3).
    LastBaseline,
}
/// Used to control how child nodes are aligned.
/// Does not apply to Flexbox, and will be ignored if specified on a flex container
/// For Grid it controls alignment in the inline axis
///
/// [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/justify-items)
pub type JustifyItems = AlignItems;
/// Used to control how the specified nodes is aligned.
/// Overrides the parent Node's `AlignItems` property.
/// For Flexbox it controls alignment in the cross axis
/// For Grid it controls alignment in the block axis
///
/// [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/align-self)
pub type AlignSelf = AlignItems;
/// Used to control how the specified nodes is aligned.
/// Overrides the parent Node's `JustifyItems` property.
/// Does not apply to Flexbox, and will be ignored if specified on a flex child
/// For Grid it controls alignment in the inline axis
///
/// [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/justify-self)
pub type JustifySelf = AlignItems;

/// Sets the distribution of space between and around content items
/// For Flexbox it controls alignment in the cross axis
/// For Grid it controls alignment in the block axis
///
/// [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/align-content)
#[derive(Copy, Clone, PartialEq, Eq, Debug, Serialize, Deserialize, JsonSchema)]
// Copy of taffy::style type of the same name, to derive JsonSchema.
pub enum AlignContent {
    /// Items are packed toward the start of the axis
    Start,
    /// Items are packed toward the end of the axis
    End,
    /// Items are packed towards the flex-relative start of the axis.
    ///
    /// For flex containers with flex_direction RowReverse or ColumnReverse this is equivalent
    /// to End. In all other cases it is equivalent to Start.
    FlexStart,
    /// Items are packed towards the flex-relative end of the axis.
    ///
    /// For flex containers with flex_direction RowReverse or ColumnReverse this is equivalent
    /// to Start. In all other cases it is equivalent to End.
    FlexEnd,
    /// Items are centered around the middle of the axis
    Center,
    /// Items are stretched to fill the container
    Stretch,
    /// The first and last items are aligned flush with the edges of the container (no gap)
    /// The gap between items is distributed evenly.
    SpaceBetween,
    /// The gap between the first and last items is exactly THE SAME as the gap between items.
    /// The gaps are distributed evenly
    SpaceEvenly,
    /// The gap between the first and last items is exactly HALF the gap between items.
    /// The gaps are distributed evenly in proportion to these ratios.
    SpaceAround,
}

/// Sets the distribution of space between and around content items
/// For Flexbox it controls alignment in the main axis
/// For Grid it controls alignment in the inline axis
///
/// [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/justify-content)
pub type JustifyContent = AlignContent;

/// Sets the layout used for the children of this node
///
/// The default values depends on on which feature flags are enabled. The order of precedence is: Flex, Grid, Block, None.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize, JsonSchema)]
// Copy of taffy::style type of the same name, to derive JsonSchema.
pub enum Display {
    /// The children will follow the block layout algorithm
    Block,
    /// KaminIDE patch: a block container that establishes a new block formatting context
    /// (`display: flow-root`, css-display-3 §2.2): its margins never collapse with its
    /// children's or through it (CSS 2.1 §8.3.1).
    FlowRoot,
    /// The children will follow the flexbox layout algorithm
    #[default]
    Flex,
    /// The children will follow the CSS Grid layout algorithm
    Grid,
    /// The children will not be laid out, and will follow absolute positioning
    None,
}

/// Controls whether flex items are forced onto one line or can wrap onto multiple lines.
///
/// Defaults to [`FlexWrap::NoWrap`]
///
/// [Specification](https://www.w3.org/TR/css-flexbox-1/#flex-wrap-property)
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize, JsonSchema)]
// Copy of taffy::style type of the same name, to derive JsonSchema.
pub enum FlexWrap {
    /// Items will not wrap and stay on a single line
    #[default]
    NoWrap,
    /// Items will wrap according to this item's [`FlexDirection`]
    Wrap,
    /// Items will wrap in the opposite direction to this item's [`FlexDirection`]
    WrapReverse,
}

/// The direction of the flexbox layout main axis.
///
/// There are always two perpendicular layout axes: main (or primary) and cross (or secondary).
/// Adding items will cause them to be positioned adjacent to each other along the main axis.
/// By varying this value throughout your tree, you can create complex axis-aligned layouts.
///
/// Items are always aligned relative to the cross axis, and justified relative to the main axis.
///
/// The default behavior is [`FlexDirection::Row`].
///
/// [Specification](https://www.w3.org/TR/css-flexbox-1/#flex-direction-property)
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize, JsonSchema)]
// Copy of taffy::style type of the same name, to derive JsonSchema.
pub enum FlexDirection {
    /// Defines +x as the main axis
    ///
    /// Items will be added from left to right in a row.
    #[default]
    Row,
    /// Defines +y as the main axis
    ///
    /// Items will be added from top to bottom in a column.
    Column,
    /// Defines -x as the main axis
    ///
    /// Items will be added from right to left in a row.
    RowReverse,
    /// Defines -y as the main axis
    ///
    /// Items will be added from bottom to top in a column.
    ColumnReverse,
}

/// How children overflowing their container should affect layout
///
/// In CSS the primary effect of this property is to control whether contents of a parent container that overflow that container should
/// be displayed anyway, be clipped, or trigger the container to become a scroll container. However it also has secondary effects on layout,
/// the main ones being:
///
///   - The automatic minimum size Flexbox/CSS Grid items with non-`Visible` overflow is `0` rather than being content based
///   - `Overflow::Scroll` nodes have space in the layout reserved for a scrollbar (width controlled by the `scrollbar_width` property)
///
/// In Taffy, we only implement the layout related secondary effects as we are not concerned with drawing/painting. The amount of space reserved for
/// a scrollbar is controlled by the `scrollbar_width` property. If this is `0` then `Scroll` behaves identically to `Hidden`.
///
/// <https://developer.mozilla.org/en-US/docs/Web/CSS/overflow>
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize, JsonSchema)]
// Copy of taffy::style type of the same name, to derive JsonSchema.
pub enum Overflow {
    /// The automatic minimum size of this node as a flexbox/grid item should be based on the size of its content.
    /// Content that overflows this node *should* contribute to the scroll region of its parent.
    #[default]
    Visible,
    /// The automatic minimum size of this node as a flexbox/grid item should be based on the size of its content.
    /// Content that overflows this node should *not* contribute to the scroll region of its parent.
    Clip,
    /// The automatic minimum size of this node as a flexbox/grid item should be `0`.
    /// Content that overflows this node should *not* contribute to the scroll region of its parent.
    Hidden,
    /// The automatic minimum size of this node as a flexbox/grid item should be `0`. Additionally, space should be reserved
    /// for a scrollbar. The amount of space reserved is controlled by the `scrollbar_width` property.
    /// Content that overflows this node should *not* contribute to the scroll region of its parent.
    Scroll,
}

/// The positioning strategy for this item.
///
/// This controls both how the origin is determined for the [`Style::position`] field,
/// and whether or not the item will be controlled by flexbox's layout algorithm.
///
/// WARNING: this enum follows the behavior of [CSS's `position` property](https://developer.mozilla.org/en-US/docs/Web/CSS/position),
/// which can be unintuitive.
///
/// [`Position::Relative`] is the default value, in contrast to the default behavior in CSS.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize, JsonSchema)]
// Copy of taffy::style type of the same name, to derive JsonSchema.
pub enum Position {
    /// The offset is computed relative to the final position given by the layout algorithm.
    /// Offsets do not affect the position of any other items; they are effectively a correction factor applied at the end.
    #[default]
    Relative,
    /// The offset is computed relative to this item's closest positioned ancestor, if any.
    /// Otherwise, it is placed relative to the origin.
    /// No space is created for the item in the page layout, and its size will not be altered.
    ///
    /// WARNING: to opt-out of layouting entirely, you must use [`Display::None`] instead on your [`Style`] object.
    Absolute,
}

impl From<AlignItems> for taffy::style::AlignItems {
    fn from(value: AlignItems) -> Self {
        match value {
            AlignItems::Start => Self::START,
            AlignItems::End => Self::END,
            AlignItems::FlexStart => Self::FLEX_START,
            AlignItems::FlexEnd => Self::FLEX_END,
            AlignItems::Center => Self::CENTER,
            AlignItems::Baseline => Self::BASELINE,
            AlignItems::Stretch => Self::STRETCH,
            AlignItems::LastBaseline => Self::LAST_BASELINE,
        }
    }
}

impl From<AlignContent> for taffy::style::AlignContent {
    fn from(value: AlignContent) -> Self {
        match value {
            AlignContent::Start => Self::START,
            AlignContent::End => Self::END,
            AlignContent::FlexStart => Self::FLEX_START,
            AlignContent::FlexEnd => Self::FLEX_END,
            AlignContent::Center => Self::CENTER,
            AlignContent::Stretch => Self::STRETCH,
            AlignContent::SpaceBetween => Self::SPACE_BETWEEN,
            AlignContent::SpaceEvenly => Self::SPACE_EVENLY,
            AlignContent::SpaceAround => Self::SPACE_AROUND,
        }
    }
}

impl From<Display> for taffy::style::Display {
    fn from(value: Display) -> Self {
        match value {
            Display::Block => Self::Block,
            Display::FlowRoot => Self::FlowRoot,
            Display::Flex => Self::Flex,
            Display::Grid => Self::Grid,
            Display::None => Self::None,
        }
    }
}

impl From<FlexWrap> for taffy::style::FlexWrap {
    fn from(value: FlexWrap) -> Self {
        match value {
            FlexWrap::NoWrap => Self::NoWrap,
            FlexWrap::Wrap => Self::Wrap,
            FlexWrap::WrapReverse => Self::WrapReverse,
        }
    }
}

impl From<FlexDirection> for taffy::style::FlexDirection {
    fn from(value: FlexDirection) -> Self {
        match value {
            FlexDirection::Row => Self::Row,
            FlexDirection::Column => Self::Column,
            FlexDirection::RowReverse => Self::RowReverse,
            FlexDirection::ColumnReverse => Self::ColumnReverse,
        }
    }
}

impl From<Overflow> for taffy::style::Overflow {
    fn from(value: Overflow) -> Self {
        match value {
            Overflow::Visible => Self::Visible,
            Overflow::Clip => Self::Clip,
            Overflow::Hidden => Self::Hidden,
            Overflow::Scroll => Self::Scroll,
        }
    }
}

impl From<Position> for taffy::style::Position {
    fn from(value: Position) -> Self {
        match value {
            Position::Relative => Self::Relative,
            Position::Absolute => Self::Absolute,
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::{blue, green, px, red, yellow};

    use super::*;

    use util_macros::perf;

    #[perf]
    fn test_basic_highlight_style_combination() {
        let style_a = HighlightStyle::default();
        let style_b = HighlightStyle::default();
        let style_a = style_a.highlight(style_b);
        assert_eq!(
            style_a,
            HighlightStyle::default(),
            "Combining empty styles should not produce a non-empty style."
        );

        let mut style_b = HighlightStyle {
            color: Some(red()),
            strikethrough: Some(StrikethroughStyle {
                thickness: px(2.),
                color: Some(blue()),
            }),
            fade_out: Some(0.),
            font_style: Some(FontStyle::Italic),
            font_weight: Some(FontWeight(300.)),
            background_color: Some(yellow()),
            underline: Some(UnderlineStyle {
                thickness: px(2.),
                color: Some(red()),
                wavy: true,
            }),
        };
        let expected_style = style_b;

        let style_a = style_a.highlight(style_b);
        assert_eq!(
            style_a, expected_style,
            "Blending an empty style with another style should return the other style"
        );

        let style_b = style_b.highlight(Default::default());
        assert_eq!(
            style_b, expected_style,
            "Blending a style with an empty style should not change the style."
        );

        let mut style_c = expected_style;

        let style_d = HighlightStyle {
            color: Some(blue().alpha(0.7)),
            strikethrough: Some(StrikethroughStyle {
                thickness: px(4.),
                color: Some(crate::red()),
            }),
            fade_out: Some(0.),
            font_style: Some(FontStyle::Oblique),
            font_weight: Some(FontWeight(800.)),
            background_color: Some(green()),
            underline: Some(UnderlineStyle {
                thickness: px(4.),
                color: None,
                wavy: false,
            }),
        };

        let expected_style = HighlightStyle {
            color: Some(red().blend(blue().alpha(0.7))),
            strikethrough: Some(StrikethroughStyle {
                thickness: px(4.),
                color: Some(red()),
            }),
            // TODO this does not seem right
            fade_out: Some(0.),
            font_style: Some(FontStyle::Oblique),
            font_weight: Some(FontWeight(800.)),
            background_color: Some(green()),
            underline: Some(UnderlineStyle {
                thickness: px(4.),
                color: None,
                wavy: false,
            }),
        };

        let style_c = style_c.highlight(style_d);
        assert_eq!(
            style_c, expected_style,
            "Blending styles should blend properties where possible and override all others"
        );
    }

    #[perf]
    fn test_combine_highlights() {
        assert_eq!(
            combine_highlights(
                [
                    (0..5, green().into()),
                    (4..10, FontWeight::BOLD.into()),
                    (15..20, yellow().into()),
                ],
                [
                    (2..6, FontStyle::Italic.into()),
                    (1..3, blue().into()),
                    (21..23, red().into()),
                ]
            )
            .collect::<Vec<_>>(),
            [
                (
                    0..1,
                    HighlightStyle {
                        color: Some(green()),
                        ..Default::default()
                    }
                ),
                (
                    1..2,
                    HighlightStyle {
                        color: Some(blue()),
                        ..Default::default()
                    }
                ),
                (
                    2..3,
                    HighlightStyle {
                        color: Some(blue()),
                        font_style: Some(FontStyle::Italic),
                        ..Default::default()
                    }
                ),
                (
                    3..4,
                    HighlightStyle {
                        color: Some(green()),
                        font_style: Some(FontStyle::Italic),
                        ..Default::default()
                    }
                ),
                (
                    4..5,
                    HighlightStyle {
                        color: Some(green()),
                        font_weight: Some(FontWeight::BOLD),
                        font_style: Some(FontStyle::Italic),
                        ..Default::default()
                    }
                ),
                (
                    5..6,
                    HighlightStyle {
                        font_weight: Some(FontWeight::BOLD),
                        font_style: Some(FontStyle::Italic),
                        ..Default::default()
                    }
                ),
                (
                    6..10,
                    HighlightStyle {
                        font_weight: Some(FontWeight::BOLD),
                        ..Default::default()
                    }
                ),
                (
                    15..20,
                    HighlightStyle {
                        color: Some(yellow()),
                        ..Default::default()
                    }
                ),
                (
                    21..23,
                    HighlightStyle {
                        color: Some(red()),
                        ..Default::default()
                    }
                )
            ]
        );
    }

    #[perf]
    fn test_text_style_refinement() {
        let mut style = Style::default();
        style.refine(&StyleRefinement::default().text_size(px(20.0)));
        style.refine(&StyleRefinement::default().font_weight(FontWeight::SEMIBOLD));

        assert_eq!(
            Some(AbsoluteLength::from(px(20.0))),
            style.text_style().unwrap().font_size
        );

        assert_eq!(
            Some(FontWeight::SEMIBOLD),
            style.text_style().unwrap().font_weight
        );
    }
}
