import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import express, { type Express } from 'express'
import rateLimit from 'express-rate-limit'

const frontend = fileURLToPath(new URL('../../../frontend/dist/', import.meta.url))

/** Give each live browser case its own loopback listener and rate-limit stores. */
export async function startMissionControlBrowserHost(app: Express, dist = frontend) {
  const host = express()
  // Loading the built app requests many chunks. Bound those requests separately
  // from HTML navigations, which share one quota across both tenant paths.
  host.use(rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false }))
  const navigationLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })
  host.get(/^\/(?:t\/default\/)?mission-control(?:\/.*)?$/, navigationLimit,
    (_, res) => res.sendFile('index.html', { root: dist }))
  host.use(express.static(dist)).use(app)

  const server = host.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Loopback listener required')
  }
  return { server, origin: 'http://127.0.0.1:' + address.port }
}
