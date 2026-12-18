import React, { useState } from 'react'
import { Checkbox, InlineLoading, InlineNotification, Modal, NumberInput, RadioButton, RadioButtonGroup, Stack, TextInput, Tile } from '@carbon/react'
import { ArrowRight } from '@carbon/icons-react'
import type { JobRow } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import type { Receipt } from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'
import { apiClient } from '../../../shared/api/client'

export const base = '/mission-control-api/job-management'
export const actions = {
  'Retry job': 'retry', 'Retry selection': 'retry', 'Retry failed jobs': 'definition-retry',
  'Edit due date': 'due-date', 'Recalculate due date': 'due-date', 'Execute now': 'execute',
  'Activate job': 'suspension', 'Suspend job': 'suspension', 'Suspend definition': 'definition-suspension',
  'Activate definition': 'definition-suspension', 'Set priority': 'priority', 'Clear override': 'priority',
} as const
export type Action = keyof typeof actions
export type Review = { action: Action; targets: JobRow[]; version?: boolean }
export type Feedback = { kind: 'success' | 'warning' | 'error'; title: string; detail: string }
export const date = (d: string | null) => d ? new Date(d).toLocaleString('en-GB', {
  timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
}) : 'No due date'
export const timer = (row: JobRow) => row.type.toLowerCase().includes('timer')
export const failed = (row: JobRow) => row.retries === 0 && !row.paused && row.revision && !row.blocked
export const state = (row: JobRow) => row.paused ? 'Suspended' : row.retries === 0 ? 'Failed' :
  row.failure ? 'Retry pending' : row.due ? 'Scheduled' : 'Active'
export const utc = (s: string) => new Date(s + 'Z').toISOString()
const plural = (n: number) => n + (n === 1 ? ' job' : ' jobs')

interface Props {
  engineId: string
  name: string
  review: Review
  close: () => void
  complete: (result: Feedback) => void
}

export function JobReview({ engineId, name, review, close, complete }: Props) {
  const { action, targets, version } = review
  const row = targets[0]
  const kind = actions[action]
  const retry = kind === 'retry' || kind === 'definition-retry'
  const edit = action === 'Edit due date'
  const calc = action === 'Recalculate due date'
  const priority = action === 'Set priority'
  const clear = action === 'Clear override'
  const suspend = action.startsWith('Suspend')
  const execute = kind === 'execute'
  const def = kind.startsWith('definition-') || kind === 'priority'
  const existing = def && !retry && !clear
  const futureOnly = priority && targets.every(target => target.futureOnlyPriority === true)
  const total = def ? targets.reduce((n, d) => n + ((retry ? d.exhausted : d.existing) ?? 0), 0) : targets.length
  const [reason, setReason] = useState('')
  const [include, setInclude] = useState(false)
  const [method, setMethod] = useState(calc ? 'creation' : 'keep')
  const [due, setDue] = useState(edit ? row.due?.slice(0,16) || '' : '')
  const mixedPriorities = priority && targets.some(target => target.priority !== row.priority)
  const [amount, setAmount] = useState<string | number>(priority ? mixedPriorities ? '' : row.priority ?? '' : 1)
  const [busy, setBusy] = useState(false)
  const mounted = React.useRef(true)
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const specify = edit || (retry && method === 'explicit')
  const numeric = retry || priority
  const invalid = numeric && (amount === '' || !Number.isSafeInteger(Number(amount)) || (retry && (Number(amount) < 1 || Number(amount) > 2147483647)))
  const validDate = !!due && Number.isFinite(Date.parse(due + 'Z'))
  const valid = !busy && (!priority || futureOnly || include) && !invalid && reason.trim() && (!specify || validDate)
  const priorPriority = mixedPriorities ? 'Mixed priorities' : row.priority == null ? 'Model default' : 'Priority ' + row.priority
  const before = priority || clear ? priorPriority : version ? targets.length + ' definitions' :
    retry ? plural(total) + ' with no retries' : edit || calc ? date(row.due) : def ? row.paused ? 'Suspended' : 'Active' : state(row)
  const next = priority ? invalid ? 'Enter a priority' : 'Priority ' + amount : clear ? 'Model default' : suspend ? 'Suspended' : execute ? 'Run immediately' :
    retry ? amount + (Number(amount) === 1 ? ' retry' : ' retries') + ' per job' :
    calc ? (method === 'creation' ? 'From creation time' : 'From now') : edit ? validDate ? date(utc(due)) : 'Choose a date' : 'Active'
  async function submit() {
    if (!valid) return
    setBusy(true)
    const details = retry ? { retries: Number(amount), ...(specify && { dueDate: utc(due) }) } :
      priority || clear ? { priority: clear ? null : Number(amount), includeJobs: include } :
      calc ? { creationDateBased: method === 'creation' } : edit ? { dueDate: utc(due), cascade: include } :
      execute ? {} : { suspended: suspend, ...(def && { includeJobs: include }) }
    const issues: string[] = []
    let accepted = 0
    let done = 0
    for (const target of targets) {
      if (!mounted.current) return
      try {
        const receipt = await apiClient.post<Receipt>(base + '/' + encodeURIComponent(target.id) + '/' + kind,
          { engineId, reason: reason.trim(), confirmed: true, revision: target.revision, ...details }, { credentials: 'include' })
        if (receipt.status === 'accepted') accepted++
        else if (receipt.status !== 'verified') {
          issues.push(target.id + ' · ' + receipt.status)
          if (receipt.status !== 'failed') break
        } else done++
      } catch {
        issues.push(target.id + ' · authorization, state or delivery changed')
        break
      }
    }
    if (!mounted.current) return
    const skipped = targets.slice(done + accepted + issues.length)
    complete(issues.length ? {
      kind: done + accepted ? 'warning' : 'error', title: done + accepted ? 'Partial update' : 'Change not confirmed',
      detail: [done + ' verified', accepted + ' accepted', ...issues, ...skipped.map(t => t.id + ' · not submitted'),
        'Check the refreshed engine state before retrying.'].join('. '),
    } : {
      kind: accepted ? 'warning' : 'success', title: action + (accepted ? ' · accepted' : ' · verified'),
      detail: retry || execute ? 'Check the job log for execution results.' : 'Review the refreshed values. Existing jobs may have run during this change.',
    })
  }
  return <Modal open size="md" modalLabel={name} modalHeading={action} modalAriaLabel={action + ' · ' + name}
    primaryButtonText={action} primaryButtonDisabled={!valid} secondaryButtonText="Cancel" danger={execute || suspend}
    onRequestClose={() => { if (!busy) close() }} onRequestSubmit={() => void submit()}>
    <Stack gap={5}>
      <div><h4>{version ? 'All definitions in ' + row.process : targets.length > 1 ? plural(total) + ' selected' : row.process}</h4>
        <p style={{ overflowWrap: 'anywhere' }}>{targets.map(t => t.activity + ' · ' + t.id).join(', ')}</p></div>
      {numeric && <NumberInput id="job-amount" label={retry ? 'Retries per failed job' : 'Priority override'} min={retry ? 1 : undefined}
        value={amount} allowEmpty onChange={(_, v) => setAmount(v.value)} invalid={amount !== '' && invalid} invalidText="Enter a valid whole number." />}
      {(retry || calc) && <RadioButtonGroup name="timing" legendText={calc ? 'Calculate the timer from' : 'Due date'}
        orientation="vertical" valueSelected={method} onChange={v => setMethod(String(v))}>
        <RadioButton id="job-keep" value={calc ? 'creation' : 'keep'} labelText={calc ? 'Creation time' + (row.created ? ' · ' + date(row.created) + ' UTC' : '') :
          !def && targets.length === 1 ? 'Keep previous date · ' + date(row.due) : 'Keep each job’s previous due date'} />
        <RadioButton id="job-new" value={calc ? 'now' : 'explicit'} labelText={calc ? 'Current time' : 'Set a new date and time'} />
      </RadioButtonGroup>}
      {specify && <TextInput id="job-due" labelText="New due date (UTC)" type="datetime-local" value={due} onChange={e => setDue(e.target.value)} />}
      {priority && !futureOnly && <InlineNotification title="Future-only priority unavailable" kind="warning" lowContrast hideCloseButton
        subtitle="This engine requires the priority extension to preserve existing jobs. You can still include existing jobs explicitly." />}
      {(existing || (edit && timer(row))) && <Checkbox id="job-include" checked={include}
        labelText={existing ? 'Include existing jobs (' + total + ')' : 'Shift subsequent occurrences if this timer repeats'}
        disabled={busy || (existing && !priority && !total)} onChange={(_, v) => setInclude(v.checked)} />}
      <Tile><p>Before{edit || calc ? ' (UTC)' : ''} · <strong>{before}</strong></p><ArrowRight/><p>After · <strong>{next}</strong></p></Tile>
      <p>{execute ? 'This runs synchronously and may repeat an external action, even before the due date.' :
        retry ? plural(total) + ' will be eligible when active and due. The executor may pick up overdue jobs immediately.' :
        clear ? 'Future jobs use the model priority. Existing priorities stay unchanged.' :
        priority && !include ? futureOnly ? 'Only new jobs receive this priority. Existing jobs keep their current priorities.' :
          'Include existing jobs to continue.' :
        priority ? 'This change covers ' + plural(total) + ' currently queued and any jobs created under the override.' :
        existing ? include ? plural(total) + ' and future jobs are in scope.' : 'Existing jobs stay unchanged.' :
        calc ? 'The engine calculates the due date from the deployed timer expression.' : 'Only this job is affected unless later occurrences are included.'}</p>
      {targets.length > 1 && <InlineNotification kind="info" lowContrast hideCloseButton title="Separate operations" subtitle="Some changes can succeed even if others fail." />}
      <TextInput id="job-reason" labelText="Reason for change (required)" value={reason} maxLength={300} onChange={e => setReason(e.target.value)} />
      {busy && <InlineLoading description="Submitting reviewed changes…" />}
    </Stack>
  </Modal>
}
