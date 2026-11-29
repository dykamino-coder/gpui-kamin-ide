//! Интерактивные элементы: прокрутка, изменение размера, липкие коробки.

pub use kamin_layout::interactive::frame;
pub use kamin_layout::interactive::resizable;
pub mod scroll;
pub use kamin_layout::interactive::scroll_animation;
pub use kamin_layout::interactive::scroll_area;
pub use kamin_layout::interactive::scroll_box;
pub(super) use kamin_layout::interactive::scroll_target;
pub(crate) use kamin_layout::interactive::scrollbars;
pub mod sticky;

pub(crate) use kamin_layout::interactive::scroll_extent;
pub(crate) use kamin_layout::interactive::scrollbar_gutter;

pub(crate) use kamin_layout::interactive::selection;

use kamin_layout::interactive::drag;
pub(crate) use kamin_layout::interactive::hitbox;
