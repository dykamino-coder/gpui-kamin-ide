//! Tests of the lower `kamin-layout` crate that build a full kamin-html
//! document or render (`Document`, `RenderOpts` through `render`, the bound
//! render contract); the `document` ones are in `document/lower_tests.rs`,
//! inside the module whose private fields they read. The lower crate cannot
//! name its facade, so they are facade tests; each file keeps its lower path
//! under `src/` (the same logical path for the source checks), and every
//! inline module below mirrors the lower module it tests (`use
//! crate::<module>::*` and the lower module's own imports stand for the old
//! `super::*`).

#[path = "layout"]
mod layout {
    mod float {
        mod band_flow {
            use crate::layout::float::band_flow::overflow::Plan;
            use crate::layout::float::band_flow::probe::{intrinsic_of, probe_of};
            use crate::layout::float::band_flow::*;
            use gpui::{AnyElement, App, IntoElement, LayoutId, Window, div, px};
            use std::{cell::Cell, rc::Rc};
            #[cfg(test)]
            #[cfg(feature = "work-counters")]
            mod stretch_tests;
            #[cfg(test)]
            mod tests;
            mod temporary {
                use crate::layout::float::band_flow::Probe;
                #[cfg(test)]
                mod tests;
            }
        }
        mod band_flow_host {
            use crate::layout::float::band_flow_host::*;
            mod single {
                use crate::dom::Node;
                use crate::layout::float::band_flow_host::single::*;
                use crate::layout::options::RenderOpts;
                use crate::style::computed::BoxStyle;
                use gpui::{AnyElement, IntoElement, Styled, px};
                #[cfg(test)]
                mod tests;
            }
        }
        mod band_nest {
            use crate::dom::{Element, Node};
            use crate::layout::float::band_nest::group::paint_group;
            use crate::layout::float::band_nest::*;
            use crate::layout::options::RenderOpts;
            use crate::style::computed::Computed;
            use crate::style::computed::writing_mode::WritingMode;
            use crate::style::values::value::Len;
            #[cfg(test)]
            mod tests;
        }
    }
    mod list {
        mod list_item {
            mod styled {
                use crate::dom::{Element, Node};
                use crate::layout::list::list_item::styled::*;
                use crate::layout::options::RenderOpts;
                use crate::style::computed::{BoxStyle, Computed};
                use gpui::div;
                #[cfg(test)]
                mod tests;
            }
        }
    }
    mod multicol {
        mod column_regrow {
            mod copies {
                use crate::layout::multicol::column_regrow::copies::*;
                #[cfg(test)]
                mod repeat_tests;
            }
            mod numeric {
                use crate::layout::multicol::column_regrow::ColumnStack;
                use crate::layout::multicol::column_regrow::numeric::model::Model;
                use crate::layout::multicol::column_regrow::numeric::*;
                #[cfg(test)]
                mod tests;
            }
            mod trial {
                use crate::layout::multicol::column_regrow::ColumnStack;
                #[cfg(test)]
                mod tests;
            }
        }
        mod column_stack {
            mod oof {
                mod source {
                    use crate::layout::fragment::plan::Plan;
                    use crate::layout::multicol::column_stack::ColumnStack;
                    #[cfg(test)]
                    mod tests;
                }
            }
        }
        mod deferred {
            use crate::dom::{Element, Node};
            use crate::layout::multicol::column_stack::ColumnStack;
            use crate::layout::multicol::deferred::*;
            use crate::layout::multicol::measure::laid;
            use crate::layout::options::RenderOpts;
            #[cfg(test)]
            mod balance_tests;
            #[cfg(test)]
            mod clip_tests;
            #[cfg(test)]
            #[cfg(feature = "work-counters")]
            mod measure_reuse_tests;
            #[cfg(test)]
            mod oof_tests;
            #[cfg(test)]
            mod static_oof_tests;
            #[cfg(test)]
            mod table_row_tests;
            #[cfg(test)]
            mod tests;
        }
        mod measure {
            mod children {
                use crate::dom::{Element, Node};
                use crate::layout::block::margins::fragment_margins as measured_margins;
                use crate::layout::multicol::measure::children::*;
                use crate::layout::multicol::measure::independent_kid;
                use crate::layout::options::RenderOpts;
                use crate::style::values::value::Len;
                use std::cell::RefCell;
                #[cfg(test)]
                mod tests;
            }
        }
        mod spanner {
            #[cfg(test)]
            #[cfg(feature = "work-counters")]
            mod element_tests;
        }
        mod stack_child {
            mod factory {
                use crate::dom::Element;
                use crate::layout::fragment::paginate::watch::Watched;
                use crate::layout::multicol::stack_child::factory::*;
                use crate::layout::options::RenderOpts;
                use crate::style::cascade::materialize::box_style;
                #[cfg(test)]
                mod tests;
            }
        }
        // One counted frame of a test document, shared by the counter tests.
        #[cfg(test)]
        #[cfg(feature = "work-counters")]
        mod work_frame;
    }
    mod page {
        mod page_stack {
            use crate::layout::page::page_stack::*;
            mod oof {
                use crate::layout::fragment::plan::{Completion, Plan};
                use crate::layout::page::page_stack::oof::*;
                use crate::layout::page::page_stack::{PageGeom, PageStack};
                #[cfg(test)]
                mod tests;
            }
        }
    }
    mod positioned {
        mod containing_block {
            mod metrics {
                mod fragmentation {
                    use crate::dom::Node;
                    use crate::layout::options::RenderOpts;
                    #[cfg(test)]
                    mod tests;
                }
                mod layout {
                    // Sibling tests call super::super::layout::collect as before.
                    use crate::dom::Node;
                    use crate::layout::options::RenderOpts;
                    pub(crate) use crate::layout::positioned::containing_block::metrics::layout::*;
                    use std::rc::Rc;
                    #[cfg(test)]
                    mod tests;
                }
                mod record {
                    use crate::layout::fragment::geometry::Node;
                    use crate::layout::options::RenderOpts;
                    use crate::layout::positioned::containing_block::metrics::Snapshot;
                    use crate::layout::positioned::containing_block::metrics::record::*;
                    use gpui::{App, Window, point, px, size};
                    use std::rc::Rc;
                    #[cfg(test)]
                    mod tests;
                }
            }
        }
    }
    mod retained {
        mod fragments {
            use crate::document::boxes::BoxTree;
            use crate::dom::BoxId;
            use crate::layout::retained::fragments::*;
            use crate::layout::reuse::Store;
            use gpui::{ScaledPixels, point, px, size};
            use std::cell::RefCell;
            #[cfg(test)]
            mod tests;
        }
    }
    mod reuse {
        mod replay {
            mod slot {
                use crate::layout::reuse::replay::slot::*;
                #[cfg(test)]
                mod tests;
            }
        }
    }
    mod table {
        mod build_rows {
            use crate::layout::table::build_rows::*;
            #[cfg(test)]
            mod tests;
        }
        mod columns {
            mod widths {
                use crate::layout::table::columns::widths::*;
                #[cfg(test)]
                mod tests;
            }
        }
    }
}
#[path = "text"]
mod text {
    mod paragraph {
        mod atom_fit {
            #[cfg(test)]
            mod check_tests;
        }
        mod measure {
            #[cfg(test)]
            mod tests;
        }
    }
}
