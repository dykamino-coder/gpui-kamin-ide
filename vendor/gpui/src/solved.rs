//! KaminIDE patch: solved layouts as data (the HTML engine's document layout
//! kept and painted without laying out again, spd1 DESIGN-STRUCT step 1a).
//!
//! A window records (`SolvedMode::Record`): it lays out as always, and keeps
//! by identity what each layout node solved (its place in the parent and its
//! size) and what the frame's reads of it answered (content size, grid tracks,
//! flex lines, baselines, host memos), plus what measured leaves made for
//! their paint (`LeafOutputs`). A window serves (`SolvedMode::Serve`): every
//! layout request gets a stub instead of a Taffy node, compute requests solve
//! nothing and no measure function runs; geometry and answers come from the
//! record by identity. The absolute place and the device-pixel rounding stay
//! the frame's: scrolling and the placement of nested trees move them.
//!
//! Identity is where a request is made (`identity`), never its order: the
//! prototype that keyed geometry by request order (spd10, step 0) broke as
//! soon as a frame requested a tree the recording had not, and a frame that
//! skips far boxes requests fewer trees by design.

pub(crate) mod identity;
mod accepted;
pub use accepted::{AcceptedLayout, SolvedFragment};
mod heap;
mod record;
mod session;
mod work;

#[cfg(test)]
mod tests;

pub use identity::{document_layout_naming, LayoutFragmentIdentity, enter_layout_fragment_path, enter_layout_fragment, LayoutIdentity, enter_layout_identity, solved_layout_measure, with_layout_identity};
pub(crate) use identity::{Phase, enter_measure, enter_phase};
pub(crate) use record::{Read, SolvedNode};
pub use record::{LeafOutputs, OutputHeapReporter, SolvedLayout, SolvedMode};
pub(crate) use session::Session;
pub(crate) use work::{count, miss};
pub use work::{LayoutWork, layout_work, take_solved_misses};

pub(crate) mod frame {
    //! The frame bounds of naming, for `Window::draw`.
    pub(crate) use super::identity::{FrameNames, begin_frame, element, named, request};
    #[cfg(test)]
    pub(crate) use super::identity::{entered_len, on};
}
