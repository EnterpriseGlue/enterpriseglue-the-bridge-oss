import { useId } from 'react'
import { ErrorFilled, Renew } from '@carbon/icons-react'
import { Button } from '@carbon/react'
import { parseApiError } from '../../../../shared/api/apiErrorUtils'
import styles from './LoadErrorState.module.css'

type Props = {
  title: string
  error: unknown
  onRetry: () => void
  layout?: 'pane' | 'overlay' | 'section' | 'inline'
  instancePage?: { page: number; onRefresh: () => void }
}

function describeFailure(props: Props) {
  // Neither gateway response bodies nor arbitrary engine messages are safe UI copy.
  const { status, payload } = parseApiError(props.error)
  const code = payload?.code
  const { title, instancePage } = props
  if (status === 403) {
    return { title, message: 'You don’t have permission to view this data. Choose another engine or ask an administrator for access.' }
  }
  if (status === 401) return { title, message: 'Sign in again to continue.' }
  if (code === 'ENGINE_OPERATION_REJECTED' && [401, 403].includes(payload.details?.engineStatus)) {
    return { title, message: 'The engine denied the request. Ask an administrator to check the engine connection and permissions.' }
  }
  if (status === 404) {
    return { title, message: 'This item is no longer available. Check the selection and engine.' }
  }
  if (instancePage) {
    if (code === 'cursor_stale' || code === 'invalid_cursor') {
      return {
        title: 'This page of results is out of date',
        message: instancePage.page > 1
          ? 'You’ll return to the first page with your filters unchanged.'
          : 'Your filters will stay the same when you refresh the list.',
        label: 'Refresh list', action: instancePage.onRefresh,
      }
    }
    if (code === 'browse_budget' || code === 'ENGINE_RESPONSE_TOO_LARGE') {
      return { title: 'Too many results to load', message: 'Select a process or narrow the time range in Filters.' }
    }
    if (code === 'browse_timeout' || status === 504) {
      return {
        title: code === 'browse_timeout' ? 'The engine took too long to respond' : 'The request timed out',
        message: 'Try again or choose a shorter time range in Filters.',
        label: 'Try again', action: props.onRetry,
      }
    }
  }
  let message = 'Try again in a moment.'
  if (code === 'ENGINE_TRANSPORT_UNAVAILABLE') message = 'The engine is unavailable. Try again in a moment.'
  else if (code === 'ENGINE_OPERATION_REJECTED') message = 'The engine rejected the request. Try again in a moment.'
  else if (code === 'ENGINE_MALFORMED_RESPONSE') message = 'The engine returned an unexpected response. Try again in a moment.'
  else if (status === 502) message = 'The gateway returned an error (HTTP 502). Try again in a moment.'
  else if (status === 503) message = 'The service is temporarily unavailable.'
  else if (status === 504) message = 'The request timed out. Try again in a moment.'
  else if (props.error instanceof TypeError) message = 'Check your connection and try again.'
  return { title, message, label: 'Try again', action: props.onRetry }
}

export function LoadErrorState(props: Props) {
  const id = useId()
  const inline = props.layout === 'inline'
  const { title, message, label, action } = describeFailure(props)
  return (
    <div className={styles[props.layout ?? 'pane']}>
      <div className={styles.content}>
        <ErrorFilled aria-hidden="true" size={20} className={styles.icon} />
        <div className={styles.body}>
          <div role="alert" aria-labelledby={id} aria-atomic="true">
            <h3 id={id} className={styles.title}>{title}</h3>
            <p id={id + '-message'} className={styles.message}>{message}</p>
          </div>
          {action && (
            <Button size={inline ? 'sm' : 'md'} kind={inline ? 'ghost' : 'primary'} renderIcon={Renew}
              onClick={action} aria-describedby={id + ' ' + id + '-message'}>
              {label}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
