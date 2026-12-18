import type { Inventory, InventoryQuery } from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
import { inventory } from './controls'

export const windowSize = 100
const changed = () => Object.assign(new Error('Inventory changed'), {status:409})

// A filter applies to the engine, even when the first match is on a later page.
// Never mix job selections across different snapshots or engine receipts.
export async function collect(engineId:string, view:InventoryQuery['view'], batchId?:string, start=0, complete=true, signal?:AbortSignal) {
  const fetchPage = (offset:number) => inventory(engineId,view,{batchId,limit:windowSize,offset},signal)
  const first = await fetchPage(start)
  const rowsOf = (page:Inventory) => view==='failures' ? page.failures : page.rows
  const keyOf = (page:Inventory) => view==='tracking'
    ? page.rows.map(row=>row.trackingId || row.id)
    : rowsOf(page).map(row=>row.id)
  const seen = new Set(keyOf(first))
  let size = rowsOf(first).length
  if (seen.size!==size || size>first.total) throw changed()
  while (complete && start+size<first.total) {
    if (!size) throw changed()
    const next = await fetchPage(start+size)
    if (!rowsOf(next).length || next.total!==first.total || next.revision!==first.revision ||
        next.receipt?.id!==first.receipt?.id || next.receipt?.status!==first.receipt?.status) throw changed()
    for (const id of keyOf(next)) {
      if (seen.has(id)) throw changed()
      seen.add(id)
    }
    size += rowsOf(next).length
    if (start+size>first.total) throw changed()
    if (view==='failures') first.failures.push(...next.failures)
    else first.rows.push(...next.rows)
  }
  first.incomplete = start>0 || size<first.total
  return first
}
