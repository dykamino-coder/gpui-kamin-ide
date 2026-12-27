//! Host language providers use the full snapshots published by extension_documents.
use anyhow::{Result, anyhow};
use gpui::{App, Task, Window};
use gpui_component::input::{Rope, RopeExt};
use serde_json::{Value, json};

/// Провайдер hover/definition для ОДНОГО документа (свой на таб).
pub struct HostLsp {
    /// Абсолютный fsPath — ключ документа в mirror хоста.
    pub path: String,
}

impl HostLsp {
    pub fn new(path: &str) -> Self {
        Self { path: path.into() }
    }
}

fn dto_range(v: &Value) -> Option<lsp_types::Range> {
    Some(lsp_types::Range {
        start: lsp_types::Position {
            line: v.get("startLine")?.as_u64()? as u32,
            character: v.get("startChar")?.as_u64()? as u32,
        },
        end: lsp_types::Position {
            line: v.get("endLine")?.as_u64()? as u32,
            character: v.get("endChar")?.as_u64()? as u32,
        },
    })
}

impl gpui_component::input::HoverProvider for HostLsp {
    fn hover(
        &self,
        text: &Rope,
        offset: usize,
        _window: &mut Window,
        cx: &mut App,
    ) -> Task<Result<Option<lsp_types::Hover>>> {
        let pos = text.offset_to_position(offset);
        let uri = self.path.clone();
        cx.background_executor().spawn(async move {
            let Some(client) = crate::host_link::client() else {
                return Ok(None);
            };
            let v = client
                .request(
                    "kamin:lang:hover",
                    vec![json!(uri), json!(pos.line), json!(pos.character)],
                )
                .map_err(|e| anyhow!(e))?;
            // HoverDto[]: contents (markdown-строки) склеиваем; range первого
            let Some(arr) = v.as_array().filter(|a| !a.is_empty()) else {
                return Ok(None);
            };
            let mut parts: Vec<String> = Vec::new();
            let mut range = None;
            for dto in arr {
                if range.is_none() {
                    range = dto.get("range").and_then(dto_range);
                }
                if let Some(cs) = dto.get("contents").and_then(Value::as_array) {
                    parts.extend(cs.iter().filter_map(|c| c.as_str().map(str::to_string)));
                }
            }
            if parts.is_empty() {
                return Ok(None);
            }
            Ok(Some(lsp_types::Hover {
                contents: lsp_types::HoverContents::Markup(lsp_types::MarkupContent {
                    kind: lsp_types::MarkupKind::Markdown,
                    value: parts.join("\n\n"),
                }),
                range,
            }))
        })
    }
}

impl gpui_component::input::DefinitionProvider for HostLsp {
    fn definitions(
        &self,
        text: &Rope,
        offset: usize,
        _window: &mut Window,
        cx: &mut App,
    ) -> Task<Result<Vec<lsp_types::LocationLink>>> {
        let pos = text.offset_to_position(offset);
        let uri = self.path.clone();
        cx.background_executor().spawn(async move {
            let Some(client) = crate::host_link::client() else {
                return Ok(Vec::new());
            };
            let v = client
                .request(
                    "kamin:lang:definition",
                    vec![json!(uri), json!(pos.line), json!(pos.character)],
                )
                .map_err(|e| anyhow!(e))?;
            let mut out = Vec::new();
            if let Some(arr) = v.as_array() {
                for dto in arr {
                    // LocationDto: uri = fsPath ИЛИ file://-URL — оба в Uri
                    let Some(u) = dto.get("uri").and_then(Value::as_str) else {
                        continue;
                    };
                    let uri_str = if u.starts_with("file:") {
                        u.to_string()
                    } else {
                        // fsPath → file-URI (пробелы кодируем; остального в
                        // наших путях достаточно)
                        format!("file:///{}", u.replace('\\', "/").replace(' ', "%20"))
                    };
                    let Ok(target_uri) = uri_str.parse::<lsp_types::Uri>() else {
                        continue;
                    };
                    let Some(range) = dto.get("range").and_then(dto_range) else {
                        continue;
                    };
                    let sel = dto
                        .get("targetSelectionRange")
                        .and_then(dto_range)
                        .unwrap_or(range);
                    out.push(lsp_types::LocationLink {
                        origin_selection_range: None,
                        target_uri,
                        target_range: range,
                        target_selection_range: sel,
                    });
                }
            }
            Ok(out)
        })
    }
}
