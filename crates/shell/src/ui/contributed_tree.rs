//! Тело contributed-вью с `TreeDataProvider` (TreeViewBody 1:1).
//! Дети тянутся лениво с хоста (`kamin:tree:getChildren`): корень при первом
//! показе, уровень узла — при первом раскрытии. Стили строк общие с
//! файловым деревом (`FileTreeView.module.css`).
//!
//! Drag-and-drop (`TreeDragAndDropController`) — на gpui-драге: строки
//! перетаскиваются, только когда вью зарегистрировала контроллер
//! (`kamin:tree:dnd`), хост получает `handleDrag`/`handleDrop`.

pub use crate::ui::ctree::model::TreeDragGhost;
use crate::ui::ctree::row::{TreeLook, line};
pub use crate::ui::ctree::types::{TreeMeta, TreeNodeDto, TreeViewState};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

pub(crate) const CHEVRON_DOWN: &str = "\u{eab4}";
pub(crate) const CHEVRON_RIGHT: &str = "\u{eab6}";
pub(crate) const CHECK: &str = "\u{eab2}";
pub(crate) const CIRCLE_OUTLINE: &str = "\u{eabc}";
pub(crate) const FOLDER: &str = "\u{ea83}";

/// `indentPx(depth) = depth*12 + 8`.
pub(crate) const INDENT_PX: f32 = 12.0;
pub(crate) const BASE_INDENT_PX: f32 = 8.0;

impl gpui::Render for TreeDragGhost {
    fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
        let p = kamin_theme::current_palette();
        div()
            .px(px(m::SPACE_2))
            .py(px(2.0))
            .rounded(px(m::RADIUS_XS))
            .bg(rgba(p.bg_surface))
            .text_size(px(m::FS_SM))
            .text_color(rgba(p.text_primary))
            .child(SharedString::from(self.label.clone()))
    }
}

/// Тело tree-вью: message-баннер + строки, из которых строятся только видимые.
pub fn tree_view_body(
    view: &str,
    st: &mut TreeViewState,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let lines = st.lines();
    let look = TreeLook {
        view: view.to_string(),
        selected: st.selected.clone(),
        dnd: st.dnd,
        tx: tx.clone(),
        p,
    };
    let mut root = div().flex_1().flex().flex_col().min_h(px(0.));
    if let Some(msg) = &st.meta.message {
        // инлайн-стиль оригинала: padding 4/8, fs-sm, opacity .75
        root = root.child(
            div()
                .px(px(m::SPACE_2))
                .py(px(m::SPACE_1))
                .text_size(px(m::FS_SM))
                .opacity(0.75)
                .child(SharedString::from(msg.clone())),
        );
    }
    let id = SharedString::from(format!("tvrows:{view}"));
    let list = gpui::uniform_list(id, lines.len(), move |range, _, _| {
        // Ширина тела вью прошлого кадра — бюджет усечения меток
        let width = crate::probe::registry::bounds_of(&look.view).map_or(240.0, |[_, _, w, _]| w);
        let build = |at: usize| line(&lines[at], &look, width);
        range.map(build).collect::<Vec<_>>()
    })
    .size_full()
    .pt(px(m::SPACE_1))
    .track_scroll(&st.scroll);
    root.child(
        // `.body`: flex 1, overflow auto, padding 4 6 8, fs-sm
        div()
            .relative()
            .flex_1()
            .min_h(px(0.))
            .text_size(px(m::FS_SM))
            .child(list)
            .vertical_scrollbar(&st.scroll),
    )
    .into_any_element()
}
