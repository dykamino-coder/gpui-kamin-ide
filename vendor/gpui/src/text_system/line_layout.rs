use crate::{FontId, GlyphId, Pixels, PlatformTextSystem, Point, SharedString, Size, point, px};
use gpui_util::collections::FxHashMap;
use parking_lot::{Mutex, RwLock, RwLockUpgradableReadGuard};
use smallvec::SmallVec;
use std::{
    borrow::Borrow,
    hash::{Hash, Hasher},
    ops::Range,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

use super::{LineWrapper, TabStops};

/// A laid out and styled line of text
#[derive(Default, Debug)]
pub struct LineLayout {
    /// The font size for this line
    pub font_size: Pixels,
    /// The width of the line
    pub width: Pixels,
    /// The ascent of the line
    pub ascent: Pixels,
    /// The descent of the line
    pub descent: Pixels,
    /// The shaped runs that make up this line
    pub runs: Vec<ShapedRun>,
    /// The length of the line in utf-8 bytes
    pub len: usize,
}

/// A run of text that has been shaped .
#[derive(Debug, Clone)]
pub struct ShapedRun {
    /// The font id for this run
    pub font_id: FontId,
    /// The glyphs that make up this run
    pub glyphs: Vec<ShapedGlyph>,
    /// KaminIDE patch: кегль ЭТОГО прогона.
    ///
    /// Растеризация брала кегль всей строки, и кусок другого размера рисовался
    /// чужими глифами: положения от своего кегля, картинка — от блочного.
    pub font_size: Pixels,
}

/// A single glyph, ready to paint.
#[derive(Clone, Debug)]
pub struct ShapedGlyph {
    /// The ID for this glyph, as determined by the text system.
    pub id: GlyphId,

    /// The position of this glyph in its containing line.
    pub position: Point<Pixels>,

    /// The index of this glyph in the original text.
    pub index: usize,

    /// Whether this glyph is an emoji
    pub is_emoji: bool,
}

impl LineLayout {
    /// The index for the character at the given x coordinate
    pub fn index_for_x(&self, x: Pixels) -> Option<usize> {
        if x >= self.width {
            None
        } else {
            for run in self.runs.iter().rev() {
                for glyph in run.glyphs.iter().rev() {
                    if glyph.position.x <= x {
                        return Some(glyph.index);
                    }
                }
            }
            Some(0)
        }
    }

    /// closest_index_for_x returns the character boundary closest to the given x coordinate
    /// (e.g. to handle aligning up/down arrow keys)
    pub fn closest_index_for_x(&self, x: Pixels) -> usize {
        let mut prev_index = 0;
        let mut prev_x = px(0.);

        for run in self.runs.iter() {
            for glyph in run.glyphs.iter() {
                if glyph.position.x >= x {
                    if glyph.position.x - x < x - prev_x {
                        return glyph.index;
                    } else {
                        return prev_index;
                    }
                }
                prev_index = glyph.index;
                prev_x = glyph.position.x;
            }
        }

        if self.len == 1 {
            if x > self.width / 2. {
                return 1;
            } else {
                return 0;
            }
        }

        self.len
    }

    /// The x position of the character at the given index
    pub fn x_for_index(&self, index: usize) -> Pixels {
        for run in &self.runs {
            for glyph in &run.glyphs {
                if glyph.index >= index {
                    return glyph.position.x;
                }
            }
        }
        self.width
    }

    /// The corresponding Font at the given index
    pub fn font_id_for_index(&self, index: usize) -> Option<FontId> {
        for run in &self.runs {
            for glyph in &run.glyphs {
                if glyph.index >= index {
                    return Some(run.font_id);
                }
            }
        }
        None
    }

    /// Split this layout at a byte index, returning `(prefix, suffix)`.
    ///
    /// - `prefix` contains glyphs for bytes `[0, byte_index)` with original positions.
    ///   Its width equals the x-advance up to the split point.
    /// - `suffix` contains glyphs for bytes `[byte_index, len)` with positions
    ///   shifted left so the first glyph starts at x=0, and byte indices rebased to 0.
    /// - `font_size`, `ascent`, and `descent` are copied to both halves.
    pub fn split_at(&self, byte_index: usize) -> (LineLayout, LineLayout) {
        let x_offset = self.x_for_index(byte_index);

        // Partition glyph runs. A single run may contribute glyphs to both halves.
        let mut left_runs = Vec::new();
        let mut right_runs = Vec::new();

        for run in &self.runs {
            let split_pos = run.glyphs.partition_point(|g| g.index < byte_index);

            if split_pos > 0 {
                left_runs.push(ShapedRun {
                    font_id: run.font_id,
                    glyphs: run.glyphs[..split_pos].to_vec(),
                    font_size: run.font_size,
                });
            }

            if split_pos < run.glyphs.len() {
                let right_glyphs = run.glyphs[split_pos..]
                    .iter()
                    .map(|g| ShapedGlyph {
                        id: g.id,
                        position: point(g.position.x - x_offset, g.position.y),
                        index: g.index - byte_index,
                        is_emoji: g.is_emoji,
                    })
                    .collect();
                right_runs.push(ShapedRun {
                    font_id: run.font_id,
                    glyphs: right_glyphs,
                    font_size: run.font_size,
                });
            }
        }

        let left = LineLayout {
            font_size: self.font_size,
            width: x_offset,
            ascent: self.ascent,
            descent: self.descent,
            runs: left_runs,
            len: byte_index,
        };

        let right = LineLayout {
            font_size: self.font_size,
            width: self.width - x_offset,
            ascent: self.ascent,
            descent: self.descent,
            runs: right_runs,
            len: self.len - byte_index,
        };

        (left, right)
    }

    fn compute_wrap_boundaries(
        &self,
        text: &str,
        wrap_width: Pixels,
        max_lines: Option<usize>,
    ) -> SmallVec<[WrapBoundary; 1]> {
        let mut boundaries = SmallVec::new();
        let mut first_non_whitespace_ix = None;
        let mut last_candidate_ix = None;
        let mut last_candidate_x = px(0.);
        let mut last_boundary = WrapBoundary {
            run_ix: 0,
            glyph_ix: 0,
        };
        let mut last_boundary_x = px(0.);
        let mut prev_ch = '\0';
        // KaminIDE patch: ширина хвостовых пробелов — они висят за краем.
        let mut trailing_space = px(0.);
        let mut glyphs = self
            .runs
            .iter()
            .enumerate()
            .flat_map(move |(run_ix, run)| {
                run.glyphs.iter().enumerate().map(move |(glyph_ix, glyph)| {
                    let character = text[glyph.index..].chars().next().unwrap();
                    (
                        WrapBoundary { run_ix, glyph_ix },
                        character,
                        glyph.position.x,
                    )
                })
            })
            .peekable();

        while let Some((boundary, ch, x)) = glyphs.next() {
            if ch == '\n' {
                continue;
            }

            // Here is very similar to `LineWrapper::wrap_line` to determine text wrapping,
            // but there are some differences, so we have to duplicate the code here.
            if LineWrapper::is_css_word_char(ch) {
                if prev_ch == ' ' && ch != ' ' && first_non_whitespace_ix.is_some() {
                    last_candidate_ix = Some(boundary);
                    last_candidate_x = x;
                }
            } else {
                // KaminIDE patch: `!is_no_break_after` keeps an opening bracket
                // glued to what follows — UAX #14 forbids ending a line with it.
                // The same guard lives in `LineWrapper::wrap_line`; this copy of
                // the algorithm is the one shaped text goes through.
                if ch != ' '
                    && first_non_whitespace_ix.is_some()
                    && !LineWrapper::is_no_break_after(prev_ch)
                {
                    last_candidate_ix = Some(boundary);
                    last_candidate_x = x;
                }
            }

            if ch != ' ' && first_non_whitespace_ix.is_none() {
                first_non_whitespace_ix = Some(boundary);
            }

            let next_x = glyphs.peek().map_or(self.width, |(_, _, x)| *x);
            let width = next_x - last_boundary_x;

            // KaminIDE patch: пробелы в конце строки ВИСЯТ за краем — по CSS
            // они никогда не вызывают перенос. Без этого сохранённый пробел
            // уносил следующее слово на строку ниже на знак раньше.
            if ch == ' ' {
                trailing_space += next_x - x;
            } else {
                trailing_space = px(0.);
            }

            if width - trailing_space > wrap_width && boundary > last_boundary {
                // When used line_clamp, we should limit the number of lines.
                if let Some(max_lines) = max_lines
                    && boundaries.len() >= max_lines.saturating_sub(1)
                {
                    break;
                }

                if let Some(last_candidate_ix) = last_candidate_ix.take() {
                    last_boundary = last_candidate_ix;
                    last_boundary_x = last_candidate_x;
                } else {
                    last_boundary = boundary;
                    last_boundary_x = x;
                }
                boundaries.push(last_boundary);
            }
            prev_ch = ch;
        }

        boundaries
    }
}

/// A line of text that has been wrapped to fit a given width
#[derive(Default, Debug)]
pub struct WrappedLineLayout {
    /// The line layout, pre-wrapping.
    pub unwrapped_layout: Arc<LineLayout>,

    /// The boundaries at which the line was wrapped
    pub wrap_boundaries: SmallVec<[WrapBoundary; 1]>,

    /// The width of the line, if it was wrapped
    pub wrap_width: Option<Pixels>,
}

/// A boundary at which a line was wrapped
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct WrapBoundary {
    /// The index in the run just before the line was wrapped
    pub run_ix: usize,
    /// The index of the glyph just before the line was wrapped
    pub glyph_ix: usize,
}

impl WrappedLineLayout {
    /// The length of the underlying text, in utf8 bytes.
    #[allow(clippy::len_without_is_empty)]
    pub fn len(&self) -> usize {
        self.unwrapped_layout.len
    }

    /// The width of this line, in pixels, whether or not it was wrapped.
    pub fn width(&self) -> Pixels {
        self.wrap_width
            .unwrap_or(Pixels::MAX)
            .min(self.unwrapped_layout.width)
    }

    /// The size of the whole wrapped text, for the given line_height.
    /// can span multiple lines if there are multiple wrap boundaries.
    pub fn size(&self, line_height: Pixels) -> Size<Pixels> {
        Size {
            width: self.width(),
            height: line_height * (self.wrap_boundaries.len() + 1),
        }
    }

    /// The ascent of a line in this layout
    pub fn ascent(&self) -> Pixels {
        self.unwrapped_layout.ascent
    }

    /// The descent of a line in this layout
    pub fn descent(&self) -> Pixels {
        self.unwrapped_layout.descent
    }

    /// The wrap boundaries in this layout
    pub fn wrap_boundaries(&self) -> &[WrapBoundary] {
        &self.wrap_boundaries
    }

    /// The font size of this layout
    pub fn font_size(&self) -> Pixels {
        self.unwrapped_layout.font_size
    }

    /// The runs in this layout, sans wrapping
    pub fn runs(&self) -> &[ShapedRun] {
        &self.unwrapped_layout.runs
    }

    /// The index corresponding to a given position in this layout for the given line height.
    ///
    /// See also [`Self::closest_index_for_position`].
    pub fn index_for_position(
        &self,
        position: Point<Pixels>,
        line_height: Pixels,
    ) -> Result<usize, usize> {
        self._index_for_position(position, line_height, false)
    }

    /// The closest index to a given position in this layout for the given line height.
    ///
    /// Closest means the character boundary closest to the given position.
    ///
    /// See also [`LineLayout::closest_index_for_x`].
    pub fn closest_index_for_position(
        &self,
        position: Point<Pixels>,
        line_height: Pixels,
    ) -> Result<usize, usize> {
        self._index_for_position(position, line_height, true)
    }

    fn _index_for_position(
        &self,
        mut position: Point<Pixels>,
        line_height: Pixels,
        closest: bool,
    ) -> Result<usize, usize> {
        let wrapped_line_ix = (position.y / line_height) as usize;

        let wrapped_line_start_index;
        let wrapped_line_start_x;
        if wrapped_line_ix > 0 {
            let Some(line_start_boundary) = self.wrap_boundaries.get(wrapped_line_ix - 1) else {
                return Err(0);
            };
            let run = &self.unwrapped_layout.runs[line_start_boundary.run_ix];
            let glyph = &run.glyphs[line_start_boundary.glyph_ix];
            wrapped_line_start_index = glyph.index;
            wrapped_line_start_x = glyph.position.x;
        } else {
            wrapped_line_start_index = 0;
            wrapped_line_start_x = Pixels::ZERO;
        };

        let wrapped_line_end_index;
        let wrapped_line_end_x;
        if wrapped_line_ix < self.wrap_boundaries.len() {
            let next_wrap_boundary_ix = wrapped_line_ix;
            let next_wrap_boundary = self.wrap_boundaries[next_wrap_boundary_ix];
            let run = &self.unwrapped_layout.runs[next_wrap_boundary.run_ix];
            let glyph = &run.glyphs[next_wrap_boundary.glyph_ix];
            wrapped_line_end_index = glyph.index;
            wrapped_line_end_x = glyph.position.x;
        } else {
            wrapped_line_end_index = self.unwrapped_layout.len;
            wrapped_line_end_x = self.unwrapped_layout.width;
        };

        let mut position_in_unwrapped_line = position;
        position_in_unwrapped_line.x += wrapped_line_start_x;
        if position_in_unwrapped_line.x < wrapped_line_start_x {
            Err(wrapped_line_start_index)
        } else if position_in_unwrapped_line.x >= wrapped_line_end_x {
            Err(wrapped_line_end_index)
        } else {
            if closest {
                Ok(self
                    .unwrapped_layout
                    .closest_index_for_x(position_in_unwrapped_line.x))
            } else {
                // The shaper can place a trailing zero-width wrap boundary glyph slightly past
                // the line's width, so the row can extend past where `index_for_x` has glyphs.
                self.unwrapped_layout
                    .index_for_x(position_in_unwrapped_line.x)
                    .ok_or(wrapped_line_end_index)
            }
        }
    }

    /// Returns the pixel position for the given byte index.
    pub fn position_for_index(&self, index: usize, line_height: Pixels) -> Option<Point<Pixels>> {
        let mut line_start_ix = 0;
        let mut line_end_indices = self
            .wrap_boundaries
            .iter()
            .map(|wrap_boundary| {
                let run = &self.unwrapped_layout.runs[wrap_boundary.run_ix];
                let glyph = &run.glyphs[wrap_boundary.glyph_ix];
                glyph.index
            })
            .chain([self.len()])
            .enumerate();
        for (ix, line_end_ix) in line_end_indices {
            let line_y = ix as f32 * line_height;
            if index < line_start_ix {
                break;
            } else if index > line_end_ix {
                line_start_ix = line_end_ix;
                continue;
            } else {
                let line_start_x = self.unwrapped_layout.x_for_index(line_start_ix);
                let x = self.unwrapped_layout.x_for_index(index) - line_start_x;
                return Some(point(x, line_y));
            }
        }

        None
    }
}

pub(crate) struct LineLayoutCache {
    previous_frame: Mutex<FrameCache>,
    current_frame: RwLock<FrameCache>,
    platform_text_system: Arc<dyn PlatformTextSystem>,
    /// Advances when [`TextSystem::add_fonts`] successfully changes the font database.
    font_generation: Arc<AtomicUsize>,
    /// Records the generation represented by both frame caches.
    cached_font_generation: AtomicUsize,
    /// KaminIDE patch: prefix carried at identical indices by a whole-frame swap.
    preserved_prefix: Mutex<Option<LineLayoutIndex>>,
}

#[derive(Default)]
struct FrameCache {
    lines: FxHashMap<Arc<CacheKey>, Arc<LineLayout>>,
    wrapped_lines: FxHashMap<Arc<CacheKey>, Arc<WrappedLineLayout>>,
    used_lines: Vec<Arc<CacheKey>>,
    used_wrapped_lines: Vec<Arc<CacheKey>>,

    // Content-addressable caches keyed by caller-provided text hash + layout params.
    // These allow cache hits without materializing a contiguous `SharedString`.
    //
    // IMPORTANT: To support allocation-free lookups, we store these maps using a key type
    // (`HashedCacheKeyRef`) that can be computed without building a contiguous `&str`/`SharedString`.
    // On miss, we allocate once and store under an owned `HashedCacheKey`.
    lines_by_hash: FxHashMap<Arc<HashedCacheKey>, Arc<LineLayout>>,
    wrapped_lines_by_hash: FxHashMap<Arc<HashedCacheKey>, Arc<WrappedLineLayout>>,
    used_lines_by_hash: Vec<Arc<HashedCacheKey>>,
    used_wrapped_lines_by_hash: Vec<Arc<HashedCacheKey>>,
}

impl FrameCache {
    fn index(&self, font_generation: usize) -> LineLayoutIndex {
        LineLayoutIndex {
            font_generation,
            lines_index: self.used_lines.len(),
            wrapped_lines_index: self.used_wrapped_lines.len(),
            lines_by_hash_index: self.used_lines_by_hash.len(),
            wrapped_lines_by_hash_index: self.used_wrapped_lines_by_hash.len(),
        }
    }

    /// KaminIDE patch: nothing laid out in this frame yet.
    fn is_empty(&self) -> bool {
        self.lines.is_empty()
            && self.wrapped_lines.is_empty()
            && self.used_lines.is_empty()
            && self.used_wrapped_lines.is_empty()
            && self.lines_by_hash.is_empty()
            && self.wrapped_lines_by_hash.is_empty()
            && self.used_lines_by_hash.is_empty()
            && self.used_wrapped_lines_by_hash.is_empty()
    }

    /// KaminIDE patch: `range` starts this frame's uses, and the frame caches
    /// as many layouts as it used, so every cached layout is in a use. (Equal
    /// counts can still hide a layout cached without a use, after
    /// `truncate_layouts`, next to one used twice: a swap then keeps that
    /// layout one frame longer. The cache is keyed by every input of a
    /// layout, so that changes only what a later frame finds cached.)
    fn used_from_start(&self, range: &Range<LineLayoutIndex>) -> bool {
        let (start, end) = (&range.start, &range.end);
        start.lines_index == 0
            && start.wrapped_lines_index == 0
            && start.lines_by_hash_index == 0
            && start.wrapped_lines_by_hash_index == 0
            && end.lines_index <= self.used_lines.len()
            && end.wrapped_lines_index <= self.used_wrapped_lines.len()
            && end.lines_by_hash_index <= self.used_lines_by_hash.len()
            && end.wrapped_lines_by_hash_index <= self.used_wrapped_lines_by_hash.len()
            && self.lines.len() == self.used_lines.len()
            && self.wrapped_lines.len() == self.used_wrapped_lines.len()
            && self.lines_by_hash.len() == self.used_lines_by_hash.len()
            && self.wrapped_lines_by_hash.len() == self.used_wrapped_lines_by_hash.len()
    }
}

thread_local! {
    /// KaminIDE patch: see [`with_layouts_released`].
    static LAYOUTS_RELEASED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub(crate) fn layouts_released() -> bool {
    LAYOUTS_RELEASED.with(|released| released.get())
}

thread_local! {
    /// KaminIDE patch: see [`with_layouts_sealed`].
    static LAYOUTS_SEALED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn layouts_sealed() -> bool {
    LAYOUTS_SEALED.with(|sealed| sealed.get())
}

/// KaminIDE patch: run `f` with the frame caches sealed: a hit is handed out
/// where it is (a hit of the previous frame stays there), a miss is not
/// cached. For a layout pass between frames (`Window::with_layout_read`):
/// the caches neither grow nor lose the lines the next frame looks up.
pub(crate) fn with_layouts_sealed<R>(f: impl FnOnce() -> R) -> R {
    let outer = LAYOUTS_SEALED.with(|sealed| sealed.replace(true));
    let result = f();
    LAYOUTS_SEALED.with(|sealed| sealed.set(outer));
    result
}

/// KaminIDE patch: exchange the release scope with `released` (deferred
/// paint runs in the scope it was captured in, `PaintCtx`).
pub(crate) fn swap_layouts_released(released: &mut bool) {
    *released = LAYOUTS_RELEASED.with(|scope| scope.replace(*released));
}

/// KaminIDE patch: run `f` with the line layouts it looks up released from
/// the frame caches: a hit is handed out and dropped from the cache, a miss
/// is not cached. For paint that the next frames will not repeat (a host
/// that keeps a block's layout and stops painting it), so its shaped lines
/// do not outlive the paint by a frame.
pub(crate) fn with_layouts_released<R>(f: impl FnOnce() -> R) -> R {
    let outer = LAYOUTS_RELEASED.with(|released| released.replace(true));
    let result = f();
    LAYOUTS_RELEASED.with(|released| released.set(outer));
    result
}

#[derive(Clone, Default, PartialEq)]
pub(crate) struct LineLayoutIndex {
    font_generation: usize,
    lines_index: usize,
    wrapped_lines_index: usize,
    lines_by_hash_index: usize,
    wrapped_lines_by_hash_index: usize,
}

impl LineLayoutIndex {
    fn contains(&self, other: &Self) -> bool {
        self.font_generation == other.font_generation
            && self.pack()[1..].iter().zip(&other.pack()[1..]).all(|(end, at)| at <= end)
    }

    /// KaminIDE patch: this index in 32-bit words; retained ranges keep many.
    pub(crate) fn pack(&self) -> [u32; 5] {
        [
            self.font_generation,
            self.lines_index,
            self.wrapped_lines_index,
            self.lines_by_hash_index,
            self.wrapped_lines_by_hash_index,
        ]
        .map(crate::window::pack_index)
    }

    /// KaminIDE patch: the index `pack` gave.
    pub(crate) fn unpack(words: [u32; 5]) -> Self {
        let [font_generation, lines_index, wrapped_lines_index, lines_by_hash_index, wrapped_lines_by_hash_index] =
            words.map(|w| w as usize);
        Self {
            font_generation,
            lines_index,
            wrapped_lines_index,
            lines_by_hash_index,
            wrapped_lines_by_hash_index,
        }
    }
}

impl LineLayoutCache {
    pub fn new(
        platform_text_system: Arc<dyn PlatformTextSystem>,
        font_generation: Arc<AtomicUsize>,
    ) -> Self {
        let cached_font_generation = font_generation.load(Ordering::Acquire);
        Self {
            previous_frame: Mutex::default(),
            current_frame: RwLock::default(),
            platform_text_system,
            font_generation,
            cached_font_generation: AtomicUsize::new(cached_font_generation),
            preserved_prefix: Mutex::default(),
        }
    }

    pub fn layout_index(&self) -> LineLayoutIndex {
        let font_generation = self.clear_if_font_generation_changed();
        let frame = self.current_frame.read();
        frame.index(font_generation)
    }

    /// An earlier whole-frame copy kept these uses at their original slots.
    pub fn preserves_layout_prefix(&self, end: &LineLayoutIndex) -> bool {
        let generation = self.clear_if_font_generation_changed();
        end.font_generation == generation
            && self.preserved_prefix.lock().as_ref().is_some_and(|prefix| prefix.contains(end))
    }

    /// Returns whether the copied uses kept their original indices.
    pub fn reuse_layouts(&self, range: Range<LineLayoutIndex>) -> bool {
        let font_generation = self.clear_if_font_generation_changed();
        if range.start.font_generation != font_generation
            || range.end.font_generation != font_generation
        {
            return false;
        }
        let current_frame = &mut *self.current_frame.write();
        let previous_frame = &mut *self.previous_frame.lock();

        // KaminIDE patch: a subtree that replays the previous frame's layouts
        // from its first one, before this frame laid out anything (a retained
        // document replayed whole: its prepaint, then its paint), takes the
        // whole previous frame in the same order: a swap of the frames, O(1)
        // instead of two hash-map operations per line. Uses after `range`
        // come along at the same positions, so the replay that follows reuses
        // them in place; a frame that does not replay them only keeps them
        // cached one frame longer.
        if previous_frame.used_from_start(&range) && current_frame.is_empty() {
            std::mem::swap(current_frame, previous_frame);
            *self.preserved_prefix.lock() = Some(current_frame.index(font_generation));
            return true;
        }
        let preserved = self.preserved_prefix.lock().as_ref().is_some_and(|end| end.contains(&range.end));
        let same = preserved || (current_frame.index(font_generation) == range.start
            && previous_frame.index(font_generation).contains(&range.end));

        // KaminIDE patch: a range the swap above already brought into this
        // frame is past the previous frame's lists: nothing is left to reuse.
        if let Some(keys) = previous_frame
            .used_lines
            .get(range.start.lines_index..range.end.lines_index)
        {
            for key in keys {
                if let Some((key, line)) = previous_frame.lines.remove_entry(key) {
                    current_frame.lines.insert(key, line);
                }
                current_frame.used_lines.push(key.clone());
            }
        }

        if let Some(keys) = previous_frame
            .used_wrapped_lines
            .get(range.start.wrapped_lines_index..range.end.wrapped_lines_index)
        {
            for key in keys {
                if let Some((key, line)) = previous_frame.wrapped_lines.remove_entry(key) {
                    current_frame.wrapped_lines.insert(key, line);
                }
                current_frame.used_wrapped_lines.push(key.clone());
            }
        }

        if let Some(keys) = previous_frame
            .used_lines_by_hash
            .get(range.start.lines_by_hash_index..range.end.lines_by_hash_index)
        {
            for key in keys {
                if let Some((key, line)) = previous_frame.lines_by_hash.remove_entry(key) {
                    current_frame.lines_by_hash.insert(key, line);
                }
                current_frame.used_lines_by_hash.push(key.clone());
            }
        }

        if let Some(keys) = previous_frame
            .used_wrapped_lines_by_hash
            .get(range.start.wrapped_lines_by_hash_index..range.end.wrapped_lines_by_hash_index)
        {
            for key in keys {
                if let Some((key, line)) = previous_frame.wrapped_lines_by_hash.remove_entry(key) {
                    current_frame.wrapped_lines_by_hash.insert(key, line);
                }
                current_frame.used_wrapped_lines_by_hash.push(key.clone());
            }
        }
        same
    }

    pub fn truncate_layouts(&self, index: LineLayoutIndex) {
        let font_generation = self.clear_if_font_generation_changed();
        if index.font_generation != font_generation {
            return;
        }
        let mut current_frame = &mut *self.current_frame.write();
        *self.preserved_prefix.lock() = None;
        current_frame.used_lines.truncate(index.lines_index);
        current_frame
            .used_wrapped_lines
            .truncate(index.wrapped_lines_index);
        current_frame
            .used_lines_by_hash
            .truncate(index.lines_by_hash_index);
        current_frame
            .used_wrapped_lines_by_hash
            .truncate(index.wrapped_lines_by_hash_index);
    }

    /// KaminIDE patch: line layouts the frame caches hold (current and
    /// previous frame), for hosts that check a pass leaves them unchanged.
    pub fn cached_layouts(&self) -> usize {
        let current = self.current_frame.read();
        let previous = self.previous_frame.lock();
        [&*current, &*previous]
            .iter()
            .map(|f| f.lines.len() + f.wrapped_lines.len() + f.lines_by_hash.len() + f.wrapped_lines_by_hash.len())
            .sum()
    }

    pub fn finish_frame(&self) {
        let _font_generation = self.clear_if_font_generation_changed();
        let mut curr_frame = self.current_frame.write();
        *self.preserved_prefix.lock() = None;
        let mut prev_frame = self.previous_frame.lock();
        std::mem::swap(&mut *prev_frame, &mut *curr_frame);
        super::composed::PIECES.finish_frame();
        curr_frame.lines.clear();
        curr_frame.wrapped_lines.clear();
        curr_frame.used_lines.clear();
        curr_frame.used_wrapped_lines.clear();

        curr_frame.lines_by_hash.clear();
        curr_frame.wrapped_lines_by_hash.clear();
        curr_frame.used_lines_by_hash.clear();
        curr_frame.used_wrapped_lines_by_hash.clear();
    }

    /// KaminIDE patch: раскладка строки с переносом и трекингом (вместо
    /// upstream `layout_wrapped_line`). Трекинг применяется
    /// ТОЛЬКО когда переноса нет (`wrap_width.is_none()`): при переносе
    /// границы считает `compute_wrap_boundaries` по неучтённым ширинам, и
    /// строка порвалась бы не там. Все наши цели трекинга (заголовки секций,
    /// подписи табов, чипы) — однострочные `nowrap` (план 99).
    pub fn layout_wrapped_line_spaced<Text>(
        &self,
        text: Text,
        font_size: Pixels,
        runs: &[FontRun],
        wrap_width: Option<Pixels>,
        max_lines: Option<usize>,
        letter_spacing: Pixels,
    ) -> Arc<WrappedLineLayout>
    where
        Text: AsRef<str>,
        SharedString: From<Text>,
    {
        let letter_spacing = if wrap_width.is_some() {
            px(0.)
        } else {
            letter_spacing
        };
        // Text that does not wrap is the same under any limit.
        let max_lines = wrap_width.and(max_lines);
        let _font_generation = self.clear_if_font_generation_changed();
        let key = &CacheKeyRef {
            text: text.as_ref(),
            font_size,
            runs,
            wrap_width,
            force_width: None,
            letter_spacing,
            tabs: None,
            max_lines,
        } as &dyn AsCacheKeyRef;

        let current_frame = self.current_frame.upgradable_read();
        if let Some(layout) = current_frame.wrapped_lines.get(key) {
            let layout = layout.clone();
            if layouts_released() {
                RwLockUpgradableReadGuard::upgrade(current_frame).wrapped_lines.remove(key);
            }
            return layout;
        }

        if layouts_sealed()
            && let Some(layout) = self.previous_frame.lock().wrapped_lines.get(key)
        {
            return layout.clone();
        }
        let previous_frame_entry = self.previous_frame.lock().wrapped_lines.remove_entry(key);
        if let Some((key, layout)) = previous_frame_entry {
            if layouts_released() {
                return layout;
            }
            let mut current_frame = RwLockUpgradableReadGuard::upgrade(current_frame);
            current_frame
                .wrapped_lines
                .insert(key.clone(), layout.clone());
            current_frame.used_wrapped_lines.push(key);
            layout
        } else {
            drop(current_frame);
            let text = SharedString::from(text);
            let unwrapped_layout = self.layout_line_spaced::<&SharedString>(
                &text,
                font_size,
                runs,
                None,
                letter_spacing,
            );
            let wrap_boundaries = if let Some(wrap_width) = wrap_width {
                unwrapped_layout.compute_wrap_boundaries(text.as_ref(), wrap_width, max_lines)
            } else {
                SmallVec::new()
            };
            let layout = Arc::new(WrappedLineLayout {
                unwrapped_layout,
                wrap_boundaries,
                wrap_width,
            });
            if layouts_released() || layouts_sealed() {
                return layout;
            }
            let key = Arc::new(CacheKey {
                text,
                font_size,
                runs: SmallVec::from(runs),
                wrap_width,
                force_width: None,
                letter_spacing,
                tabs: None,
                max_lines,
            });

            let mut current_frame = self.current_frame.write();
            current_frame
                .wrapped_lines
                .insert(key.clone(), layout.clone());
            current_frame.used_wrapped_lines.push(key);

            layout
        }
    }

    pub fn layout_line<Text>(
        &self,
        text: Text,
        font_size: Pixels,
        runs: &[FontRun],
        force_width: Option<Pixels>,
    ) -> Arc<LineLayout>
    where
        Text: AsRef<str>,
        SharedString: From<Text>,
    {
        self.layout_line_spaced(text, font_size, runs, force_width, px(0.))
    }

    /// KaminIDE patch: то же, но с трекингом (`letter-spacing`). Отдельный
    /// метод, а не новый аргумент: `layout_line` зовут 24 раза по вендору,
    /// менять их все ради одного поля — лишний радиус (план 99).
    pub fn layout_line_spaced<Text>(
        &self,
        text: Text,
        font_size: Pixels,
        runs: &[FontRun],
        force_width: Option<Pixels>,
        letter_spacing: Pixels,
    ) -> Arc<LineLayout>
    where
        Text: AsRef<str>,
        SharedString: From<Text>,
    {
        self.layout_line_with(
            text,
            font_size,
            runs,
            None,
            force_width,
            letter_spacing,
            None,
            |text, platform| {
                let mut layout = platform.layout_line(text, font_size, runs);
                if let Some(force_width) = force_width {
                    apply_force_width_to_layout(&mut layout, force_width);
                }

                // KaminIDE patch: трекинг. CSS добавляет `letter-spacing` ПОСЛЕ
                // каждого символа, включая последний, поэтому ширина растёт на
                // `n × spacing`, а i-й глиф сдвигается на `i × spacing`. Правим
                // ровно там же, где сдвиг под `force_width`, — тогда хит-тест
                // (`index_for_x`) считает по тем же координатам и отдельной
                // правки не требует (план 99)
                if letter_spacing != px(0.) {
                    layout.width += track_glyphs(&mut layout.runs, text, 0, letter_spacing);
                }
                layout
            },
        )
    }

    /// KaminIDE patch: `layout_line_spaced` whose miss is laid out by `shape`
    /// (given the text and the platform shaper) and cached under the same key;
    /// `wrap_width` sets lines apart that are not shaped lines (`composed`).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_line_with<Text>(
        &self,
        text: Text,
        font_size: Pixels,
        runs: &[FontRun],
        wrap_width: Option<Pixels>,
        force_width: Option<Pixels>,
        letter_spacing: Pixels,
        tabs: Option<TabStops>,
        shape: impl FnOnce(&SharedString, &dyn PlatformTextSystem) -> LineLayout,
    ) -> Arc<LineLayout>
    where
        Text: AsRef<str>,
        SharedString: From<Text>,
    {
        let _font_generation = self.clear_if_font_generation_changed();
        let key = &CacheKeyRef {
            text: text.as_ref(),
            font_size,
            runs,
            wrap_width,
            force_width,
            letter_spacing,
            tabs,
            max_lines: None,
        } as &dyn AsCacheKeyRef;

        let current_frame = self.current_frame.upgradable_read();
        if let Some(layout) = current_frame.lines.get(key) {
            // KaminIDE patch (#76): счётчики кэша шейпинга.
            crate::frame_perf::CACHED_LINES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let layout = layout.clone();
            if layouts_released() {
                RwLockUpgradableReadGuard::upgrade(current_frame).lines.remove(key);
            }
            return layout;
        }

        if layouts_sealed()
            && let Some(layout) = self.previous_frame.lock().lines.get(key)
        {
            crate::frame_perf::CACHED_LINES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            return layout.clone();
        }
        let mut current_frame = RwLockUpgradableReadGuard::upgrade(current_frame);
        if let Some((key, layout)) = self.previous_frame.lock().lines.remove_entry(key) {
            crate::frame_perf::CACHED_LINES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if layouts_released() {
                return layout;
            }
            current_frame.lines.insert(key.clone(), layout.clone());
            current_frame.used_lines.push(key);
            layout
        } else {
            // KaminIDE patch (#76): промах кэша = реальный шейпинг.
            let shape_started = std::time::Instant::now();
            crate::frame_perf::SHAPED_LINES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let text = SharedString::from(text);
            let layout = shape(&text, &*self.platform_text_system);
            crate::frame_perf::SHAPE_US.fetch_add(
                shape_started.elapsed().as_micros() as u32,
                std::sync::atomic::Ordering::Relaxed,
            );

            if layouts_released() || layouts_sealed() {
                return Arc::new(layout);
            }
            let key = Arc::new(CacheKey {
                text,
                font_size,
                runs: SmallVec::from(runs),
                wrap_width,
                force_width,
                letter_spacing,
                tabs,
                max_lines: None,
            });
            let layout = Arc::new(layout);
            current_frame.lines.insert(key.clone(), layout.clone());
            current_frame.used_lines.push(key);
            layout
        }
    }

    /// Try to retrieve a previously-shaped line layout using a caller-provided content hash.
    ///
    /// This is a *non-allocating* cache probe: it does not materialize any text. If the layout
    /// is not already cached in either the current frame or previous frame, returns `None`.
    ///
    /// Contract (caller enforced):
    /// - Same `text_hash` implies identical text content (collision risk accepted by caller).
    /// - `text_len` should be the UTF-8 byte length of the text (helps reduce accidental collisions).
    pub fn try_layout_line_by_hash(
        &self,
        text_hash: u64,
        text_len: usize,
        font_size: Pixels,
        runs: &[FontRun],
        force_width: Option<Pixels>,
    ) -> Option<Arc<LineLayout>> {
        let _font_generation = self.clear_if_font_generation_changed();
        let key_ref = HashedCacheKeyRef {
            text_hash,
            text_len,
            font_size,
            runs,
            wrap_width: None,
            force_width,
        };

        let current_frame = self.current_frame.read();
        if let Some((_, layout)) = current_frame.lines_by_hash.iter().find(|(key, _)| {
            HashedCacheKeyRef {
                text_hash: key.text_hash,
                text_len: key.text_len,
                font_size: key.font_size,
                runs: key.runs.as_slice(),
                wrap_width: key.wrap_width,
                force_width: key.force_width,
            } == key_ref
        }) {
            return Some(layout.clone());
        }

        let previous_frame = self.previous_frame.lock();
        if let Some((_, layout)) = previous_frame.lines_by_hash.iter().find(|(key, _)| {
            HashedCacheKeyRef {
                text_hash: key.text_hash,
                text_len: key.text_len,
                font_size: key.font_size,
                runs: key.runs.as_slice(),
                wrap_width: key.wrap_width,
                force_width: key.force_width,
            } == key_ref
        }) {
            return Some(layout.clone());
        }

        None
    }

    /// Layout a line of text using a caller-provided content hash as the cache key.
    ///
    /// This enables cache hits without materializing a contiguous `SharedString` for `text`.
    /// If the cache misses, `materialize_text` is invoked to produce the `SharedString` for shaping.
    ///
    /// Contract (caller enforced):
    /// - Same `text_hash` implies identical text content (collision risk accepted by caller).
    /// - `text_len` should be the UTF-8 byte length of the text (helps reduce accidental collisions).
    pub fn layout_line_by_hash(
        &self,
        text_hash: u64,
        text_len: usize,
        font_size: Pixels,
        runs: &[FontRun],
        force_width: Option<Pixels>,
        materialize_text: impl FnOnce() -> SharedString,
    ) -> Arc<LineLayout> {
        let _font_generation = self.clear_if_font_generation_changed();
        let key_ref = HashedCacheKeyRef {
            text_hash,
            text_len,
            font_size,
            runs,
            wrap_width: None,
            force_width,
        };

        // Fast path: already cached (no allocation).
        let current_frame = self.current_frame.upgradable_read();
        if let Some((_, layout)) = current_frame.lines_by_hash.iter().find(|(key, _)| {
            HashedCacheKeyRef {
                text_hash: key.text_hash,
                text_len: key.text_len,
                font_size: key.font_size,
                runs: key.runs.as_slice(),
                wrap_width: key.wrap_width,
                force_width: key.force_width,
            } == key_ref
        }) {
            return layout.clone();
        }

        let mut current_frame = RwLockUpgradableReadGuard::upgrade(current_frame);

        // Try to reuse from previous frame without allocating; do a linear scan to find a matching key.
        // (We avoid `drain()` here because it would eagerly move all entries.)
        let mut previous_frame = self.previous_frame.lock();
        if let Some(existing_key) = previous_frame
            .used_lines_by_hash
            .iter()
            .find(|key| {
                HashedCacheKeyRef {
                    text_hash: key.text_hash,
                    text_len: key.text_len,
                    font_size: key.font_size,
                    runs: key.runs.as_slice(),
                    wrap_width: key.wrap_width,
                    force_width: key.force_width,
                } == key_ref
            })
            .cloned()
        {
            if layouts_sealed() {
                if let Some(layout) = previous_frame.lines_by_hash.get(&existing_key) {
                    return layout.clone();
                }
            } else if let Some((key, layout)) =
                previous_frame.lines_by_hash.remove_entry(&existing_key)
            {
                current_frame
                    .lines_by_hash
                    .insert(key.clone(), layout.clone());
                current_frame.used_lines_by_hash.push(key);
                return layout;
            }
        }

        let text = materialize_text();
        let mut layout = self
            .platform_text_system
            .layout_line(&text, font_size, runs);

        if let Some(force_width) = force_width {
            apply_force_width_to_layout(&mut layout, force_width);
        }
        if layouts_sealed() {
            return Arc::new(layout);
        }

        let key = Arc::new(HashedCacheKey {
            text_hash,
            text_len,
            font_size,
            runs: SmallVec::from(runs),
            wrap_width: None,
            force_width,
        });
        let layout = Arc::new(layout);
        current_frame
            .lines_by_hash
            .insert(key.clone(), layout.clone());
        current_frame.used_lines_by_hash.push(key);
        layout
    }

    fn clear_if_font_generation_changed(&self) -> usize {
        let font_generation = self.font_generation.load(Ordering::Acquire);
        if self.cached_font_generation.load(Ordering::Acquire) == font_generation {
            return font_generation;
        }

        let mut current_frame = self.current_frame.write();
        if self.cached_font_generation.load(Ordering::Acquire) == font_generation {
            return font_generation;
        }

        *current_frame = FrameCache::default();
        *self.preserved_prefix.lock() = None;
        *self.previous_frame.lock() = FrameCache::default();
        super::composed::PIECES.clear();
        self.cached_font_generation
            .store(font_generation, Ordering::Release);
        font_generation
    }
}

// Combining marks (e.g. Thai vowel signs, Arabic diacritics) are shaped by
// HarfBuzz at the same x position as their base character. The force-width
// loop must not advance the cell counter for these zero-advance glyphs,
// otherwise they get displaced into the next cell. We detect them by checking
// whether shaped x has advanced by at least half a cell beyond the last base.
fn apply_force_width_to_layout(layout: &mut LineLayout, force_width: Pixels) {
    let mut glyph_pos: usize = 0;
    // NEG_INFINITY ensures the first glyph is always classified as a base.
    let mut last_base_shaped_x = px(f32::NEG_INFINITY);
    let mut last_base_actual_x = px(0.);

    for run in layout.runs.iter_mut() {
        for glyph in run.glyphs.iter_mut() {
            let shaped_x = glyph.position.x;

            if shaped_x > last_base_shaped_x + force_width * 0.5 {
                let forced_x = glyph_pos * force_width;
                if (shaped_x - forced_x).abs() > px(1.) {
                    glyph.position.x = forced_x;
                }
                last_base_shaped_x = shaped_x;
                last_base_actual_x = glyph.position.x;
                glyph_pos += 1;
            } else {
                glyph.position.x = last_base_actual_x + (shaped_x - last_base_shaped_x);
            }
        }
    }
}

/// A run of text with a single font.
#[derive(Copy, Clone, Debug, Eq, PartialEq, Hash)]
#[expect(missing_docs)]
pub struct FontRun {
    /// Break ligatures at style boundaries (the normal GPUI text policy).
    /// Included in layout cache keys so browser shaping cannot reuse IDE layouts.
    pub break_ligatures: bool,
    pub len: usize,
    pub font_id: FontId,
    /// KaminIDE patch: свой кегль прогона.
    ///
    /// Кегль был один на всю строку, и кусок другого размера внутри абзаца
    /// собрать в общий текстовый блок было нельзя: разметка уходила в
    /// запасную ветку из отдельных слов, где строки наезжали друг на друга.
    /// Zero is a zero em size (CSS `font-size: 0`): the run has no ink and
    /// no advance, and the backend shapes it blank.
    pub font_size: Pixels,
}

trait AsCacheKeyRef {
    fn as_cache_key_ref(&self) -> CacheKeyRef<'_>;
}

#[derive(Clone, Debug, Eq)]
struct CacheKey {
    text: SharedString,
    font_size: Pixels,
    runs: SmallVec<[FontRun; 1]>,
    wrap_width: Option<Pixels>,
    force_width: Option<Pixels>,
    /// KaminIDE patch: трекинг (`letter-spacing`). В ключе ОБЯЗАТЕЛЕН — без
    /// него строка с другим трекингом придёт из кэша со старыми позициями.
    letter_spacing: Pixels,
    /// KaminIDE patch: stops the tabs of the line were moved to.
    tabs: Option<TabStops>,
    /// The line limit the breaks of wrapped text were counted under.
    max_lines: Option<usize>,
}

#[derive(Copy, Clone, PartialEq, Eq, Hash)]
struct CacheKeyRef<'a> {
    text: &'a str,
    font_size: Pixels,
    runs: &'a [FontRun],
    wrap_width: Option<Pixels>,
    force_width: Option<Pixels>,
    /// KaminIDE patch: см. `CacheKey::letter_spacing`.
    letter_spacing: Pixels,
    /// KaminIDE patch: stops the tabs of the line were moved to.
    tabs: Option<TabStops>,
    /// The line limit the breaks of wrapped text were counted under.
    max_lines: Option<usize>,
}

#[derive(Clone, Debug)]
struct HashedCacheKey {
    text_hash: u64,
    text_len: usize,
    font_size: Pixels,
    runs: SmallVec<[FontRun; 1]>,
    wrap_width: Option<Pixels>,
    force_width: Option<Pixels>,
}

#[derive(Copy, Clone)]
struct HashedCacheKeyRef<'a> {
    text_hash: u64,
    text_len: usize,
    font_size: Pixels,
    runs: &'a [FontRun],
    wrap_width: Option<Pixels>,
    force_width: Option<Pixels>,
}

impl PartialEq for dyn AsCacheKeyRef + '_ {
    fn eq(&self, other: &dyn AsCacheKeyRef) -> bool {
        self.as_cache_key_ref() == other.as_cache_key_ref()
    }
}

impl PartialEq for HashedCacheKey {
    fn eq(&self, other: &Self) -> bool {
        self.text_hash == other.text_hash
            && self.text_len == other.text_len
            && self.font_size == other.font_size
            && self.runs.as_slice() == other.runs.as_slice()
            && self.wrap_width == other.wrap_width
            && self.force_width == other.force_width
    }
}

impl Eq for HashedCacheKey {}

impl Hash for HashedCacheKey {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.text_hash.hash(state);
        self.text_len.hash(state);
        self.font_size.hash(state);
        self.runs.as_slice().hash(state);
        self.wrap_width.hash(state);
        self.force_width.hash(state);
    }
}

impl PartialEq for HashedCacheKeyRef<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.text_hash == other.text_hash
            && self.text_len == other.text_len
            && self.font_size == other.font_size
            && self.runs == other.runs
            && self.wrap_width == other.wrap_width
            && self.force_width == other.force_width
    }
}

impl Eq for HashedCacheKeyRef<'_> {}

impl Hash for HashedCacheKeyRef<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.text_hash.hash(state);
        self.text_len.hash(state);
        self.font_size.hash(state);
        self.runs.hash(state);
        self.wrap_width.hash(state);
        self.force_width.hash(state);
    }
}

impl Eq for dyn AsCacheKeyRef + '_ {}

impl Hash for dyn AsCacheKeyRef + '_ {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.as_cache_key_ref().hash(state)
    }
}

impl AsCacheKeyRef for CacheKey {
    fn as_cache_key_ref(&self) -> CacheKeyRef<'_> {
        CacheKeyRef {
            text: &self.text,
            font_size: self.font_size,
            runs: self.runs.as_slice(),
            wrap_width: self.wrap_width,
            force_width: self.force_width,
            letter_spacing: self.letter_spacing,
            tabs: self.tabs,
            max_lines: self.max_lines,
        }
    }
}

impl PartialEq for CacheKey {
    fn eq(&self, other: &Self) -> bool {
        self.as_cache_key_ref().eq(&other.as_cache_key_ref())
    }
}

impl Hash for CacheKey {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.as_cache_key_ref().hash(state);
    }
}

impl<'a> Borrow<dyn AsCacheKeyRef + 'a> for Arc<CacheKey> {
    fn borrow(&self) -> &(dyn AsCacheKeyRef + 'a) {
        self.as_ref() as &dyn AsCacheKeyRef
    }
}

impl AsCacheKeyRef for CacheKeyRef<'_> {
    fn as_cache_key_ref(&self) -> CacheKeyRef<'_> {
        *self
    }
}

/// KaminIDE patch: characters of cursive (joining) scripts, which take no
/// letter-spacing (css-text-3 §8.2.1).
fn cursive_script(c: char) -> bool {
    matches!(c as u32,
        0x0600..=0x08FF | 0x1800..=0x18AF
        | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF | 0x10D00..=0x10D3F)
}

/// KaminIDE patch: letter-spacing of a shaped line. CSS adds it AFTER each
/// character, the last one included, so glyph `i` moves by `i × spacing` and
/// the line grows by `n × spacing`; the shift is applied where `force_width`
/// shifts glyphs, so hit testing (`index_for_x`) reads the same coordinates.
/// `runs` are the glyphs of `text`, their indices offset by `index_base`.
/// Returns the growth of the line's width.
pub(crate) fn track_glyphs(
    runs: &mut [ShapedRun],
    text: &str,
    index_base: usize,
    letter_spacing: Pixels,
) -> Pixels {
    // KaminIDE patch: cursive scripts (Arabic, Syriac, N'Ko, Mongolian,
    // Hanifi Rohingya) take no tracking — it would break their joining
    // (css-text-3 §8.2.1 cursive tracking, `letter-spacing-cursive-001/002`);
    // other characters, even spaces between such words, keep it.
    let mut i = 0usize;
    let mut shift = px(0.);
    for run in runs.iter_mut() {
        for glyph in run.glyphs.iter_mut() {
            glyph.position.x += shift;
            let cursive = text
                .get(glyph.index - index_base..)
                .and_then(|t| t.chars().next())
                .is_some_and(cursive_script);
            if !cursive {
                shift += letter_spacing;
            }
            i += 1;
        }
    }
    // KaminIDE patch: знак без глифа. Набор выбрасывает «default ignorable»
    // (U+FEFF и родню) целиком, и трекинг на нём не даёт ширины ни одному
    // глифу. А для CSS такой знак — носитель ПРОДВИЖЕНИЯ: строчная коробка
    // держит им место под своё поле и отступ (§8.4). Ширину набора считаем по
    // знакам, раз глифов не осталось вовсе.
    if i == 0 {
        shift += letter_spacing * (text.chars().count() as f32);
    }
    shift
}

impl LineLayoutCache {
    /// KaminIDE patch: both frames' shaped lines for the engine bench's memory report
    /// (`crate::heap_report`); a layout shared by several keys counts once. Key contents
    /// are not walked.
    pub(crate) fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        use crate::heap_report::{counted, table, vec};
        let path = "text/line-layouts";
        let mut seen = std::collections::HashSet::new();
        let mut line = |sink: &mut crate::heap_report::HeapSink, layout: &Arc<LineLayout>| {
            if seen.insert(Arc::as_ptr(layout)) {
                counted(sink, path, Arc::as_ptr(layout));
                vec(sink, path, &layout.runs);
                for run in &layout.runs {
                    vec(sink, path, &run.glyphs);
                }
            }
        };
        let previous = self.previous_frame.lock();
        let current = self.current_frame.read();
        for frame in [&*previous, &*current] {
            table::<(Arc<CacheKey>, Arc<LineLayout>)>(sink, path, frame.lines.capacity());
            table::<(Arc<CacheKey>, Arc<WrappedLineLayout>)>(sink, path, frame.wrapped_lines.capacity());
            table::<(Arc<HashedCacheKey>, Arc<LineLayout>)>(sink, path, frame.lines_by_hash.capacity());
            table::<(Arc<HashedCacheKey>, Arc<WrappedLineLayout>)>(
                sink,
                path,
                frame.wrapped_lines_by_hash.capacity(),
            );
            vec(sink, path, &frame.used_lines);
            vec(sink, path, &frame.used_wrapped_lines);
            vec(sink, path, &frame.used_lines_by_hash);
            vec(sink, path, &frame.used_wrapped_lines_by_hash);
            for layout in frame.lines.values().chain(frame.lines_by_hash.values()) {
                line(sink, layout);
            }
            for wrapped in frame.wrapped_lines.values().chain(frame.wrapped_lines_by_hash.values()) {
                counted(sink, path, Arc::as_ptr(wrapped));
                line(sink, &wrapped.unwrapped_layout);
            }
        }
    }
}

#[cfg(test)]
mod reuse_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GlyphId;

    fn glyph_at(x: f32, index: usize) -> ShapedGlyph {
        ShapedGlyph {
            id: GlyphId(0),
            position: point(px(x), px(0.)),
            index,
            is_emoji: false,
        }
    }

    fn make_layout(glyphs: Vec<ShapedGlyph>) -> LineLayout {
        LineLayout {
            font_size: px(16.),
            width: px(100.),
            ascent: px(12.),
            descent: px(4.),
            runs: vec![ShapedRun {
                font_id: FontId(0),
                glyphs,
                font_size: px(16.),
            }],
            len: 0,
        }
    }

    fn glyph_x_positions(layout: &LineLayout) -> Vec<f32> {
        layout.runs[0]
            .glyphs
            .iter()
            .map(|g| f32::from(g.position.x))
            .collect()
    }

    #[test]
    fn test_force_width_latin_unchanged() {
        let cell_width = px(8.);
        let mut layout = make_layout(vec![glyph_at(0., 0), glyph_at(8., 1), glyph_at(16., 2)]);

        apply_force_width_to_layout(&mut layout, cell_width);

        let positions = glyph_x_positions(&layout);
        assert_eq!(positions, vec![0., 8., 16.]);
    }

    #[test]
    fn test_force_width_combining_marks_not_advanced() {
        let cell_width = px(8.);
        // Simulates Thai "กี" — base consonant at x=0, combining vowel also at x=0
        let mut layout = make_layout(vec![
            glyph_at(0., 0), // ก (base)
            glyph_at(0., 3), // ี (combining mark, same x)
        ]);

        apply_force_width_to_layout(&mut layout, cell_width);

        let positions = glyph_x_positions(&layout);
        assert_eq!(positions, vec![0., 0.]);
    }

    #[test]
    fn test_force_width_base_after_combining_mark() {
        let cell_width = px(8.);
        let mut layout = make_layout(vec![glyph_at(0., 0), glyph_at(0., 3), glyph_at(8., 6)]);

        apply_force_width_to_layout(&mut layout, cell_width);

        let positions = glyph_x_positions(&layout);
        assert_eq!(positions, vec![0., 0., 8.]);
    }

    #[test]
    fn test_force_width_multiple_combining_marks() {
        let cell_width = px(8.);
        // Simulates "ก้" — base + vowel + tone mark (two combining marks stacked)
        let mut layout = make_layout(vec![
            glyph_at(0., 0), // ก (base)
            glyph_at(0., 3), // vowel (combining)
            glyph_at(0., 6), // tone mark (combining)
            glyph_at(8., 9), // next base
        ]);

        apply_force_width_to_layout(&mut layout, cell_width);

        let positions = glyph_x_positions(&layout);
        assert_eq!(positions, vec![0., 0., 0., 8.]);
    }

    #[test]
    fn test_force_width_corrects_drifted_base_positions() {
        let cell_width = px(8.);
        // Font metrics don't perfectly match cell grid — glyphs drift >1px from cell boundary
        let mut layout = make_layout(vec![
            glyph_at(0.5, 0),  // within 1px tolerance, kept as-is
            glyph_at(10.2, 1), // >1px off from 8.0, corrected
            glyph_at(19.8, 2), // >1px off from 16.0, corrected
        ]);

        apply_force_width_to_layout(&mut layout, cell_width);

        let positions = glyph_x_positions(&layout);
        assert_eq!(positions, vec![0.5, 8., 16.]);
    }

    #[test]
    fn test_force_width_combining_mark_after_within_tolerance_base() {
        let cell_width = px(8.);
        // Base glyph is within 1px of grid so it keeps its shaped position.
        // The combining mark must align to the base's actual position, not the grid slot.
        let mut layout = make_layout(vec![glyph_at(0.5, 0), glyph_at(0.5, 3)]);

        apply_force_width_to_layout(&mut layout, cell_width);

        let positions = glyph_x_positions(&layout);
        assert_eq!(positions, vec![0.5, 0.5]);
    }

    #[test]
    fn test_wrap_cache_distinguishes_max_lines() {
        let text = "one two three four five six";
        let runs = [FontRun {
            len: text.len(),
            font_id: FontId(1),
            break_ligatures: false,
            font_size: px(14.),
        }];
        let cache = LineLayoutCache::new(Arc::new(crate::NoopTextSystem), Arc::default());

        let unclamped = cache.layout_wrapped_line_spaced(text, px(14.), &runs, Some(px(50.)), None, px(0.));
        assert!(unclamped.wrap_boundaries.len() > 1);

        let clamped = cache.layout_wrapped_line_spaced(text, px(14.), &runs, Some(px(50.)), Some(1), px(0.));
        assert!(clamped.wrap_boundaries.is_empty());
    }
}
