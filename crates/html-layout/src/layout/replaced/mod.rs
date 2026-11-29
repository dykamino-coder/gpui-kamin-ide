//! Замещаемые элементы (CSS 2.1 §10.3.2, css-images-3): картинки, `canvas`, `iframe`,
//! медиа и SVG-документы — их естественные размеры, пропорции, ограничения `min/max`,
//! измеряемый GPUI-элемент, положение в строке и содержимое замещаемой коробки.

pub mod canvas_grid;
pub mod iframe;
pub mod image;
pub(super) mod inline_replaced_position;
pub mod limits;
pub mod measured;
pub mod media;
pub mod natural;
pub use measured::{ControlMeasure, natural_control, natural_control_with};
pub mod replaced_content;
pub mod replaced_used_style;
pub mod svg_document_image;
pub(crate) mod svg_percentage_size;
pub mod svg_size;
