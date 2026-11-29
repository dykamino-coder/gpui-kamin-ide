//! Текст: руби, вертикальный текст, обрезка строк.

pub mod clamp;
pub mod content;
pub(crate) mod font_facts;
pub mod fonts;
pub mod inline;
pub mod line_trim;
pub mod metrics;
pub mod paragraph;
pub(crate) mod paragraph_state;
test_pub_mod! {
    pub(crate) mod raster;
}
pub mod ruby;
pub mod shadow_text;
pub mod text_box;
pub mod text_fonts;
pub mod vertical;
