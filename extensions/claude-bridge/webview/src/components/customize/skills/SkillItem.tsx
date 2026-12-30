import { Choice } from '../../ui/Choices'
import type { JSX } from 'preact'
import type { SkillItem as SkillItemType } from '../../../signals/customize'
import styles from './SkillItem.module.css'

interface Props {
  skill: SkillItemType
  isActive: boolean
  onClick: () => void
}

export function SkillItem({ skill, isActive, onClick }: Props): JSX.Element {
  // Distinct icons so skills (magic wand) don't visually collide with plugin
  // commands (terminal). `project` = bundled skill, `user` = personal skill,
  // plugin-sourced skills fall through to the wand too.
  const icon = skill.source === 'project'
    ? 'fa-wand-magic-sparkles'
    : skill.source === 'user'
      ? 'fa-bolt'
      : 'fa-wand-magic-sparkles'

  return (
    <Choice class={styles.item} chosen={isActive} onClick={onClick}>
      <span class={styles.icon}><i class={`fas ${icon}`} /></span>
      <span class={styles.info}>
        <span class={styles.name}>/{skill.name}</span>
        <span class={styles.desc}>{skill.description}</span>
      </span>
    </Choice>
  )
}
