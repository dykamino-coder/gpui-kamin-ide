//! A cache for storing the results of layout computation

use crate::RequestedAxis;
use crate::geometry::Size;
use crate::style::AvailableSpace;
use crate::tree::{CollapsibleMarginSet, LayoutInput, LayoutOutput, RunMode, SizingMode};
use crate::util::sys::Vec;
use core::sync::atomic::{AtomicU16, Ordering};

/// The number of cache entries for each node in the tree
const CACHE_SIZE: usize = 9;

/// `f32::INFINITY` as a u32
const INFINITY_BITS: u32 = f32::INFINITY.to_bits();
/// `f32::NEG_INFINITY` as a u32
const NEG_INFINITY_BITS: u32 = f32::NEG_INFINITY.to_bits();

// The `CacheKey` encodes two f32s as a u64. We know that the f32s will always be
// non-negative, so we pack two extra bits encoding the `RequestedAxis` into the
// sign bits of the f32s. These constants help to encode and decode those bits.

/// The sign bit of the first f32
const SIGN_BIT_1: u64 = 1u64 << 63;
/// The sign bit of the second f32
const SIGN_BIT_2: u64 = 1u64 << 31;
/// Mask of both sign bits (used to compute NON_SIGN_BITS_MASK)
const BOTH_SIGN_BITS_MASK: u64 = SIGN_BIT_1 | SIGN_BIT_2;
/// Mask of excluding the sign bits (used when setting/getting the size excluding the packed bits)
const NON_SIGN_BITS_MASK: u64 = !BOTH_SIGN_BITS_MASK;

/// Mask which includes only the bits which encode the x-axis value that we can use to ignore the
/// y-axis value when comparing a cache key.
const X_AXIS_VALUE_MASK: u64 = (u32::MAX as u64) << 32;

/// Pack `Option<f32>` into `u32`
#[inline(always)]
fn option_cache_key(input: Option<f32>) -> u32 {
    match input {
        Some(value) => value.to_bits(),
        None => INFINITY_BITS,
    }
}

/// Pack `Size<Option<f32>>` into `u64`
#[inline(always)]
fn size_option_cache_key(input: Size<Option<f32>>) -> u64 {
    (option_cache_key(input.width) as u64) << 32 | option_cache_key(input.height) as u64
}

/// Pack `AvailableSpace` into `u32`
#[inline(always)]
fn available_space_cache_key(input: AvailableSpace) -> u32 {
    match input {
        AvailableSpace::Definite(value) => (-value).to_bits(),
        AvailableSpace::MinContent => NEG_INFINITY_BITS,
        AvailableSpace::MaxContent => INFINITY_BITS,
    }
}

/// Pack `Size<AvailableSpace>` into `u64`
#[inline(always)]
#[allow(dead_code)]
fn size_available_space_cache_key(input: Size<AvailableSpace>) -> u64 {
    (available_space_cache_key(input.width) as u64) << 32 | available_space_cache_key(input.height) as u64
}

/// Encodes combination of a `known_dimension` (Option<f32>) and `AvailableSpace` in
/// a single dimension into a cache key in a single dimension.
#[inline(always)]
fn mixed_cache_key(kd: Option<f32>, avs: AvailableSpace) -> u32 {
    kd.map(|kd| kd.to_bits()).unwrap_or_else(|| available_space_cache_key(avs))
}

/// Encodes combination of a `known_dimension` (Option<f32>) and `AvailableSpace` in
/// two dimensions into a cache key in a single dimension.
#[inline(always)]
fn size_mixed_cache_key(kd: Size<Option<f32>>, avs: Size<AvailableSpace>) -> u64 {
    (mixed_cache_key(kd.width, avs.width) as u64) << 32 | mixed_cache_key(kd.height, avs.height) as u64
}

/// Space-optimised cache key that packs bits into as small a size as possible
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CacheKey {
    /// The initial cached size of the node itself
    kd_available_space: u64,
    /// The initial cached size of the parent's node
    parent_size: u64,
    /// Whether each known dimension is definite. Normalized such that an axis
    /// without a known dimension is always `true`.
    known_dimensions_are_definite: Size<bool>,
    /// KaminIDE patch: the sizing mode and collapsible margins of the entry's input. Kept in
    /// the key's padding (the key stays 24 bytes), so entries of different modes live side by side.
    mode: CacheMode,
}

impl CacheKey {
    #[inline(always)]
    #[allow(dead_code)]
    /// Return the parent size with the extra bits that encode the requested axis masked out
    fn parent_size(&self) -> u64 {
        self.parent_size & NON_SIGN_BITS_MASK
    }

    /// Return the parent size with the extra bits that encode the requested axis masked out
    /// And the y-axis value masked out
    fn x_axis_parent_size(&self) -> u64 {
        self.parent_size & (X_AXIS_VALUE_MASK & NON_SIGN_BITS_MASK)
    }

    /// Return the bits that encode the requested axis
    fn requested_axis_bits(&self) -> u64 {
        self.parent_size & BOTH_SIGN_BITS_MASK
    }

    /// Whether a cached entry with this key contains a valid size for the axis requested by `other`.
    /// Sizes computed for a single axis may contain garbage values in the other axis, so an entry
    /// is only usable if it was computed for the same axis (or for both axes).
    fn size_is_valid_for(&self, other: &CacheKey) -> bool {
        let entry_axis = self.requested_axis_bits();
        entry_axis == BOTH_SIGN_BITS_MASK || entry_axis == other.requested_axis_bits()
    }

    /// KaminIDE patch: every field folded into one word (FNV-1a over the words).
    fn digest(&self) -> u64 {
        let definite = self.known_dimensions_are_definite;
        let flags = definite.width as u64 | (definite.height as u64) << 1 | (self.mode.0 as u64) << 2;
        [self.kd_available_space, self.parent_size, flags]
            .iter()
            .fold(0xcbf2_9ce4_8422_2325, |hash, word| (hash ^ word).wrapping_mul(0x0000_0100_0000_01b3))
    }
}

impl From<&LayoutInput> for CacheKey {
    fn from(input: &LayoutInput) -> Self {
        // Pack axis enum into spare bits in the known_dimensions and available_space values
        let extra_bits = match input.axis {
            RequestedAxis::Horizontal => SIGN_BIT_1,
            RequestedAxis::Vertical => SIGN_BIT_2,
            RequestedAxis::Both => SIGN_BIT_1 | SIGN_BIT_2,
        };

        Self {
            kd_available_space: size_mixed_cache_key(input.known_dimensions, input.available_space),
            parent_size: (size_option_cache_key(input.parent_size) & NON_SIGN_BITS_MASK) | extra_bits,
            known_dimensions_are_definite: input
                .known_dimensions_are_definite
                .zip_map(input.known_dimensions, |is_definite, kd| {
                    is_definite || kd.is_none()
                }),
            mode: CacheMode::from(input),
        }
    }
}

/// The layout inputs that affect a node's layout besides its sizes: the [`SizingMode`] and
/// whether each of the node's vertical margins is collapsible, packed into a `u8`.
///
/// KaminIDE patch: part of every entry's [`CacheKey`]. Upstream keeps one mode per cache and
/// drops all entries on a store of another mode, assuming a node is laid out in one mode per
/// pass. A node can be asked in both modes in one pass (a grid inside a flex item is measured
/// with `ContentSize` and with `InherentSize`), and then every query of the other mode missed:
/// the 300×16 table of `p07` ran its track sizing 25 times per frame for 10 distinct inputs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CacheMode(u8);

impl CacheMode {
    /// Set if the sizing mode is `SizingMode::InherentSize`
    const INHERENT_SIZE_BIT: u8 = 0b001;
    /// Set for a probe that ignores own min/max constraints.
    const INTRINSIC_SIZE_BIT: u8 = 0b1000;
    /// Set if the node's top margin is collapsible
    const COLLAPSIBLE_START_MARGIN_BIT: u8 = 0b010;
    /// Set if the node's bottom margin is collapsible
    const COLLAPSIBLE_END_MARGIN_BIT: u8 = 0b100;
}

impl From<&LayoutInput> for CacheMode {
    #[inline(always)]
    fn from(input: &LayoutInput) -> Self {
        let inherent_size = matches!(input.sizing_mode, SizingMode::InherentSize) as u8;
        let intrinsic_size = matches!(input.sizing_mode, SizingMode::IntrinsicSize) as u8;
        let collapsible = input.vertical_margins_are_collapsible;
        Self(
            (inherent_size * Self::INHERENT_SIZE_BIT)
                | (intrinsic_size * Self::INTRINSIC_SIZE_BIT)
                | (collapsible.start as u8 * Self::COLLAPSIBLE_START_MARGIN_BIT)
                | (collapsible.end as u8 * Self::COLLAPSIBLE_END_MARGIN_BIT),
        )
    }
}

/// Cached intermediate layout results
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct CacheEntry<T> {
    /// The key for the cache entry
    key: CacheKey,
    /// The cached size and baselines of the item
    content: T,
}

/// Size-only results retain the margin information required by their parent.
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(feature = "serde", derive(Serialize))]
struct Measurement {
    /// Border-box size of the measured node.
    size: Size<f32>,
    /// Collapsible margins at the block-start edge.
    top_margin: CollapsibleMarginSet,
    /// Collapsible margins at the block-end edge.
    bottom_margin: CollapsibleMarginSet,
    /// Whether the node collapses through (empty for margin collapsing).
    margins_can_collapse_through: bool,
}

impl Measurement {
    /// Captures the size and margin facts of a layout output.
    fn new(output: &LayoutOutput) -> Self {
        Self {
            size: output.size,
            top_margin: output.top_margin,
            bottom_margin: output.bottom_margin,
            margins_can_collapse_through: output.margins_can_collapse_through,
        }
    }

    /// Rebuilds a size-only layout output from the stored facts.
    fn output(&self) -> LayoutOutput {
        LayoutOutput {
            top_margin: self.top_margin,
            bottom_margin: self.bottom_margin,
            margins_can_collapse_through: self.margins_can_collapse_through,
            ..LayoutOutput::from_outer_size(self.size)
        }
    }
}

/// KaminIDE patch: the size-only measurements of one node, slot by slot. Slots past the end
/// are empty: the storage grows one slot at a time up to `CACHE_SIZE`.
type MeasureEntries = Vec<Option<CacheEntry<Measurement>>>;

/// A cache for caching the results of a sizing a Grid Item or Flexbox Item
#[derive(Debug)]
pub struct Cache {
    /// The cache entry for the node's final layout
    final_layout_entry: Option<CacheEntry<LayoutOutput>>,
    /// The cache entries for the node's preliminary size measurements.
    ///
    /// KaminIDE patch: allocated on the first measurement and grown by one slot per new
    /// measurement up to `CACHE_SIZE`. Nine slots inline were 576 of the 648 bytes of a cache;
    /// most nodes of a frame tree are never measured, and a measured node holds only its filled slots.
    measure_entries: MeasureEntries,
    /// Tracks which measure entries have been used since the eviction cursor last passed them.
    /// Atomic so that [`Cache::get`] can take `&self`. Each flag is only ever written with a
    /// plain (non read-modify-write) `Relaxed` store, so a racing write can at worst lose a hint.
    recently_used_entries: AtomicU16,
    /// The next measure entry to consider replacing
    next_measure_entry: u8,
    /// Tracks if all cache entries are empty
    is_empty: bool,
}

/// KaminIDE patch: heap blocks of the cache for the engine bench's memory report.
impl Cache {
    /// Address and requested bytes of the measure-entry buffer.
    pub(crate) fn heap_block(&self) -> (*const u8, usize) {
        let entries = &self.measure_entries;
        let bytes = entries.capacity() * core::mem::size_of::<Option<CacheEntry<Measurement>>>();
        (if bytes > 0 { entries.as_ptr().cast() } else { core::ptr::null() }, bytes)
    }
}

impl Clone for Cache {
    fn clone(&self) -> Self {
        Self {
            final_layout_entry: self.final_layout_entry.clone(),
            measure_entries: self.measure_entries.clone(),
            recently_used_entries: AtomicU16::new(self.recently_used_entries.load(Ordering::Relaxed)),
            next_measure_entry: self.next_measure_entry,
            is_empty: self.is_empty,
        }
    }
}

impl PartialEq for Cache {
    fn eq(&self, other: &Self) -> bool {
        self.final_layout_entry == other.final_layout_entry
            && self.measure_entries == other.measure_entries
            && self.recently_used_entries.load(Ordering::Relaxed) == other.recently_used_entries.load(Ordering::Relaxed)
            && self.next_measure_entry == other.next_measure_entry
            && self.is_empty == other.is_empty
    }
}

impl Default for Cache {
    fn default() -> Self {
        Self::new()
    }
}

impl Cache {
    /// The most recent full layout output, never an intrinsic size-only result.
    pub(crate) fn performed_layout_output(&self) -> Option<LayoutOutput> {
        self.final_layout_entry
            .as_ref()
            .map(|entry| entry.content.clone())
    }

    /// KaminIDE patch: a digest of the inputs of the most recent full layout (definite sizes,
    /// available space, parent size, sizing mode, margin collapsibility): equal digests of a
    /// box in two passes mean it was laid out with the same constraints. For the engine journal.
    pub(crate) fn performed_input_key(&self) -> Option<u64> {
        self.final_layout_entry.as_ref().map(|entry| entry.key.digest())
    }

    /// Create a new empty cache
    pub const fn new() -> Self {
        Self {
            final_layout_entry: None,
            measure_entries: Vec::new(),
            recently_used_entries: AtomicU16::new(0),
            next_measure_entry: 0,
            is_empty: true,
        }
    }

    /// Try to retrieve a cached result from the cache
    #[inline]
    pub fn get(&self, input: &LayoutInput) -> Option<LayoutOutput> {
        let key = CacheKey::from(input);
        match input.run_mode {
            RunMode::PerformLayout => self
                .final_layout_entry
                .as_ref()
                .filter(|entry| entry.key == key)
                .map(|e| e.content.clone()),
            RunMode::ComputeSize => {
                let slots = self.measure_entries.as_slice();
                for (index, entry) in slots.iter().enumerate() {
                    let Some(entry) = entry else { continue };
                    if entry.key.kd_available_space == key.kd_available_space
                        && entry.key.mode == key.mode
                        && entry.key.known_dimensions_are_definite == key.known_dimensions_are_definite
                        && (entry.key.x_axis_parent_size() == key.x_axis_parent_size())
                        && entry.key.size_is_valid_for(&key)
                    {
                        let used = self.recently_used_entries.load(Ordering::Relaxed);
                        self.recently_used_entries.store(used | 1 << index, Ordering::Relaxed);
                        return Some(entry.content.output());
                    }
                }

                None
            }
            RunMode::PerformHiddenLayout => None,
        }
    }

    /// Store a computed size in the cache
    pub fn store(&mut self, input: &LayoutInput, layout_output: LayoutOutput) {
        if input.run_mode == RunMode::PerformHiddenLayout {
            return;
        }
        let key = CacheKey::from(input);
        match input.run_mode {
            RunMode::PerformLayout => {
                self.is_empty = false;
                self.final_layout_entry = Some(CacheEntry { key, content: layout_output })
            }
            RunMode::ComputeSize => {
                self.is_empty = false;
                let entries = &mut self.measure_entries;
                if let Some(index) = entries.iter().position(|entry| entry.as_ref().is_some_and(|entry| entry.key == key)) {
                    entries[index].as_mut().unwrap().content = Measurement::new(&layout_output);
                    *self.recently_used_entries.get_mut() |= 1 << index;
                    return;
                }
                while *self.recently_used_entries.get_mut() & (1 << self.next_measure_entry) != 0 {
                    *self.recently_used_entries.get_mut() &= !(1 << self.next_measure_entry);
                    self.next_measure_entry += 1;
                    if self.next_measure_entry == CACHE_SIZE as u8 {
                        self.next_measure_entry = 0;
                    }
                }
                let entry_index = self.next_measure_entry as usize;
                if entry_index >= entries.len() {
                    entries.reserve_exact(entry_index + 1 - entries.len());
                    entries.resize(entry_index + 1, None);
                }
                entries[entry_index] = Some(CacheEntry { key, content: Measurement::new(&layout_output) });
                *self.recently_used_entries.get_mut() |= 1 << entry_index;
                self.next_measure_entry += 1;
                if self.next_measure_entry == CACHE_SIZE as u8 {
                    self.next_measure_entry = 0;
                }
            }
            RunMode::PerformHiddenLayout => {}
        }
    }

    /// Clear all cache entries and reports clear operation outcome ([`ClearState`])
    pub fn clear(&mut self) -> ClearState {
        if self.is_empty {
            return ClearState::AlreadyEmpty;
        }
        self.is_empty = true;
        self.final_layout_entry = None;
        // KaminIDE patch: a measured node keeps its entry storage for the next measurements.
        self.measure_entries.clear();
        *self.recently_used_entries.get_mut() = 0;
        self.next_measure_entry = 0;
        ClearState::Cleared
    }

    /// Returns true if all cache entries are None, else false
    pub fn is_empty(&self) -> bool {
        self.final_layout_entry.is_none() && !self.measure_slots().iter().any(|entry| entry.is_some())
    }

    /// KaminIDE patch: the measurement slots, empty before the first measurement.
    fn measure_slots(&self) -> &[Option<CacheEntry<Measurement>>] {
        self.measure_entries.as_slice()
    }
}

/// Clear operation outcome. See [`Cache::clear`]
pub enum ClearState {
    /// Cleared some values
    Cleared,
    /// Everything was already cleared
    AlreadyEmpty,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::Line;
    use crate::tree::SizingMode;

    fn input(width: f32) -> LayoutInput {
        LayoutInput {
            run_mode: RunMode::ComputeSize,
            sizing_mode: SizingMode::InherentSize,
            axis: RequestedAxis::Both,
            known_dimensions: Size { width: Some(width), height: None },
            known_dimensions_are_definite: Size { width: true, height: true },
            parent_size: Size::NONE,
            available_space: Size { width: AvailableSpace::MaxContent, height: AvailableSpace::MaxContent },
            vertical_margins_are_collapsible: Line::FALSE,
        }
    }

    fn output(width: f32) -> LayoutOutput {
        LayoutOutput::from_outer_size(Size { width, height: width })
    }

    #[test]
    fn measure_storage_is_allocated_by_the_first_measurement_and_kept_by_clear() {
        let mut cache = Cache::new();
        cache.store(&LayoutInput { run_mode: RunMode::PerformLayout, ..input(1.0) }, output(1.0));
        assert_eq!(cache.measure_entries.capacity(), 0);
        cache.store(&input(2.0), output(2.0));
        assert_eq!(cache.measure_slots().iter().flatten().count(), 1);
        let _ = cache.clear();
        assert!(cache.is_empty());
        assert!(cache.measure_entries.capacity() > 0);
        assert_eq!(cache.get(&input(2.0)), None);
        cache.store(&input(3.0), output(3.0));
        assert_eq!(cache.get(&input(3.0)), Some(output(3.0)));
    }

    #[test]
    fn recently_used_measure_entries_get_a_second_chance() {
        let mut cache = Cache::new();
        for width in 0..CACHE_SIZE {
            cache.store(&input(width as f32), output(width as f32));
        }
        cache.store(&input(CACHE_SIZE as f32), output(CACHE_SIZE as f32));

        assert_eq!(cache.get(&input(1.0)), Some(output(1.0)));
        cache.store(&input((CACHE_SIZE + 1) as f32), output((CACHE_SIZE + 1) as f32));

        assert_eq!(cache.get(&input(1.0)), Some(output(1.0)));
        assert_eq!(cache.get(&input(2.0)), None);
    }

    #[test]
    fn storing_an_existing_measurement_updates_it_in_place() {
        let mut cache = Cache::new();
        cache.store(&input(1.0), output(1.0));
        cache.store(&input(2.0), output(2.0));
        cache.store(&input(1.0), output(3.0));

        assert_eq!(cache.measure_slots().iter().flatten().count(), 2);
        assert_eq!(cache.get(&input(1.0)), Some(output(3.0)));
    }

    #[test]
    fn measurements_preserve_and_update_margin_collapse_metadata() {
        let mut cache = Cache::new();
        let mut through = output(1.0);
        through.margins_can_collapse_through = true;
        cache.store(&input(1.0), through.clone());
        assert_eq!(cache.get(&input(1.0)), Some(through));

        let mut carried = output(2.0);
        carried.top_margin = CollapsibleMarginSet::from_margin(10.0);
        carried.bottom_margin = CollapsibleMarginSet::from_margin(-4.0);
        cache.store(&input(2.0), carried.clone());
        assert_eq!(cache.get(&input(2.0)), Some(carried));
        cache.store(&input(1.0), output(3.0));
        assert_eq!(cache.get(&input(1.0)), Some(output(3.0)));
        assert_eq!(cache.measure_slots().iter().flatten().count(), 2);
    }

    #[test]
    fn retrieving_a_measurement_only_marks_its_slot_as_used() {
        let mut cache = Cache::new();
        cache.store(&input(1.0), output(1.0));
        cache.store(&input(2.0), output(2.0));
        cache.recently_used_entries = AtomicU16::new(0);
        let entries = cache.measure_entries.clone();

        assert_eq!(cache.get(&input(1.0)), Some(output(1.0)));
        assert_eq!(cache.measure_entries, entries);
        assert_ne!(cache.recently_used_entries.load(Ordering::Relaxed), 0);
    }

    fn perform_layout_input(width: f32, height: f32) -> LayoutInput {
        LayoutInput {
            run_mode: RunMode::PerformLayout,
            known_dimensions: Size { width: Some(width), height: Some(height) },
            parent_size: Size { width: Some(width), height: Some(height) },
            ..input(width)
        }
    }

    /// Inputs that differ from `input`/`perform_layout_input` only in their mode
    fn other_modes(input: LayoutInput) -> [LayoutInput; 4] {
        [
            LayoutInput { sizing_mode: SizingMode::ContentSize, ..input },
            LayoutInput { vertical_margins_are_collapsible: Line::TRUE, ..input },
            LayoutInput { vertical_margins_are_collapsible: Line { start: true, end: false }, ..input },
            LayoutInput { vertical_margins_are_collapsible: Line { start: false, end: true }, ..input },
        ]
    }

    #[test]
    fn cache_mode_distinguishes_every_combination_of_inputs() {
        let mut modes = [CacheMode(0); 8];
        for (index, mode) in modes.iter_mut().enumerate() {
            *mode = CacheMode::from(&LayoutInput {
                sizing_mode: if index & 1 == 0 { SizingMode::ContentSize } else { SizingMode::InherentSize },
                vertical_margins_are_collapsible: Line { start: index & 2 != 0, end: index & 4 != 0 },
                ..input(1.0)
            });
        }
        for (index, mode) in modes.iter().enumerate() {
            assert!(!modes[..index].contains(mode));
        }
    }

    #[test]
    fn retrieving_with_a_different_mode_misses_and_keeps_the_entries() {
        let mut cache = Cache::new();
        cache.store(&perform_layout_input(100.0, 50.0), output(1.0));
        cache.store(&input(1.0), output(2.0));

        for other in other_modes(perform_layout_input(100.0, 50.0)) {
            assert_eq!(cache.get(&other), None);
        }
        for other in other_modes(input(1.0)) {
            assert_eq!(cache.get(&other), None);
        }

        assert_eq!(cache.get(&perform_layout_input(100.0, 50.0)), Some(output(1.0)));
        assert_eq!(cache.get(&input(1.0)), Some(output(2.0)));
    }

    #[test]
    fn storing_with_a_different_mode_keeps_the_entries_of_other_modes() {
        for other in other_modes(input(1.0)) {
            let mut cache = Cache::new();
            cache.store(&perform_layout_input(100.0, 50.0), output(1.0));
            cache.store(&input(1.0), output(2.0));

            // The same sizes in another mode are another measurement
            cache.store(&other, output(3.0));
            assert_eq!(cache.get(&other), Some(output(3.0)));
            assert_eq!(cache.get(&input(1.0)), Some(output(2.0)));
            assert_eq!(cache.get(&perform_layout_input(100.0, 50.0)), Some(output(1.0)));
            assert_eq!(cache.measure_slots().iter().flatten().count(), 2);
        }

        for other in other_modes(perform_layout_input(100.0, 50.0)) {
            let mut cache = Cache::new();
            cache.store(&perform_layout_input(100.0, 50.0), output(1.0));
            cache.store(&input(1.0), output(2.0));

            // The final layout has one slot: the latest one stands
            cache.store(&other, output(3.0));
            assert_eq!(cache.get(&other), Some(output(3.0)));
            assert_eq!(cache.get(&perform_layout_input(100.0, 50.0)), None);
            assert_eq!(cache.get(&input(1.0)), Some(output(2.0)));
        }
    }

    #[test]
    fn hidden_layouts_do_not_affect_the_cache() {
        let mut cache = Cache::new();
        cache.store(&input(1.0), output(1.0));
        cache.store(&LayoutInput::HIDDEN, output(2.0));
        assert_eq!(cache.get(&input(1.0)), Some(output(1.0)));
    }

    #[test]
    fn the_mode_fits_in_the_padding_of_the_key() {
        assert_eq!(core::mem::size_of::<CacheKey>(), 24);
    }
}

#[cfg(test)]
mod kamin_cache_regressions {
    use super::*;
    use crate::style_helpers::TaffyMaxContent;

    #[test]
    fn min_content_measure_is_not_layout_at_its_returned_width() {
        let input = LayoutInput {
            run_mode: RunMode::ComputeSize,
            available_space: Size {
                width: AvailableSpace::MinContent,
                height: AvailableSpace::MaxContent,
            },
            ..LayoutInput::HIDDEN
        };
        let mut cache = Cache::new();
        cache.store(
            &input,
            LayoutOutput::from_outer_size(Size {
                width: 60.0,
                height: 110.0,
            }),
        );
        assert!(cache.get(&input).is_some());
        let constrained = LayoutInput {
            known_dimensions: Size {
                width: Some(60.0),
                height: None,
            },
            available_space: Size::MAX_CONTENT,
            ..input
        };
        assert!(cache.get(&constrained).is_none());
    }

    #[test]
    fn definite_and_content_derived_widths_have_distinct_cache_entries() {
        let definite = LayoutInput {
            run_mode: RunMode::ComputeSize,
            known_dimensions: Size {
                width: Some(40.0),
                height: None,
            },
            known_dimensions_are_definite: Size {
                width: true,
                height: true,
            },
            available_space: Size::MAX_CONTENT,
            ..LayoutInput::HIDDEN
        };
        let mut cache = Cache::new();
        cache.store(
            &definite,
            LayoutOutput::from_outer_size(Size {
                width: 40.0,
                height: 30.0,
            }),
        );
        assert!(cache.get(&definite).is_some());
        let content_derived = LayoutInput {
            known_dimensions_are_definite: Size {
                width: false,
                height: true,
            },
            ..definite
        };
        assert!(cache.get(&content_derived).is_none());
    }
}
