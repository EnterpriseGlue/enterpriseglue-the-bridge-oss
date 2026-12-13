---
doc_class: technical
audience: developer, operator
publication: github
lifecycle: as-built
---

# Self-hosted engine gateway registration

The OSS host accepts manual customer-sidecar registration by path using the installation’s configured gateway origin. The existing engine, project target, runtime connection, and external registration contracts continue to use absolute engine URLs.

## Platform settings and provisioning

`GET /api/admin/settings` and `PUT /api/admin/settings` expose optional `defaultGatewayBaseUrl` and `exampleGatewayEnginePath` fields for single-tenant installations. Use an HTTP(S) origin for the gateway and a path beginning with `/` for the example. The example is form help text. The registration request supplies the engine’s actual path.

Configuration bundles can set these fields in `platformSettings.deployment` in `./platform-settings.json`. Both fields participate in deployment-section ownership, diff, and export. Omitted fields preserve their saved values. A field set to JSON `null` clears its value.

```json
{
  "platformSettings": {
    "deployment": {
      "defaultGatewayBaseUrl": "https://gateway.example.test:8443",
      "exampleGatewayEnginePath": "/example-project/engine-rest"
    }
  }
}
```

The authenticated `GET /api/auth/platform-settings` response includes the gateway fields for principals permitted to register engines manually. The authorized `GET /engines-api/engines` response provides an optional `gatewayDisplayPath` on rows whose saved engine URL has the same scheme, hostname, and effective port as the configured gateway. Consumers can use `baseUrl` as the link and copy target.

## Manual registration

Send the following body to `POST /engines-api/engines` with the applicable engine authentication fields.

```json
{
  "name": "Post approval engine",
  "type": "operaton",
  "connectionMode": "customer_sidecar",
  "gatewayPath": "/post-approval/engine-rest",
  "expectedGatewayOrigin": "https://gateway.example.test:8443"
}
```

The host resolves the path against the saved origin and validates the resulting endpoint with the existing engine endpoint policy. A missing default or changed origin returns HTTP 409 so the operator can refresh the settings and verify the destination. The response and stored engine record contain the resolved absolute `baseUrl`. Full-URL create requests continue to supply `baseUrl` directly.

The self-hosted migration seeds a settings row outside the pooled PostgreSQL migration inventory. Existing engine rows continue to carry their original endpoints. A database rollback of the self-hosted migration discards the two optional defaults.
