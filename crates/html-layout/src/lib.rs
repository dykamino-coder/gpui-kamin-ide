//! Layout and text of the HTML/CSS engine (the phase below `kamin-html`).
//!
//! Block, floats, tables, multicol, fragmentation, pages and positioning
//! (`layout`), paragraphs, fonts and vertical writing (`text`), and what layout
//! builds its GPUI elements from: the `hooks` adapter, the paint order
//! (`paint::coordinator`, `paint::continuation`), scroll and selection
//! primitives (`interactive`), and the document state it reads
//! (`document::state`, `document::boxes`, `document::viewport`).
//!
//! Layout asks the render orchestrator for children through the
//! `layout::build_contracts` contract (`BuildContract`); `kamin-html` binds it
//! at its entry points. Module paths are the former paths inside `kamin-html`:
//! the facade reexports these roots under the same names.

#![forbid(unsafe_code)]

// `#[test_pub]`: declarations open (`pub`) only for the facade tests
// (`engine-test-support`); the ordinary build keeps their own visibility.
#[macro_use]
extern crate kamin_test_pub;

/// `#[test_pub]` for a module in its own file, which a proc-macro attribute
/// cannot take (E0658): `pub` with `engine-test-support`, else its own visibility.
macro_rules! test_pub_mod {
    ($(#[$meta:meta])* $vis:vis mod $name:ident;) => {
        #[cfg(feature = "engine-test-support")]
        $(#[$meta])*
        pub mod $name;
        #[cfg(not(feature = "engine-test-support"))]
        $(#[$meta])*
        $vis mod $name;
    };
}

pub mod hooks;
pub mod layout;
pub mod paint_path;
pub mod text;

/// The lower parts of the document: phase state, box tree, viewport and
/// parsing without `Document`.
pub mod document {
    pub mod boxes;
    pub mod parsed;
    pub mod state;
    /// The full-page view's scroll owner (`DocState::root_scroll`); the view's
    /// preparation stays with the document in `kamin-html`.
    pub mod viewport {
        pub mod root_scroll;
        pub(crate) use root_scroll::RootScroll;
    }
}

/// The animation clock of a document (a `DocState` field).
pub mod animation {
    pub mod clock;
}

/// The scroll, selection and frame primitives layout builds.
pub mod interactive {
    pub(crate) mod drag;
    pub mod frame;
    pub mod hitbox;
    pub mod resizable;
    pub mod scroll_animation;
    pub mod scroll_area;
    pub mod scroll_box;
    pub mod scroll_extent;
    pub mod scroll_target;
    pub mod scrollbar_gutter;
    pub mod scrollbars;
    pub(crate) mod selection;
}

/// The paint order layout wraps its elements in.
pub mod paint {
    pub mod continuation;
    pub mod coordinator;
    pub mod raster;
    pub mod decorations {
        pub mod clone_hidden;
    }
}

// The roots of the lower phase under the same names as in `kamin-html`.
pub(crate) use kamin_font_facts::font_facts;
pub(crate) use kamin_style::{
    box_facts, budget, defaults, dom, resources, style, tolerance, values, work,
};
// The font-face admission of the test-only loader (`text::fonts::load_faces`).
#[cfg(any(test, feature = "engine-test-support"))]
pub(crate) use kamin_style::css_syntax;

/// The write points of the DevTools `why` journal (the protocol is `kamin_html::why`).
pub(crate) mod why {
    pub(crate) use kamin_style::journal::{
        Row, Work, cache_hit, cache_miss, enabled, geometry, note, rebuild,
    };
}
