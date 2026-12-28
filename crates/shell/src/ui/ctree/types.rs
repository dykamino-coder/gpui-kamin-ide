//! Типы contributed-дерева: узел, метаданные, состояние вью, флаги.

use super::lines::TreeLine;
use serde_json::Value;
use std::collections::HashMap;
use std::rc::Rc;

// TreeItemCollapsibleState / TreeItemCheckboxState
pub const NONE: i64 = 0;
pub const EXPANDED: i64 = 2;
pub const CHECKED: i64 = 1;
pub const UNCHECKED: i64 = 0;
/// Узел от провайдера (`TreeNodeDto`).
#[derive(Clone, Debug)]
pub struct TreeNodeDto {
    pub handle: String,
    pub label: String,
    pub description: Option<String>,
    pub tooltip: Option<String>,
    pub codicon: Option<String>,
    pub resource_uri: Option<String>,
    pub collapsible: i64,
    pub checkbox: Option<i64>,
    pub checkbox_tooltip: Option<String>,
    pub command: Option<(String, Vec<Value>)>,
}
/// Мета вью от `createTreeView` (title/description/badge/message).
#[derive(Clone, Default, Debug)]
pub struct TreeMeta {
    pub title: Option<String>,
    pub description: Option<String>,
    pub message: Option<String>,
    pub badge: Option<(String, Option<String>)>,
}
/// Состояние одного tree-вью в RootView.
#[derive(Default)]
pub struct TreeViewState {
    pub meta: TreeMeta,
    /// Уровни: ключ — handle родителя, "" — корень. None-значение = грузится.
    pub(super) levels: HashMap<String, Option<Rc<[TreeNodeDto]>>>,
    pub(super) expanded: HashMap<String, bool>,
    pub selected: Option<String>,
    /// Вью зарегистрировала `TreeDragAndDropController` (`kamin:tree:dnd`).
    pub dnd: bool,
    /// Корень уже запрашивали. Отдельный флаг, а не «есть ли состояние»:
    /// состояние создаёт и широковещательная мета (`kamin:tree:meta`), и
    /// тогда первый показ вью пропускал запрос детей и висел на «Loading…».
    pub root_requested: bool,
    pub scroll: gpui::UniformListScrollHandle,
    /// The shown lines, until a level or an expansion changes.
    pub(super) lines: Option<Rc<[TreeLine]>>,
    /// Expanded nodes among them whose children nobody has asked for.
    pub(super) unasked: Vec<String>,
    /// Одноразовый `treeReveal`: handle узла, к которому надо проскроллить,
    /// как только он появится среди строк.
    pub(super) reveal: Option<String>,
}
