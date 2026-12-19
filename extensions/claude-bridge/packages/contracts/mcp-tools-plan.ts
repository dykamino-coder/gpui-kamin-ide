// The catalog loads before session I/O and plan approval are initialized.
export const GATEWAY_PLAN_TOOLS = [
  {
    name: 'EnterPlanMode',
    description: 'Enter read-only planning. Wait for native confirmation before proceeding.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ExitPlanMode',
    description:
      'Present the plan for explicit user approval. Write permission changes only after approval and native confirmation. A denied plan remains read-only.',
    inputSchema: {
      type: 'object',
      properties: { plan: { type: 'string', description: 'The complete plan for user review.' } },
      required: ['plan'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
]
