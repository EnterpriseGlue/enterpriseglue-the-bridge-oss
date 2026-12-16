import { useId, useState } from 'react'
import { Button } from '@carbon/react'
import { ChevronDown, Copy, WarningAlt } from '@carbon/icons-react'
import { useQuery } from '@tanstack/react-query'
import type { AccountVersion } from '@enterpriseglue/shared/schemas/auth/session.js'
import { isReleaseVersion, productVersion } from '@enterpriseglue/shared/utils/release-version.js'
import { apiClient } from '../../../shared/api/client'

function versionLabel(version: string | null) {
  if (version === 'development') return 'Development'
  return version ? `v${version}` : 'Unavailable'
}

function CopyVersionInfo({ text }: { text: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('copied')
    } catch {
      setStatus('manual')
    }
  }

  return (
    <>
      <Button type="button" kind="ghost" size="sm" renderIcon={Copy} onClick={copy}>
        <span aria-live="polite">{status === 'copied' ? 'Copied' : 'Copy version info'}</span>
      </Button>
      {status === 'manual' && (
        <label className="eg-account-version__manual">
          Select and copy the version info
          <textarea readOnly rows={3} value={text} onFocus={event => event.currentTarget.select()} />
        </label>
      )}
    </>
  )
}

/** Mount only while the signed-in account surface is open. */
export function AccountVersionDetails() {
  const id = useId()
  const [expanded, setExpanded] = useState<boolean>()
  const frontend = productVersion(import.meta.env.VITE_ENTERPRISEGLUE_RELEASE_VERSION, import.meta.env.DEV)
  const query = useQuery({
    queryKey: ['auth', 'me', 'version'],
    queryFn: async ({ signal }) => {
      // Let Strict Mode cancel its first mount before it sends an extra request.
      await Promise.resolve()
      signal.throwIfAborted()
      const result = await apiClient.get<AccountVersion>('/api/auth/me/version', undefined, {
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      })
      return result?.version === 'development' || isReleaseVersion(result?.version) ? result.version : null
    },
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const backend = query.data ?? null
  const mismatch = isReleaseVersion(frontend) && isReleaseVersion(backend) && frontend !== backend
  const open = expanded ?? mismatch
  const frontendLabel = versionLabel(frontend)
  const backendLabel = query.isPending ? 'Checking…' : versionLabel(backend)
  const summary = mismatch ? 'EnterpriseGlue versions differ'
    : frontend && frontend === backend ? `EnterpriseGlue ${frontendLabel}`
    : frontend ? `Frontend ${frontendLabel}`
    : backend ? `Backend ${backendLabel}`
    : query.isPending ? 'Checking versions…' : 'Version unavailable'
  const text = `EnterpriseGlue\nFrontend ${frontendLabel}\nBackend ${backendLabel}`

  return (
    <div className="eg-account-version">
      <button type="button" className="eg-account-version__summary" aria-controls={id}
        aria-expanded={open} onClick={() => setExpanded(!open)}>
        <span aria-live="polite">{summary}</span>
        <ChevronDown size={16} aria-hidden />
      </button>
      <div id={id} hidden={!open}>
        {mismatch && (
          <div className="eg-account-version__warning" role="status">
            <WarningAlt size={16} aria-hidden />
            The browser and server are on different releases. Save your work before refreshing.
          </div>
        )}
        <dl>
          <div><dt>Frontend</dt><dd>{frontendLabel}</dd></div>
          <div><dt>Backend</dt><dd aria-live="polite">{backendLabel}</dd></div>
        </dl>
        {!query.isPending && <CopyVersionInfo key={text} text={text} />}
      </div>
    </div>
  )
}
