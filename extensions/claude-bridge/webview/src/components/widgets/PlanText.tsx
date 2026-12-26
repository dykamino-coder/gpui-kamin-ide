import { renderMarkdown } from '../../utils/render-markdown'

/** The plan a card asks to approve, drawn as the chat draws text. */
export function PlanText({ plan }: { plan: string }) {
  return <div class="block-text widget-plan" dangerouslySetInnerHTML={{ __html: renderMarkdown(plan, { workspaceLinks: true }) }} />
}
