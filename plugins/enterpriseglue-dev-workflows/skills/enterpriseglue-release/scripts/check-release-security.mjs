#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { evaluateRepositoryLifecycle } from '../../../scripts/check-repository-lifecycle.mjs'

const repository = 'EnterpriseGlue/enterpriseglue-the-bridge-oss'
const images = ['backend', 'frontend']

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
}

function listOpen(path, run) {
  const pages = JSON.parse(run('api', '--paginate', '--slurp', `repos/${repository}/${path}?state=open&per_page=100`))
  if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) {
    throw new Error(`Incomplete GitHub response for ${path}`)
  }
  return pages.flat()
}

function readTrivy(directory, image, version) {
  const report = JSON.parse(readFileSync(join(directory, `${image}-trivy.json`), 'utf8'))
  const name = `ghcr.io/${repository.toLowerCase()}-${image}`
  const digest = report.Metadata?.RepoDigests?.find(ref => ref.startsWith(name + '@sha256:'))
  const labels = report.Metadata?.ImageConfig?.config?.Labels
  if (report.ArtifactName !== name + ':latest' || !digest || !/@sha256:[a-f0-9]{64}$/.test(digest)
      || labels?.['org.opencontainers.image.version'] !== version || !report.CreatedAt
      || !Array.isArray(report.Results) || !report.Results.length) {
    throw new Error(`Missing or mismatched Trivy evidence for ${image} ${version}`)
  }
  const findings = report.Results.flatMap(result => (result.Vulnerabilities ?? []).map(v => ({
    advisory: v.VulnerabilityID, package: v.PkgName, severity: v.Severity,
    installed: v.InstalledVersion, fixed: v.FixedVersion, path: v.PkgPath || result.Target,
  })))
  return { image, digest, scannedAt: report.CreatedAt, findings }
}

export function checkReleaseSecurity(run = gh) {
  const policy = evaluateRepositoryLifecycle(repository, { operation: 'release' })
  if (!policy.allowed || !policy.managed) throw new Error(policy.reason)
  const dependabot = listOpen('dependabot/alerts', run).map(alert => ({
    number: alert.number, advisory: alert.security_advisory.ghsa_id,
    package: alert.dependency.package.name, manifest: alert.dependency.manifest_path,
    scope: alert.dependency.scope, severity: alert.security_vulnerability.severity,
    fixed: alert.security_vulnerability.first_patched_version?.identifier,
  }))
  const issues = listOpen('issues', run)
    .filter(issue => !issue.pull_request && issue.title.includes('Nightly Security Drift'))
    .map(issue => issue.number)
  const version = JSON.parse(run('release', 'view', '--repo', repository, '--json', 'tagName')).tagName
  const [nightly] = JSON.parse(run('run', 'list', '--repo', repository, '--workflow', 'security-nightly.yml',
    '--branch', 'main', '--limit', '1', '--json', 'databaseId,conclusion,url'))
  if (!nightly?.databaseId || nightly.conclusion !== 'success') {
    throw new Error('Review the incomplete or failed Security Nightly run before proceeding: ' + (nightly?.url ?? 'missing run'))
  }
  const directory = mkdtempSync(join(tmpdir(), 'eg-release-security-'))
  try {
    run('run', 'download', String(nightly.databaseId), '--repo', repository, '--dir', directory,
      '--name', `security-nightly-${nightly.databaseId}`)
    const trivy = images.map(image => readTrivy(directory, image, version))
    const review = Boolean(dependabot.length || issues.length || trivy.some(report => report.findings.length))
    return { repository, version, nightly: nightly.url, dependabot, issues, trivy, review }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = checkReleaseSecurity()
    console.log(JSON.stringify(report, null, 2))
    if (report.review) process.exitCode = 2
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
