---
doc_class: technical
audience: [developer, operator, maintainer]
publication: github
lifecycle: reference
---

# Security dependency updates

Inspect the exact image scan and its package paths before changing dependency
versions. An image may contain build dependencies or an immutable predecessor
tree that is absent from the current application's production dependency graph.
Use structured findings or primary advisories: a blank cell in a merged scanner
table is not proof that an advisory has no fix.

For pnpm, the workspace overrides and lockfile determine installed versions.
Keep relevant manifests consistent, regenerate the lockfile, and propagate
published workspace consumer versions with the package-version authority.
Named major upgrades require explicit approval. Compile and test real library
entrypoints as well as mocks; qualify affected runtime and database behavior.

The frontend development command binds Vite to all interfaces. For
[GHSA-p4f5-76q4-ffq7](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7),
keep the workspace's Vite 7 override and all locked resolutions at 7.3.8 or
later. Run `pnpm install --frozen-lockfile` and restart any running development
servers. Check both frontend workspaces with `pnpm -r list vite --depth 0`.
The production frontend serves static assets through Nginx.

The workspace requires qs 6.16.1 or later in its supported 6.x release line for
[CVE-2026-110816](https://github.com/ljharb/qs/security/advisories/GHSA-6pq8-jhm2-2vcw). Qualify comma-format serialization with non-callable own
`toString` values and null-prototype objects, plus ordinary query serialization.
Application and frozen-bootstrap production stores consume this same patched
lockfile. Rebuild and scan both exact images; standalone consumers must also
refresh their own installed qs resolution.

The workspace pins glob 15.0.20 and minimatch 11.0.31. Require glob 15.0.14
or later to cover CVE-2026-162268 from the
[nightly scan](https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/issues/802)
as well as the three earlier findings in
[the worker scan](https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/issues/799)
(CVE-2026-162270, CVE-2026-162274 and CVE-2026-162277).
Check the packages resolved from TypeORM and archiver-utils with
`node --test scripts/dependency-security-overrides.test.mjs`.
TypeORM's actual entity/migration discovery and Archiver's recursive ZIP export
must remain compatible with these major upgrades, including excluded files and
Unicode paths. Keep the frozen bootstrap's compiled entities, migration
inventory and schema-plan identities unchanged while refreshing its production
dependency store. ESLint also consumes minimatch, so qualify its configuration
and file selection. Standalone package consumers must reproduce these root
overrides and verify their installed tree; published package manifests do not
propagate pnpm workspace overrides.

The bootstrap constructs the four Git-provider defaults from its signed manifest
with one timestamp for creation and update. The frozen predecessor's seeder
reads the clock twice per row, which can cross a millisecond boundary. Its
compiled bytes stay unchanged; the bootstrap-owned writer requires an empty
relation and inserts all four exact defaults atomically. Timestamp equality and
all seed-content checks remain strict. Qualify an advancing-clock case and a
real PostgreSQL timestamp-tamper rejection; existing installations need no seed
repair or bootstrap rerun.

Keep full dependencies in the application build stage and production-only
dependencies in the runtime assembly stage. Runtime modules must remain
explicitly declared; do not remove a database driver to make an image scan pass
while still claiming support for that adapter.

An application dependency update does not repair the frozen bootstrap image.
Preserve its exact predecessor source, migration inventory and schema-plan
identities when isolating its runtime dependency closure. Any replacement must
pass the real PostgreSQL bootstrap and drift checks and exact image scan.

The managed-shard bootstrap retains the pinned predecessor's compiled code and
replaces its dependency stores with the application's reviewed production
lockfile. Old stores are removed before copying, rather than overlaid. Its
unchanged migration inventory and signed TypeORM schema-plan checks remain
mandatory; dependency compatibility must be proved by the bootstrap harness.

The workspace pins Tedious 20.4.1 through mssql 12.7.0 to address
GHSA-2mw9-3rwf-qwcg. The driver now formats diagnostics without sprintf-js.
Verify the native hexadecimal formatter, fixed call widths and real SQL Server
behavior on upgrades. Standalone npm consumers must verify the driver version
in their own lockfile because the workspace override applies only here.

The host pins MSAL Node 7.1.0 and redirects Azure Identity 4.13.2's MSAL
dependency to that same version. Azure Identity's declared range still selects
the affected MSAL 5 release line, so the scoped root override is required for
the reviewed SQL Server dependency closure. Its real ClientSecretCredential
path is tested for token acquisition, caching, separate tenant caches and
credential refusal through a synthetic HTTP boundary. This is library
compatibility evidence, not live Azure authentication or application tenant
isolation acceptance; physical SQL Server and exact-image gates remain required.
Standalone package consumers must reproduce the scoped root override and
qualify their installed dependency tree; published package manifests do not
propagate pnpm workspace overrides. Revisit the override when Azure Identity
changes its MSAL dependency.

The Bitbucket provider uses the platform's native fetch API for its fixed
Bitbucket Cloud REST endpoints. The removed Bitbucket SDK depended on deepmerge
4.3.1, which has no qualified fix for CVE-2026-93753. Repository, branch, tag,
commit and file operations retain their provider interface; bearer credentials
are sent only to the fixed API origin, and redirects are refused. Qualify the
HTTP contracts and multipart upload behavior when changing this adapter.

If a remaining runtime dependency has no qualified upstream fix, stop dependent
release qualification. Removing or replacing that dependency requires caller
compatibility and regression evidence. Do not falsify versions, suppress the
finding or count a filtered scan as acceptance. The candidate's exact scanner,
all-severity application/bootstrap gate and signed composition remain required.


Runtime OS floors must be explicit in the Dockerfile command: a cached
`apk upgrade` layer does not observe newly published package fixes. Application
and frozen-bootstrap assemblies require the glibc 2.44 runtime family at
2.44-r8 or later. The application removes the base image's Node/npm/Corepack
family and installs the qualified Node 24 package; a runtime assertion protects
the repository's declared major even when a digest-pinned vendor image contains
a newer Node major. The bootstrap retains its exact predecessor compiled code
and schema contract; package floors do not change its signed migration inventory
or schema plan. Scan the final exact application and bootstrap subjects with
fresh vulnerability data before acceptance.

Wolfi runtime assemblies also require the Brotli common, decoder and encoder
packages at 1.2.0-r7 or later. These floors belong in the Dockerfile command so
cached package-upgrade layers cannot retain an earlier vulnerable revision.
The Alpine acquisition toolchains require `brotli-libs` at 1.2.1-r0 or later,
matching that distribution's security fix rather than Wolfi's revision scheme.
Their runtime base is pinned to Alpine 3.24 with a `nodejs>=24.24.0-r0` floor
and a build assertion that retains the supported Node 24 major.
The Wolfi application uses the official Node.js 24.24.0 binary from the
digest-pinned Node image. Its build wraps the unchanged binary in a signed APK
so scans can identify the installed runtime version. The build-only public
key and package repository are available during installation through a
temporary key directory and a build mount. For the next update, verify the
upstream release signature, update the image digest and APK pin together,
and scan the exact rebuilt images on the supported architectures.

The frozen bootstrap uses Wolfi's `nodejs-26=26.15.0-r0` package. Both Wolfi
images require c-ares 1.34.9-r0 or later. These updates preserve the compiled
bootstrap code and schema contract. Check upstream security advisories when
distribution vulnerability metadata is incomplete.

## Version parser

For CVE-2026-137201, keep semver 6 consumers on 6.3.2 or a later 6.x
patch and semver 7 consumers on 7.8.6 or a later 7.x patch. Check the
resolved versions in both the application and bootstrap images before
removing the scoped overrides. Run the dependency security contract after
regenerating the workspace lockfile.
