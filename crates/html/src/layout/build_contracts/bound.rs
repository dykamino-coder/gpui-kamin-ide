//! The build contract a layout context carries: unbound in a context made by
//! `Default` (the public `RenderOpts.cx` of hosts), bound to the render
//! orchestrator's operations by kamin-html at its entry points before any
//! box asks for children. Layout reads it as a [`ChildBuild`].

use super::ChildBuild;

/// The child-build operations of one build, or none yet.
#[derive(Clone, Copy, Default)]
pub(crate) struct BuildContract(Option<&'static ChildBuild>);

impl BuildContract {
    /// The contract of the operations `build`.
    pub(crate) const fn bound(build: &'static ChildBuild) -> Self {
        Self(Some(build))
    }

    /// Whether the operations are installed.
    pub(crate) fn is_bound(&self) -> bool {
        self.0.is_some()
    }
}

impl std::ops::Deref for BuildContract {
    type Target = ChildBuild;

    fn deref(&self) -> &ChildBuild {
        self.0
            .expect("layout asked for children before kamin-html bound the render contract")
    }
}
