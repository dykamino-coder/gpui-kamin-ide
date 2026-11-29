//! Tests of the lower `kamin-layout` document parts (`document::boxes`,
//! `document::state`) that build a full kamin-html `Document`. They sit inside
//! the facade's `document` module because they read its private fields;
//! each file keeps its lower path under `src/document/`, and every inline
//! module below mirrors the lower module it tests
//! (`use crate::<module>::*` and the lower module's own imports stand for the
//! old `super::*`).

#[path = "boxes"]
mod boxes {
    use crate::document::boxes::epochs::Epochs;
    use crate::document::boxes::source::Source;
    use crate::document::boxes::*;
    use crate::dom::{BoxId, Node};
    mod box_of_tests;
    mod epochs_tests;
    mod tests;
    mod finish {
        use crate::document::boxes::{
            BoxTree,
            inline::{InlineContent, ItemKind},
        };
        use crate::dom::{BoxId, Node};
        use crate::style::computed::{BoxStyle, Computed};
        use std::rc::Rc;
        mod mixed_adapter_tests;
        mod mixed_tests;
        mod raw_text_tests;
        mod tests;
    }
    mod flows {
        mod tests;
    }
    mod inline {
        use crate::document::boxes::inline::*;
        use crate::style::computed::Display;
        mod leaves;
        mod tests;
    }
}
#[path = "state"]
mod state {
    use crate::document::state::*;
    mod tests;
    mod font_facts {
        use crate::font_facts::{FontFactsProvider, FontRegistrySnapshot};
        use std::rc::Rc;
        mod readers;
        mod tests;
    }
}
