import type { JSX } from 'preact'
import type { SkillItem } from '../../../signals/customize'
import { prettifyPluginName } from '../../../utils/prettify-plugin-name'
import { PanelError } from '../../ui/PanelError'
import { useFileText } from '../shared/useFileText'
import { SkillActions } from './SkillActions'
import { SkillContent } from './SkillContent'
import styles from './SkillDetail.module.css'

interface Props {
  skill: SkillItem
  onDeleted: () => void
}

export function SkillDetail({ skill, onDeleted }: Props): JSX.Element {
  const { text, failed, retry } = useFileText(skill.path)

  const sourceBadge = skill.source === 'project'
    ? 'Project'
    : skill.source === 'user'
      ? 'User'
      : prettifyPluginName(skill.source.replace('plugin:', ''))

  return (
    <div class={styles.container}>
      <div class={styles.header}>
        <h2>/{skill.name}</h2>
        <div class={styles.meta}>
          <span class={styles.badge}>{sourceBadge}</span>
          <span>{skill.fileName}</span>
        </div>
      </div>

      <p class={styles.description}>{skill.description}</p>

      <SkillActions path={skill.path} name={skill.name} onDeleted={skill.canDelete ? onDeleted : undefined} />

      {failed && <PanelError message={failed} onRetry={retry} kept />}
      {text && <SkillContent content={text} />}
    </div>
  )
}
