import { signal } from '@preact/signals'

// The same width is in RightSidebar.module.css.
const query = window.matchMedia('(min-width: 1101px)')

/** The users have a column of their own; in a narrower window they stand in the dashboard. */
export const usersInColumn = signal(query.matches)
query.addEventListener('change', () => {
  usersInColumn.value = query.matches
})
