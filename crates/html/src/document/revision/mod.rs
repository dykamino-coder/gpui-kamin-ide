//! Транзакционная смена committed revision и постоянный исход отклонённого update.

mod adopt;
mod apply;
mod boxes;
mod build;
mod commit;
mod element_state;
mod kept;
mod layer_band;
mod layer_write;
mod media;
mod offscreen;
mod pointer_state;
pub(super) use layer_write::{at, parent_at};
mod mentions;
mod mutation;
mod no_layer;
mod paint_damage;
mod patch;
mod repaint;
mod restyle;
mod shape;
mod source_index;
#[cfg(test)]
mod tests;
mod text;

pub use apply::ApplyError;
pub use mutation::{Mutation, SourceNode};
pub use pointer_state::PointedElement;
pub(super) use repaint::Kept;

use super::{BuildReport, Document, DocumentFailure, RevisionStatus, base_url};
use kamin_style::journal::Work::{Build, Style};

impl Document {
    /// Ledger сохраняется при update и разделяется всеми views документа.
    pub fn budget(&self) -> crate::budget::DocumentBudget {
        self.revision_budget().document().clone()
    }

    /// Work текущей committed revision; subjobs используют тот же scope.
    pub fn revision_budget(&self) -> crate::budget::RevisionBudget {
        self.state
            .values
            .budget
            .borrow()
            .as_ref()
            .expect("Document owns an admitted revision")
            .clone()
    }

    /// Разобрать заново, только если разметка действительно изменилась.
    ///
    /// Для стриминга (текст дописывается по кусочку) это и есть главный
    /// рубеж: пока пришедший кусок не изменил разметку, дерево остаётся тем
    /// же, и кадр стоит ровно столько же, сколько нативный.
    pub fn update(&mut self, html: &str, theme_css: &str) -> Result<BuildReport, DocumentFailure> {
        let _source = crate::why::enabled().then(|| kamin_style::journal::source("markup"));
        let revision = self.budget().revision();
        revision.source(html, theme_css).map_err(|error| {
            let mut failure = DocumentFailure::new(super::FailureReason::Budget(error));
            failure.report.retained_revision = Some(self.key);
            self.last_failure = Some(failure);
            failure
        })?;
        let key = base_url::key(html, theme_css, self.base_url.as_ref());
        if key == self.key {
            if let Some(mut failure) = self.revision_budget().failure() {
                failure.report.revision = Some(self.key);
                return Err(failure);
            }
            self.last_failure = None;
            return Ok(BuildReport {
                revision: Some(key),
                retained_revision: Some(key),
                status: RevisionStatus::Unchanged,
                degradation: self.traversal_limit(),
            });
        }
        let record = |mut failure: DocumentFailure, this: &mut Self| {
            failure.report.retained_revision = Some(this.key);
            this.last_failure = Some(failure);
            failure
        };
        let source = match Self::admit_in(
            html,
            theme_css,
            self.base_url.as_ref(),
            self.xml,
            &revision,
            self.state.values.next_node_key(),
        ) {
            Ok(source) => source,
            Err(failure) => return Err(record(failure, self)),
        };
        // Та же форма: отличие — записи мутаций прежнего DOM, путь применения
        // общий с `apply`; иначе новая разметка собирается целиком.
        if let Some(old) = self.state.values.source_dom()
            && let Some(shape) = shape::compare(&old, &source.input.dom.document)
            && let Some(mut batch) = mutation::Batch::new(&shape.records())
        {
            #[cfg(feature = "engine-bench")]
            let started = crate::work::Clock::now();
            let invalidation = self.invalidation(&batch, theme_css);
            if let Some(plan) = self.plan(
                &mut batch,
                theme_css,
                Some(&shape.sheets),
                invalidation.as_ref(),
                &revision,
            ) {
                batch.write();
                self.commit(
                    plan,
                    source.key,
                    &revision,
                    #[cfg(feature = "engine-bench")]
                    super::BuildTimings {
                        parse: source.parse,
                        style: started.elapsed(),
                    },
                );
                return Ok(self.report());
            }
            #[cfg(feature = "engine-bench")]
            let parse = source.parse;
            drop(source);
            let why = (invalidation, "plan_refused");
            let report = self.rebuild(&mut batch, why, theme_css, key, revision)?;
            #[cfg(feature = "engine-bench")]
            {
                self.timings.parse = parse;
                self.timings.style = started.elapsed();
            }
            return Ok(report);
        }
        crate::paint_path::add(&crate::paint_path::REFUSED_SHAPE, 1);
        let media = self.state.media();
        let fonts = self.state.text.metrics.font_context();
        let state = super::state::DocState::continuing(media, &self.state);
        let mut candidate = match Self::try_source(
            source,
            theme_css,
            self.base_url.clone(),
            self.xml,
            state,
            &fonts,
            revision,
            None,
        ) {
            Ok(candidate) => candidate,
            Err((failure, _)) => {
                return Err(record(failure, self));
            }
        };
        crate::document::boxes::BoxTree::edit(&candidate.state.boxes)
            .replace(&candidate.nodes, &candidate.state.values);
        candidate.root_phases = self.root_phases.clone();
        *self = candidate;
        // DevTools `why`: markup of another shape is parsed, styled and built anew.
        if crate::why::enabled() {
            let n = self.state.values.traversal.elements().len() as u64;
            kamin_style::journal::rebuild(Style, 0, n, "shape", || format!("{n} elements"));
            kamin_style::journal::rebuild(Build, 0, n, "shape", || format!("{n} elements"));
        }
        Ok(self.report())
    }

    /// Последний исход; при отказе nodes/state/salt остаются прошлой revision.
    pub fn report(&self) -> BuildReport {
        self.last_failure().map_or(
            BuildReport {
                revision: Some(self.key),
                retained_revision: Some(self.key),
                // Отказ вложенного документа — штатный fallback своей области.
                status: if self.traversal_limit().is_some() || self.embedded_failure().is_some() {
                    RevisionStatus::Degraded
                } else {
                    RevisionStatus::Complete
                },
                degradation: self.traversal_limit(),
            },
            |failure| failure.report,
        )
    }

    /// Постоянный статус для хоста до следующего успешного обновления.
    pub fn last_failure(&self) -> Option<DocumentFailure> {
        self.last_failure.or_else(|| {
            self.revision_budget().failure().map(|mut failure| {
                failure.report.revision = Some(self.key);
                failure
            })
        })
    }

    /// Полное исходное дерево этой revision, независимо от глубины представления.
    pub fn source_dom(&self) -> markup5ever_rcdom::Handle {
        self.state
            .values
            .source_dom()
            .expect("Document retains its source DOM")
    }

    pub fn traversal_limit(&self) -> Option<super::TraversalLimit> {
        self.state
            .values
            .traversal_limit()
            .or_else(|| self.state.values.child_traversal_limit())
    }

    /// Терминальный исход вложенного документа, обнаруженный при построении кадра.
    pub fn embedded_failure(&self) -> Option<DocumentFailure> {
        self.state.values.embedded_failure()
    }
}

/// The controls a restyle of paint values does not reach (paint_damage::CONTROLS).
pub(super) fn paint_damage_controls() -> &'static [&'static str; 6] {
    &paint_damage::CONTROLS
}
