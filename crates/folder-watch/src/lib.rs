//! Tells what changed in a folder, inside a project of any size.
//!
//! Windows does not rename or delete a folder while a folder inside it is held
//! open, and a watch holds what it watches. So the watch lies on the project
//! itself, which stays free, and hears every file a build writes; most are
//! dropped after a comparison of names. No timer runs: an idle watch costs nothing.

mod filter;
#[cfg(windows)]
mod follow;
#[cfg(windows)]
mod names;
#[cfg(windows)]
mod reader;

pub use filter::{Filter, Wanted};
#[cfg(windows)]
pub use follow::{Thread, start};

/// What a watch tells.
#[derive(Clone)]
pub enum Event<'a> {
    /// Nothing can be missed from here on.
    Ready,
    Changed,
    /// The same with every path in the root and whether it `moved`: came, went or was renamed.
    Paths(Vec<(String, bool)>),
    /// The system dropped events: anything may have changed.
    Lost,
    /// The watch is over.
    Failed(&'a str),
}
