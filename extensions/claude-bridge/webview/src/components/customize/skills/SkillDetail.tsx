import type { JSX } from 'preact'
import { useState, useEffect } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import type { SkillItem } from '../../../signals/customize'
import { prettifyPluginName } from '../../../utils/prettify-plugin-name'
import { SkillActions } from './SkillActions'
import { SkillContent } from './SkillContent'
import styles from './SkillDetail.module.css'

interface Props {
  skill: SkillItem
  onDeleted: () => void
  onChanged: () => void
}

export function SkillDetail({ skill, onDeleted, onChanged }: Props): JSX.Element {
  const bridge = useBridge()
  const [content, setContent] = useState<string | null>()

  useEffect(() => {
    let current = true
    setContent(undefined)
    void bridge.readSkill(skill.path).then(
      text => { if (current) setContent(text) },
      () => { if (current) setContent(null) },
    )
    return () => { current = false }
  }, [skill.path, bridge])

  const sourceBadge = skill.source === 'project'
    ? 'Project'
    : skill.source === 'user'
      ? (skill.from === 'claude' ? 'Claude Code' : 'User')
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

      <SkillActions
        path={skill.path}
        canDelete={skill.canDelete}
        onDeleted={onDeleted}
        foreign={skill.from === 'claude' && { enabled: skill.enabled !== false, onChanged, onCopied: onDeleted }}
      />

      {content === null && <p role="alert">Could not read this skill.</p>}
      {content && <SkillContent content={content} />}
    </div>
  )
}
