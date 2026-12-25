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
    #[cfg(test)]
    mod box_of_tests;
    #[cfg(test)]
    mod epochs_tests;
    #[cfg(test)]
    mod tests;
    mod finish {
        use crate::document::boxes::{
            BoxTree,
            inline::{InlineContent, ItemKind},
        };
        use crate::dom::{BoxId, Node};
        use crate::style::computed::{BoxStyle, Computed};
        use std::rc::Rc;
        #[cfg(test)]
        mod mixed_adapter_tests;
        #[cfg(test)]
        mod mixed_tests;
        #[cfg(test)]
        mod raw_text_tests;
        #[cfg(test)]
        mod tests;
    }
    mod flows {
        #[cfg(test)]
        mod tests;
    }
    mod inline {
        use crate::document::boxes::inline::*;
        use crate::style::computed::Display;
        #[cfg(test)]
        mod leaves;
        #[cfg(test)]
        mod tests;
    }
}
#[path = "state"]
mod state {
    use crate::document::state::*;
    #[cfg(test)]
    mod tests;
    mod font_facts {
        use crate::font_facts::{FontFactsProvider, FontRegistrySnapshot};
        use std::rc::Rc;
        #[cfg(test)]
        mod readers;
        #[cfg(test)]
        mod tests;
    }
}
