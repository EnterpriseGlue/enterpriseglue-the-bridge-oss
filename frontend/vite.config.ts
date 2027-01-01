import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { createRequire } from 'node:module'
import { enterpriseGlueManualChunk } from './build/manual-chunks.mjs'

const externalCarbonFontHostname = '1.www.s81c.com'

function urlReferencesHostname(source: string, expectedHostname: string): boolean {
  const normalized = source.toLowerCase()
  const marker = 'https://'
  let cursor = 0
  while (cursor < source.length) {
    const start = normalized.indexOf(marker, cursor)
    if (start < 0) return false
    let end = start + marker.length
    while (
      end < source.length &&
      ![' ', '\t', '\r', '\n', '"', "'", ')', '(', ',', ';'].includes(source[end]!)
    ) {
      end += 1
    }
    try {
      const candidate = new URL(source.slice(start, end))
      if (candidate.protocol === 'https:' && candidate.hostname === expectedHostname) {
        return true
      }
    } catch {
      // Continue scanning malformed source text for the next absolute URL.
    }
    cursor = Math.max(end, start + marker.length)
  }
  return false
}

function stripExternalCarbonFontFaces() {
  return {
    postcssPlugin: 'enterpriseglue-strip-external-carbon-font-faces',
    AtRule(atRule: {
      name: string
      toString(): string
      remove(): void
    }) {
      if (atRule.name === 'font-face') {
        if (urlReferencesHostname(atRule.toString(), externalCarbonFontHostname)) {
          atRule.remove()
        }
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const proxyTarget = (globalThis as any).process?.env?.DEV_PROXY_TARGET || 'http://localhost:8787'
  const require = createRequire(import.meta.url)
  const packageDir = (specifier: string, resolver = require) => path.dirname(resolver.resolve(`${specifier}/package.json`))
  const infernoRequire = createRequire(require.resolve('inferno/package.json'))
  let proxyPatterns = [
    '^/t/[^/]+/_enterpriseglue/plugins/',
    '^/t/[^/]+/api',
    '^/t/[^/]+/engines-api',
    '^/t/[^/]+/starbase-api',
    '^/t/[^/]+/mission-control-api',
    '^/t/[^/]+/git-api',
    '^/t/[^/]+/vcs-api',
    '^/t/[^/]+/health',
    '/api',
    '/engines-api',
    '/starbase-api',
    '/mission-control-api',
    '/git-api',
    '/vcs-api',
    '/health',
    '/_enterpriseglue/plugins',
  ]
  try {
    const proxyConfig = require('@enterpriseglue/frontend-host/proxy-routes.json') as {
      proxyPatterns: string[]
    }
    if (proxyConfig?.proxyPatterns?.length) {
      proxyPatterns = proxyConfig.proxyPatterns
    }
  } catch (error) {
    console.warn('Using fallback proxy routes (proxy-routes.json not found).')
  }
  const proxyRoutes = Object.fromEntries(
    proxyPatterns.map((pattern) => [
      pattern,
      { target: proxyTarget, changeOrigin: true },
    ]),
  )

  // Expose feature flags to frontend via import.meta.env
  const multiTenant = (globalThis as any).process?.env?.MULTI_TENANT

  return {
    plugins: [react()],
    css: {
      postcss: {
        plugins: [stripExternalCarbonFontFaces()],
      },
    },
    resolve: {
      alias: {
        '@src': path.resolve(import.meta.dirname, '../packages/frontend-host/src'),
        // Source alias so frontend can reuse narrow shared utilities without
        // requiring a shared package build in dev/test. Mirrors the existing
        // contracts path alias in packages/frontend-host/tsconfig.json.
        '@enterpriseglue/shared/utils/starbase-filenames.js': path.resolve(import.meta.dirname, '../packages/shared/src/utils/starbase-filenames.ts'),
        '@enterpriseglue/shared/utils/release-version.js': path.resolve(import.meta.dirname, '../packages/shared/src/utils/release-version.ts'),
        inferno: packageDir('inferno'),
        'inferno-vnode-flags': packageDir('inferno-vnode-flags', infernoRequire),
      },
    },
    esbuild: {
      jsxDev: mode !== 'production',
    },
    build: {
      chunkSizeWarningLimit: 1500,
      manifest: 'bundle-budget-manifest.json',
      modulePreload: {
        resolveDependencies: (url, deps, { hostType, hostId }) => {
          if (hostType !== 'js') return deps
          // Preload the instance route itself and let its static imports load the
          // shared chunks. Late drill-downs otherwise issue unused preloads in WebKit.
          // Vite adds the route's CSS separately.
          if (url.startsWith('assets/ProcessInstanceDetailRoute-')) return deps.filter(dep => dep === url)
          // Both process screens import the viewer after their data arrives.
          // Let that import load the JS directly instead of preloading the
          // entire viewer graph late. Vite still loads its styles first.
          if (url.startsWith('assets/Viewer-') && /^assets\/(ProcessesOverviewPage|ProcessInstanceDetailRoute)-/.test(hostId)) return []
          // The shell that started the lazy import is already loaded.
          return deps.filter(dep => !/^assets\/eg-shell-[\w-]+\.js$/.test(dep))
        },
      },
      rollupOptions: {
        output: {
          entryFileNames: 'assets/eg-shell-[hash].js',
          manualChunks: enterpriseGlueManualChunk,
          // Keep shared build helpers out of on-demand vendor chunks.
          onlyExplicitManualChunks: true,
        },
      },
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
      // Expose MULTI_TENANT to frontend (same name as backend for consistency)
      ...(multiTenant !== undefined && {
        'import.meta.env.MULTI_TENANT': JSON.stringify(multiTenant),
      }),
    },
    server: {
      port: 5173,
      headers: {
        // Allow eval in development (removes CSP warning)
        // Fonts are bundled with the application; no third-party font host is allowed.
        // Allow API calls to backend on localhost:8787
        // Allow images including data URIs (inline SVGs)
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: https:; connect-src 'self' http://localhost:8787;",
      },
      proxy: proxyRoutes,
    },
    preview: {
      proxy: proxyRoutes,
    },
  }
})
