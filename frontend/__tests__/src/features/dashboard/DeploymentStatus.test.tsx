import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DeploymentStatus } from '@src/features/dashboard/DeploymentStatus'

const mocks = vi.hoisted(() => ({ list: vi.fn(), authorize: vi.fn(), evaluate: vi.fn() }))
vi.mock('@src/shared/hooks/useAuth', () => ({ useAuth: () => ({ permissions: {} }) }))
vi.mock('@src/shared/auth/guards', () => ({ evaluateActionSnapshot: mocks.evaluate }))
vi.mock('@src/shared/api/fetchList', () => ({ fetchList: mocks.list }))
vi.mock('@src/shared/api/bridgeAuthz', () => ({ evaluateStarbaseMissionControlBridge: mocks.authorize }))

const file = { id: 'one', name: 'Orders', type: 'bpmn', projectId: 'project', contentHash: 'a'.repeat(64), opened: 1 }
const latest = {
  engineId: 'east', engineName: 'East', fileId: file.id, fileName: file.name, fileType: file.type,
  engineDeploymentId: 'deployment', artifacts: [{ kind: 'process', id: 'definition', key: 'orders', version: 12 }],
  deployedAt: 1, environmentTag: null, fileUpdatedAt: null, fileContentHash: 'b'.repeat(64),
  fileGitCommitId: null, fileGitCommitMessage: null, resourceName: 'orders.bpmn', artifactVersions: { orders: 12 },
  gitDeploymentId: null, gitCommitSha: null, gitCommitMessage: null, camundaDeploymentId: null,
  camundaDeploymentName: null, camundaDeploymentTime: null,
}

function status() {
  const client = new QueryClient()
  const view = render(<QueryClientProvider client={client}>
    <DeploymentStatus file={file} engineId="east" engineName="East" scope="tenant" />
  </QueryClientProvider>)
  return { client, ...view }
}

describe('Recent file deployment status', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.evaluate.mockReturnValue({ allowed: true })
    mocks.authorize.mockResolvedValue({ allowed: true })
    mocks.list.mockResolvedValue([latest])
  })

  it('only displays a verified change and offers no extra action', async () => {
    status()
    expect(await screen.findByText('Changed since deployment v12 · East')).toBeVisible()
    expect(mocks.authorize).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project', fileId: 'one', engineId: 'east', kind: 'process', definitionId: 'definition',
    }))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('skips deployment reads without access', () => {
    mocks.evaluate.mockReturnValue({ allowed: false })
    expect(status().container).toBeEmptyDOMElement()
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it.each([
    ['unchanged', [{ ...latest, fileContentHash: file.contentHash }]],
    ['ambiguous', [latest, latest]],
    ['missing hash', [{ ...latest, fileContentHash: null }]],
    ['other engine', [{ ...latest, engineId: 'west' }]],
  ] as const)('omits %s deployment information', async (_, rows) => {
    mocks.list.mockResolvedValue(rows)
    const { client, container } = status()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(mocks.authorize).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('hides the indicator if deployment access is denied', async () => {
    mocks.authorize.mockResolvedValue({ allowed: false })
    const { client, container } = status()
    await waitFor(() => expect(mocks.authorize).toHaveBeenCalledOnce())
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(container).toBeEmptyDOMElement()
  })
})
