import { StrictMode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountVersionDetails } from '@src/features/shared/components/AccountVersionDetails'

const get = vi.hoisted(() => vi.fn())
vi.mock('@src/shared/api/client', () => ({ apiClient: { get } }))

function show() {
  return render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <AccountVersionDetails />
      </QueryClientProvider>
    </StrictMode>,
  )
}

describe('signed-in account versions', () => {
  beforeEach(() => {
    get.mockReset()
    vi.stubEnv('VITE_ENTERPRISEGLUE_RELEASE_VERSION', '1.2.3')
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it('shows a single matching release and copies only the two labelled versions', async () => {
    const user = userEvent.setup()
    get.mockResolvedValue({ version: '1.2.3', tenantId: 'private' })
    show()
    const summary = await screen.findByRole('button', { name: 'EnterpriseGlue v1.2.3' })
    expect(summary).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('Frontend')).not.toBeVisible()
    summary.focus()
    await user.keyboard('{Enter}')
    expect(screen.getAllByText('v1.2.3')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Copy version info' }))
    expect(await screen.findByText('Copied')).toBeVisible()
    expect(await navigator.clipboard.readText()).toBe('EnterpriseGlue\nFrontend v1.2.3\nBackend v1.2.3')
  })

  it('expands different releases automatically and offers manual copy when clipboard access fails', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Permission denied'))
    get.mockResolvedValue({ version: '1.2.4' })
    show()
    const summary = await screen.findByRole('button', { name: 'EnterpriseGlue versions differ' })
    expect(summary).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Save your work before refreshing')
    await user.click(screen.getByRole('button', { name: 'Copy version info' }))
    const manual = await screen.findByRole('textbox', { name: 'Select and copy the version info' })
    expect(manual).toHaveValue('EnterpriseGlue\nFrontend v1.2.3\nBackend v1.2.4')
    expect(manual).toHaveAttribute('readonly')
    await user.click(summary)
    expect(manual).not.toBeVisible()
  })

  it.each([null, 'untrusted\nmetadata', 'development', undefined])('does not warn for an unconfirmed backend release %j', async version => {
    const user = userEvent.setup()
    if (version === undefined) get.mockRejectedValue(new Error('Older server'))
    else get.mockResolvedValue({ version })
    show()
    await user.click(screen.getByRole('button', { name: 'Frontend v1.2.3' }))
    expect(await screen.findByText(version === 'development' ? 'Development' : 'Unavailable')).toBeVisible()
    expect(screen.queryByRole('status')).toBeNull()
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('makes one request per opening in Strict Mode and cancels pending reads on close', async () => {
    get.mockReturnValue(new Promise(() => {}))
    const view = show()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    const { signal } = get.mock.calls[0][2]
    expect(signal.aborted).toBe(false)
    view.unmount()
    expect(signal.aborted).toBe(true)
  })

  it('distinguishes local and unstamped production builds and rechecks on reopening', async () => {
    vi.stubEnv('VITE_ENTERPRISEGLUE_RELEASE_VERSION', '')
    vi.stubEnv('DEV', true)
    get.mockResolvedValueOnce({ version: 'development' }).mockResolvedValueOnce({ version: '1.2.3' })
    const view = show()
    expect(await screen.findByText('EnterpriseGlue Development')).toBeVisible()
    view.unmount()
    vi.stubEnv('DEV', false)
    show()
    expect(await screen.findByText('Backend v1.2.3')).toBeVisible()
    expect(screen.queryByRole('status')).toBeNull()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('keeps the frontend visible but never copies a pending check', async () => {
    const user = userEvent.setup()
    let finish!: (value: { version: string }) => void
    get.mockReturnValue(new Promise(resolve => { finish = resolve }))
    show()
    await user.click(screen.getByRole('button', { name: 'Frontend v1.2.3' }))
    expect(screen.getByText('Checking…')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Copy version info' })).toBeNull()
    finish({ version: '2.0.0' })
    await waitFor(() => expect(screen.getByText('v2.0.0')).toBeVisible())
    expect(screen.getByRole('status')).toBeVisible()
  })
})
