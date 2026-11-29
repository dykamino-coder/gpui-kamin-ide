//! Раскладка и текст движка HTML/CSS (нижняя фаза под `kamin-html`).
//!
//! Блок, флоаты, таблицы, многоколоночник, фрагментация, страницы,
//! позиционирование (`layout`), абзац, шрифты и вертикальное письмо (`text`),
//! а также то, из чего раскладка собирает элементы GPUI: адаптер `hooks`,
//! порядок краски (`paint::coordinator`, `paint::continuation`), примитивы
//! прокрутки и выделения (`interactive`), и состояние документа, которое она
//! читает (`document::state`, `document::boxes`, `document::viewport`).
//!
//! Потомков раскладка просит у оркестратора render через контракт
//! `layout::build_contracts` (`BuildContract`); его ставит `kamin-html` в своих
//! точках входа. Пути модулей совпадают с прежними путями внутри `kamin-html`:
//! фасад реэкспортирует эти корни под теми же именами.

#![forbid(unsafe_code)]

pub mod hooks;
pub mod layout;
pub mod paint_path;
pub mod text;

/// Нижние части документа: состояние фаз, дерево боксов, область просмотра и
/// разбор без `Document`.
pub mod document {
    pub mod boxes;
    pub mod parsed;
    pub mod state;
    /// The full-page view's scroll owner (`DocState::root_scroll`); the view's
    /// preparation stays with the document in `kamin-html`.
    pub mod viewport {
        pub mod root_scroll;
        pub use root_scroll::RootScroll;
    }
}

/// Часы анимаций документа (поле `DocState`).
pub mod animation {
    pub mod clock;
}

/// Примитивы прокрутки, выделения и рамок, которые строит раскладка.
pub mod interactive {
    pub mod drag;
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
    pub mod selection;
}

/// Порядок краски, в который раскладка оборачивает свои элементы.
pub mod paint {
    pub mod continuation;
    pub mod coordinator;
    pub mod raster;
    pub mod decorations {
        pub mod clone_hidden;
    }
}

// Корни нижней фазы под теми же именами, что в `kamin-html`.
pub(crate) use kamin_font_facts::font_facts;
pub(crate) use kamin_style::{
    box_facts, budget, css_syntax, defaults, dom, resources, style, tolerance, values, work,
};

/// Точки записи журнала DevTools `why` (сам протокол — `kamin_html::why`).
pub(crate) mod why {
    pub(crate) use kamin_style::journal::{enabled, note, note_at};
}
