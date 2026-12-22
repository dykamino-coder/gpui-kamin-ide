import type { ComponentProps, JSX } from 'preact'
import { CardTabBar } from '../../right-panel/CardTabBar'
import styles from './SectionTabs.module.css'

type Props = Omit<ComponentProps<typeof CardTabBar>, 'groupClass' | 'buttonClass'>

/** Apply the same wrapping, selection and focus styles across Customize pages. */
export function SectionTabs(props: Props): JSX.Element {
  return <CardTabBar {...props} groupClass={styles.tabs} buttonClass={styles.tab} />
}
