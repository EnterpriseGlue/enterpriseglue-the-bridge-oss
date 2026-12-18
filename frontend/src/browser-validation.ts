import { config } from 'zod/v4/core'

// Configure Zod before the session and identity schemas are constructed.
// The production script policy forbids even a probe for generated validators.
config({ jitless: true })
