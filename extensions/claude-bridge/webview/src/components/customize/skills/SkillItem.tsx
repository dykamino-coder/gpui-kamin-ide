import { Choice } from '../../ui/Choices'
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
    <Choice class={styles.item} chosen={isActive} onClick={onClick}>
      <CatalogIcon name={skill.name} iconKey={skill.iconKey}
        pluginIconKey={skill.pluginIconKey} pluginName={skill.source.replace(/^plugin:/, '')} />
      <span class={styles.info}>
        <span class={styles.name}>/{skill.name}</span>
        <span class={styles.desc}>{skill.description}</span>
      </span>
    </Choice>
  )
}
