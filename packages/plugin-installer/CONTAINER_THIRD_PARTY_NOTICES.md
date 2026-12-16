# Plugin installer container notices

The EnterpriseGlue plugin-installer container redistributes the following
standalone command-line tools:

| Component | Version | License | Source |
|---|---:|---|---|
| ORAS CLI | 1.3.4 | Apache-2.0 | https://github.com/oras-project/oras |
| Cosign | 3.1.3 | Apache-2.0 | https://github.com/sigstore/cosign |

ORAS and Cosign are reproducibly compiled from their immutable Go module
releases with the patched Go toolchain and `golang.org/x/crypto` security floor pinned
in this package's `Dockerfile`. Cosign also pins `google.golang.org/grpc` to
1.83.2 to address CVE-2026-84445. The complete Apache License 2.0 text is
installed in the image at
`/usr/share/licenses/enterpriseglue-plugin-installer/Apache-2.0.txt`.

The JavaScript runtime-dependency inventory is recorded separately in
`third_party_licenses.json` and the repository-level
`THIRD_PARTY_NOTICES.md`.

The pinned Go 1.26.12 standard library fixes CVE-2026-97044, CVE-2026-97047,
CVE-2026-97048, CVE-2026-97049 and CVE-2026-97053. It retains the fixes
for CVE-2026-97054, CVE-2026-111943, CVE-2026-78667 and
CVE-2026-97031. Its BSD-3-Clause license text is installed at
`/usr/share/licenses/enterpriseglue-plugin-installer/Go-BSD-3-Clause.txt`.

The embedded tools pin `golang.org/x/net` to 0.64.0, with the required
`golang.org/x/crypto` 0.60.0 and `golang.org/x/text` 0.44.0 floors.
This fixes CVE-2026-78661 (GO-2026-6860) in the HTML parser and retains the
CVE-2026-78669 (GO-2026-6611) HTTP/2 fix.
These Go Authors modules use the retained BSD-3-Clause license.

Cosign pins `github.com/klauspost/compress` to 1.20.2 for CVE-2026-116591
and `github.com/go-openapi/swag/yamlutils` to 0.27.1 for CVE-2026-85280.
The modules use BSD-3-Clause and Apache-2.0, respectively.

The Cosign rebuild pins `github.com/go-jose/go-jose/v4` to 4.1.6 to address
CVE-2026-116587 (GHSA-mgcc-cww5-fp2q). The Apache-2.0 module retains its upstream
4096-bit RSA modulus limit for JWK parsing; the build does not raise this bound.
