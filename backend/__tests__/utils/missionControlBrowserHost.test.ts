import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { expect, it } from 'vitest'
import { startMissionControlBrowserHost } from '../../test/utils/mission-control-browser-host.js'

it('limits browser navigations across both Mission Control mounts without blocking assets or API calls', async () => {
  const dist = await mkdtemp(join(tmpdir(), 'eg-browser-'))
  try {
    await writeFile(join(dist, 'index.html'), 'shell')
    await writeFile(join(dist, 'app.js'), 'asset')
    const app = express().get('/mission-control-api/ping', (_, res) => res.send('pong'))
    const { server, origin } = await startMissionControlBrowserHost(app, dist)
    try {
      const paths = ['/mission-control/jobs', '/t/default/mission-control/batches']
      for (let i = 0; i < 30; i++) {
        const response = await fetch(origin + paths[i % 2])
        expect(response.status).toBe(200)
        expect(await response.text()).toBe('shell')
      }
      for (const path of paths) {
        const limited = await fetch(origin + path)
        expect(limited.status).toBe(429)
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
        await limited.text()
      }
      expect(await (await fetch(origin + '/app.js')).text()).toBe('asset')
      expect(await (await fetch(origin + '/mission-control-api/ping')).text()).toBe('pong')
    } finally {
      server.close()
    }
  } finally {
    await rm(dist, { recursive: true, force: true })
  }
})
