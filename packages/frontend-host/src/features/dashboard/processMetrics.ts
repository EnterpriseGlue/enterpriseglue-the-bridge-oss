import { ProcessOverviewSchema } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { apiClient } from '../../shared/api/client'

export const metricPageSize = 100
export const periods = [7, 30, 90] as const
export type Period = typeof periods[number]

export async function processMetrics(engineId: string, days: Period, signal: AbortSignal) {
  const data = ProcessOverviewSchema.parse(await apiClient.get('/mission-control-api/process-overview', { engineId, days }, { signal }))
  const { startedAfter, startedBefore, starts, active, incidents, suspended, completed, canceled, measured, averageMs } = data
  const total = active + incidents + suspended + completed + canceled
  const first = Date.parse(startedAfter)
  const width = { 7: 1, 30: 5, 90: 10 }[days] * 86_400_000
  if (Date.parse(startedBefore) - first !== days * 86_400_000 || width * starts.length !== days * 86_400_000 ||
    total !== starts.reduce((sum, n) => sum + n, 0) || measured > completed || (averageMs === null) !== (measured === 0)) {
    throw new Error('Inconsistent process overview')
  }
  const buckets = starts.map((count, index) => ({
    count, startedAfter: new Date(first + width * index).toISOString(),
    // Instance filters include both endpoints. Do not count a boundary twice.
    startedBefore: index === starts.length - 1 ? startedBefore : new Date(first + width * (index + 1) - 1).toISOString(),
  }))
  return { ...data, total, buckets, range: { engineId, startedAfter, startedBefore } }
}
