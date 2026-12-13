import { useEffect, useState } from 'react';
import { Button, InlineNotification, TextInput, Tile } from '@carbon/react';
import { GatewayBaseUrlSchema, GatewayEnginePathSchema } from '@enterpriseglue/shared/schemas/mission-control/engine-gateway.js';

type Props = {
  baseUrl: string | null;
  examplePath: string | null;
  canManage: boolean;
  unavailableReason: string;
  saving: boolean;
  onSave: (values: { defaultGatewayBaseUrl: string | null; exampleGatewayEnginePath: string | null }) => void;
};

export function EngineGatewaySettingsCard({ baseUrl, examplePath, canManage, unavailableReason, saving, onSave }: Props) {
  const [origin, setOrigin] = useState(baseUrl ?? '');
  const [path, setPath] = useState(examplePath ?? '');

  useEffect(() => {
    setOrigin(baseUrl ?? '');
    setPath(examplePath ?? '');
  }, [baseUrl, examplePath]);

  const parsedOrigin = GatewayBaseUrlSchema.nullable().safeParse(origin.trim() || null);
  const parsedPath = GatewayEnginePathSchema.nullable().safeParse(path.trim() || null);
  const dirty = origin !== (baseUrl ?? '') || path !== (examplePath ?? '');

  return (
    <Tile style={{ marginBottom: 'var(--spacing-5)' }}>
      <div style={{ display: 'grid', gap: 'var(--spacing-4)' }}>
        <h3 style={{ fontSize: 16, fontWeight: 600 }}>Customer gateway</h3>
        {!canManage && (
          <InlineNotification kind="info" title="Gateway settings are read-only" subtitle={unavailableReason} hideCloseButton />
        )}
        <TextInput
          id="default-engine-gateway-base-url"
          labelText="Default gateway base URL"
          helperText="Used for new customer gateway connections entered by path."
          placeholder="https://gateway.example.com:8443"
          value={origin}
          disabled={!canManage || saving}
          invalid={!parsedOrigin.success}
          invalidText="Enter an HTTP or HTTPS origin with an optional port."
          onChange={(event) => setOrigin(event.target.value)}
        />
        <TextInput
          id="example-engine-gateway-path"
          labelText="Example engine path"
          helperText="Shown as an example when users add an engine."
          placeholder="/example-project/engine-rest"
          value={path}
          disabled={!canManage || saving}
          invalid={!parsedPath.success}
          invalidText="Enter a path beginning with /."
          onChange={(event) => setPath(event.target.value)}
        />
        <div>
          <Button
            type="button"
            size="sm"
            disabled={!canManage || saving || !dirty || !parsedOrigin.success || !parsedPath.success}
            onClick={() => {
              if (!parsedOrigin.success || !parsedPath.success) return;
              onSave({
                defaultGatewayBaseUrl: parsedOrigin.data,
                exampleGatewayEnginePath: parsedPath.data,
              });
            }}
          >
            Save gateway settings
          </Button>
        </div>
      </div>
    </Tile>
  );
}
