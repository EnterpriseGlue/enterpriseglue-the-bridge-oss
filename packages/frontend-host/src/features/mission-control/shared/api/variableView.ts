// Opt in only on display reads. Engine writes keep their existing wire contract.
export const variableViewOptions = {
  credentials: 'include',
  headers: { Prefer: 'java-object-view=fields' },
} as const
