//! The retained layout result of a box (L1): a slot on the box tree record.
//!
//! Layout fills it; the box tree only keeps the slot and frees it
//! with the box.

test_pub_mod! { mod fragments; }
pub mod capture;
mod ink;
pub mod pass;
pub mod physical;

pub(crate) use fragments::FragmentTarget;
pub use fragments::InlineFragments;
pub use ink::measured;

/// The layout result of one box between frames.
#[derive(Debug, Default)]
pub struct LayoutSlot {
    /// Fragments of the last fully accepted document pass.
    pub(crate) pass: Option<pass::PassFragments>,
    /// The line fragments of the inline boxes of the paragraphs this box
    /// contains, as the last frame that painted them placed them
    /// (`fragments`); `None` until a paragraph of the box is painted.
    pub inline: Option<Box<InlineFragments>>,
    /// The ink overflow of the paragraphs of this box that place no
    /// fragments, as the frame of `.0` (`Store::epoch`) painted them, device
    /// pixels (`ink`); `.1` is `None` when one of them is unknown. `None`
    /// until such a paragraph is painted.
    pub ink: Option<(u64, Option<gpui::Bounds<gpui::ScaledPixels>>)>,
}
