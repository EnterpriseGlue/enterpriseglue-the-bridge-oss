// Opt in only on display reads. Engine writes keep their existing wire contract.
export const variableViewOptions = {
  credentials: 'include',
  headers: { Prefer: 'java-object-view=fields' },
} as const

import { apiClient } from '../../../../shared/api/client.js'
import type { BinaryPreview } from '@enterpriseglue/shared/schemas/mission-control/java-preview.js'
import type { PreviewVariable } from '../../process-instance-detail/components/objectPreview.js'

export type LoadableBinary = BinaryPreview & {
  load?: (signal: AbortSignal) => Promise<PreviewVariable | null>
}

// Use the original first-party URL, never a URL supplied in a variable.
// Re-read through the same tenant, engine, scope, and permission checks.
// Keep the result local to the open viewer, outside the query cache.
export function bindBinaryReads<T>(url: string, response: T, execution = false): T {
  const values = (body: any) => execution ? body?.variables : body
  const rows = values(response)
  for (const [key, row] of Object.entries<PreviewVariable>(rows || {})) {
    const binary = row?.binaryPreview
    if (row?.valueRedacted || binary?.status !== 'deferred' || !binary.ref) continue
    const ref = binary.ref
    const id = (row as { id?: string }).id
    const load = async (signal: AbortSignal) => {
      const current = values(await apiClient.get<T>(url, undefined, {
        credentials: 'include', signal, cache: 'no-store',
        headers: { Prefer: `java-object-view=fields, java-object-ref=${ref}` },
      }))
      const entry = Array.isArray(current)
        ? current.find(item => item.id === id && item.binaryPreview?.ref === ref)
        : current?.[key]
      if (!entry || entry.valueRedacted || entry.binaryPreview?.ref !== ref) return null
      return entry as PreviewVariable
    }
    row.binaryPreview = { ...binary, load }
  }
  return response
}
