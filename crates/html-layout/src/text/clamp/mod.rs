//! Планирование line-clamp пробной раскладкой и применение в том же кадре.
mod host;
pub use host::{ClampFlow, ClampHost};
mod plan;
pub use plan::ClampInput;
#[test_pub]
pub(crate) use plan::ClampPlan;
mod measure;
pub(crate) use measure::{ClampMeasure, MeasuredClamp};
mod build;
pub mod geometry;
pub(crate) use build::ClampBuild;
mod deferred;
pub(crate) use deferred::DeferredClamp;
mod extent;
pub use crate::text::clamp::extent::{extend_clip, hidden_after_point, hide_box_after_point};
mod line_state;
mod probes;
pub use crate::text::clamp::line_state::BoxEnds;
pub(crate) use crate::text::clamp::line_state::ClampEntry;
pub use crate::text::clamp::line_state::clamp_context;
pub use crate::text::clamp::line_state::clamp_next_seq;
pub(crate) use crate::text::clamp::line_state::close_clamp_span;
pub use crate::text::clamp::line_state::{ClampSpan, open_clamp_span};
pub use crate::text::clamp::probes::clamp_empty_probe;
pub use crate::text::clamp::probes::clamp_probe;
