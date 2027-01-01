/** The last part of a path of either system. */
export const fileName = (path: string): string => path.replace(/^.*[/\\]/, '')
