//! Used size and block-axis offset for an initial letter.

use super::{Computed, Len};

impl Computed {
    pub fn first_letter_box(&self) -> Self {
        let mut own = self.clone();
        own.reset_text_box.is_first_letter = true;
        own
    }

    pub fn sample_first_letter(&mut self, sample: Computed) {
        self.reset_text_box.first_letter_own = Some(Box::new(sample));
    }

    pub fn set_first_letter_frames(&mut self, frames: Vec<(f32, Computed)>) {
        self.reset_text_box.first_letter_frames = Some(std::rc::Rc::new(frames));
    }

    pub fn place_initial_letter(&mut self, block: &Computed, size: f32, height: f32, offset: f32) {
        let wm = block.wm();
        self.inh.font.font_size = Some(Len::Px(size));
        self.inh.font.line_height = Some(Len::Px(height));
        let layout = &mut self.reset_box_layout;
        layout.float = Some(if wm.rtl() { 1 } else { -1 });
        layout.height = Some(Len::Px(height));
        let edge = if !wm.vertical() {
            &mut layout.margin.top
        } else if wm.block_rl() {
            &mut layout.margin.right
        } else {
            &mut layout.margin.left
        };
        let margin = match *edge {
            Some(Len::Px(v)) => v,
            Some(Len::Em(v)) => v * size,
            _ => 0.0,
        };
        *edge = Some(Len::Px(margin + offset));
    }
}
