// The message that carries the answer to a question, or the decision about a
// plan, whose tool call had ended before the person answered. The host writes
// it; a view finds it to know that the call was answered after all.
const ASKED = 'You asked: '
const ANSWER = '\nMy answer: '
const PLAN = 'You proposed this plan:\n'

export const questionAnswerMessage = (questions: readonly string[], answer: string): string =>
  `${questions.map(question => ASKED + question).join('\n')}${ANSWER}${answer}`

export const planAnswerMessage = (plan: string, decision: string): string => `${PLAN}${plan}\n\n${decision}`

/** What such a message answers; undefined: it is another message. */
export function lateAnswerKind(message: string): 'question' | 'plan' | undefined {
  if (message.includes(ASKED) && message.includes(ANSWER)) return 'question'
  return message.includes(PLAN) ? 'plan' : undefined
}
