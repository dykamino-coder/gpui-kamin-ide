import type { JSX } from 'preact'
import type { SkillItem as SkillItemType } from '../../../signals/customize'
import { CatalogIcon } from '../shared/CatalogIcon'
import styles from './SkillItem.module.css'

interface Props {
  skill: SkillItemType
  isActive: boolean
  onClick: () => void
}

export function SkillItem({ skill, isActive, onClick }: Props): JSX.Element {
  return (
    <div
      class={`${styles.item} ${isActive ? styles.active : ''}`}
      onClick={onClick}
    >
      <CatalogIcon name={skill.name} iconKey={skill.iconKey}
        pluginIconKey={skill.pluginIconKey} pluginName={skill.source.replace(/^plugin:/, '')} />
      <div class={styles.info}>
        <div class={styles.name}>/{skill.name}</div>
        <div class={styles.desc}>{skill.description}</div>
      </div>
    </div>
  )
}
