import React, { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '@carbon/react'
import { ChevronDown, ChevronRight, Code, Copy, DataTable, Information, Locked, Search, WarningAlt } from '@carbon/icons-react'
import { fieldRows, isPartial, objectPreview, omissionLabels, shortType, summary, type Preview, type PreviewVariable } from './objectPreview'
import styles from '../styles/ObjectViewer.module.css'

type Scope = 'Global' | 'Local' | 'History'

export function VariableValue({ variable, name, scope, restricted, fallback }: {
  variable: PreviewVariable
  name: string
  scope: Scope
  restricted?: boolean
  fallback: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  if (restricted || variable.valueRedacted) return <>Restricted</>
  if (variable.binaryPreview) return <BinaryValue key={variable.binaryPreview.ref} binary={variable.binaryPreview} name={name} scope={scope} />
  const preview = objectPreview(variable)
  if (!preview) return <>{fallback}</>
  const partial = isPartial(variable)
  const label = preview.problem ? 'Why?' : partial ? 'View partial object' : preview.java ? 'View object' : 'View JSON'
  return <>
    {preview.problem && 'Preview unavailable · '}
    <button className={styles.link} type="button" onClick={() => setOpen(true)} aria-label={`${label} ${name}`}>
      {partial && <WarningAlt size={16} aria-hidden="true" />}
      {!partial && !preview.problem && <span aria-hidden="true" className={styles.braces}>{'{}'}</span>}{label}
    </button>
    {open && createPortal(
      <ObjectViewer key={partial ? "partial" : "full"} name={name} scope={scope} preview={preview} close={() => setOpen(false)} />,
      document.body,
    )}
  </>
}

function ObjectViewer({ preview, name, scope, close }: {
  preview: Preview; name: string; scope: Scope; close: () => void
}) {
  const { java, metadata, problem, value, format } = preview
  const omissions = metadata?.omitted || []
  const partial = omissions.length > 0
  const array = Array.isArray(value)
  const title = array ? 'Items' : value && typeof value === 'object' ? 'Fields' : 'Value'
  const [view, setView] = useState(title)
  const [search, setSearch] = useState('')
  const [all, setAll] = useState(partial)
  const [exceptions, setExceptions] = useState(new Set<string>())
  const [limit, setLimit] = useState(200)
  const [copy, setCopy] = useState('Copy JSON')
  const rows = useMemo(() => problem ? [] : fieldRows(preview, search, exceptions, all),
    [preview, search, exceptions, all, problem])
  const json = !partial && view === 'JSON' ? JSON.stringify(value, null, 2) : ''
  const source = scope === 'History' ? 'History' : scope + ' variable'
  const origin = shortType(metadata?.className) || (java ? 'Java object' : 'JSON')
  const showTypes = !!metadata?.fields.length || (title === 'Value' && !!metadata?.className)
  const hasChildren = rows.some(row => row.children)
  const toggleAll = (open: boolean) => { setAll(open); setExceptions(new Set()); setLimit(200) }
  const toggle = (id: string) => {
    const next = new Set(exceptions)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setExceptions(next)
  }
  return (
    <Modal open passiveModal size="lg" className={styles.viewer} onRequestClose={close}
      modalHeading={<span className={styles.heading}>
        <span aria-hidden="true" className={styles.icon}>{'{}'}</span>
        <span className={styles.title}>{name}
          <span className={styles.subtitle}>{origin} · {source}{!problem && title !== 'Value' && ' · ' + summary(value)}</span>
        </span>
        <span className={styles.lock}><Locked size={14} />Read only</span>
      </span>}>
      {problem ? <p className={styles.problem}><strong>Preview unavailable</strong>{problem}</p> : <>
        {partial && <div className={styles.partial} role="status">
          <WarningAlt size={20} aria-hidden="true" />
          <div><strong>Partial preview</strong>
            <div>{omissions.length === 1 ? 'One value is unavailable.' : `${omissions.length} values are unavailable.`}
              {' '}JSON and copying are disabled to prevent an incomplete export.</div>
          </div>
        </div>}
        {metadata?.utcProjection && <div className={styles.note}>
          SQL dates and times use UTC because the stream does not include the original time zone.
        </div>}
        <div className={styles.views} role="group" aria-label="Object view">
          {(partial ? [title, 'Details'] : [title, 'JSON', 'Details']).map(tab => {
            const Icon = tab === 'JSON' ? Code : tab === 'Details' ? Information : DataTable
            return <button key={tab} type="button" aria-pressed={view === tab} onClick={() => setView(tab)}>
              <Icon size={16} />{tab}
            </button>
          })}
        </div>
        {view === 'Details' ? (
          <dl className={styles.details}>
            <dt>Source</dt><dd>{source}</dd>
            <dt>Format</dt><dd>{format || (java ? 'Java serialization' : 'JSON')}</dd>
            {metadata?.className && <><dt>Java class</dt><dd>{metadata.className}</dd></>}
            {omissions.map(({ path, reason }) => <React.Fragment key={'missing-' + JSON.stringify(path)}>
              <dt>{path.join('.')}</dt><dd>{omissionLabels[reason]}</dd>
            </React.Fragment>)}
            {metadata?.fields.map(({ path, type }) => <React.Fragment key={JSON.stringify(path)}>
              <dt>{path.join('.')}</dt><dd>{type}</dd>
            </React.Fragment>)}
          </dl>
        ) : !partial && view === 'JSON' ? <>
          <div className={styles.tools}>
            <button type="button" aria-live="polite" onClick={async () => {
              try { await navigator.clipboard.writeText(json); setCopy('Copied') }
              catch { setCopy('Copy failed. Select the text below.') }
            }}><Copy size={16} />{copy}</button>
          </div>
          <pre className={styles.json}>{json}</pre>
        </> : <>
          <div className={styles.tools}>
            <label><Search size={16} />
              <input aria-label="Find a field or value" type="search" placeholder="Find a field or value"
                value={search} onChange={event => { setSearch(event.target.value); setLimit(200) }} />
            </label>
            {hasChildren && <>
              <button type="button" disabled={!!search.trim()} onClick={() => toggleAll(true)}>Expand all</button>
              <button type="button" disabled={!!search.trim()} onClick={() => toggleAll(false)}>Collapse all</button>
            </>}
          </div>
          <table className={styles.fields}>
            <thead><tr><th>{array ? 'Item' : 'Field'}</th><th>Value</th>{showTypes && <th>Java type</th>}<th>JSON type</th></tr></thead>
            <tbody>
              {rows.slice(0, limit).map(row => {
                const expanded = !!search.trim() || (all !== exceptions.has(row.id))
                const Chevron = expanded ? ChevronDown : ChevronRight
                return <tr key={row.id} data-nested={row.depth > 0}>
                  <th scope="row">
                    <div style={{ paddingInlineStart: `${Math.min(row.depth, 6)}em` }}>
                      {row.children ? <button type="button" disabled={!!search.trim()} aria-expanded={expanded}
                        onClick={() => toggle(row.id)}><Chevron size={16} />{row.name}</button>
                        : <span className={styles.leaf}>{row.name}</span>}
                    </div>
                  </th>
                  <td data-kind={row.omitted ? 'Omitted' : row.json}>
                    {row.omitted && <WarningAlt size={16} aria-label="Unavailable" />} {row.value}
                  </td>
                  {showTypes && <td data-label="Java">{row.type
                    ? <span className={styles.badge} data-kind={row.json} title={row.type}>{shortType(row.type)}</span>
                    : <span title="No declared field type">—</span>}</td>}
                  <td data-label="JSON">{row.json}</td>
                </tr>
              })}
            </tbody>
          </table>
          {!rows.length && <p className={styles.note}>{search.trim() ? 'No matching fields or values.' : 'This value is empty.'}</p>}
          {rows.length > limit && <button className={styles.link} type="button" onClick={() => setLimit(limit + 200)}>Show more ({rows.length - limit} remaining)</button>}
          {java && <div className={styles.note}><Information size={16} />
            {showTypes ? 'Java type shows the field declaration when available. JSON type shows how the value appears here.'
              : 'No declared field types are available. JSON types describe the displayed values.'}
          </div>}
        </>}
      </>}
    </Modal>
  )
}

function BinaryValue({ binary, name, scope }: {
  binary: NonNullable<PreviewVariable['binaryPreview']>; name: string; scope: Scope
}) {
  const [detail, setDetail] = useState<Preview>()
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const pending = React.useRef<AbortController | null>(null)
  React.useEffect(() => {
    setDetail(undefined)
    setMessage('')
    setLoading(false)
    return () => { pending.current?.abort(); pending.current = null }
  }, [binary.load])
  const open = async () => {
    if (!binary.load || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setMessage('')
    try {
      const row = await binary.load(controller.signal)
      if (controller.signal.aborted) return
      const preview = row?.binaryPreview?.status === 'loaded' && row.javaPreview && objectPreview(row)
      if (preview) setDetail(preview)
      else setMessage(row ? 'Preview unavailable. Try again.' : 'Value changed or restricted. Refresh the variables.')
    } catch (error) {
      if (!controller.signal.aborted) setMessage([401, 403].includes((error as { status?: number })?.status || 0)
        ? 'Restricted' : 'Unable to load preview. Try again.')
    } finally {
      if (!controller.signal.aborted) { pending.current = null; setLoading(false) }
    }
  }
  const size = binary.sizeBytes
  const label = binary.kind + (size == null ? '' : size < 1024 ? ` · ${size} B`
    : size < 1048576 ? ` · ${(size / 1024).toFixed(1)} KiB` : ` · ${(size / 1048576).toFixed(1)} MiB`)
  const reason = {
    metadata: 'Metadata only', limit: 'Preview size limit reached', invalid: 'Invalid Base64',
    busy: 'Preview busy. Refresh to retry.', timeout: 'Preview timed out. Refresh to retry.',
    unavailable: 'Preview unavailable', deferred: '', loaded: '',
  }[binary.status]
  return <>
    <span>{label}</span>{reason && <span> · {reason}</span>}
    {binary.status === 'deferred' && binary.load && <> · <button type="button" className={styles.link}
      disabled={loading} onClick={open} aria-label={`Load object ${name}`}>{loading ? 'Loading…' : 'Load object'}</button></>}
    {message && <span role="status"> {message}</span>}
    {detail && createPortal(<ObjectViewer preview={detail} name={name} scope={scope}
      close={() => setDetail(undefined)} />, document.body)}
  </>
}
