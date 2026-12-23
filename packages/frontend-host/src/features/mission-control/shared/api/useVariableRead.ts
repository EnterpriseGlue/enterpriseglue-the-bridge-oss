import { useQuery, useQueryClient } from '@tanstack/react-query'

// Runtime, historic collections and individual history use distinct grants.
// A failed refetch ordinarily leaves the last successful data in React Query.
// Clear it before propagating the error, including for other observers of this
// exact resource. A cancelled request must never clear a newer result.
export function useVariableRead<T>({ queryKey, enabled, queryFn }: {
  queryKey: readonly unknown[]
  enabled: boolean
  queryFn: (signal: AbortSignal) => Promise<T>
}) {
  const client = useQueryClient()
  const query = useQuery({
    // Detach the observer on close, even if a modal keeps its resource ID.
    queryKey: enabled ? queryKey : [...queryKey, 'inactive'],
    enabled,
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      try {
        // Let synchronous route remounts settle before starting transport.
        await Promise.resolve()
        signal.throwIfAborted()
        return await queryFn(signal)
      } catch (error) {
        if (!signal.aborted) client.setQueryData(queryKey, null)
        throw error
      }
    },
  })
  const current = enabled && !query.isError && query.isFetchedAfterMount
  return { ...query, data: current ? query.data ?? undefined : undefined }
}

export function variableReadMessage(error: unknown) {
  const status = (error as { status?: number } | null)?.status
  return status === 401 || status === 403
    ? 'You no longer have permission to view these variables.'
    : 'Unable to refresh these variables. Try again.'
}
