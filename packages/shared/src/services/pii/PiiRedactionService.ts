import type { Request } from 'express';
import { platformSettingsService } from '../platform-admin/index.js';
import { hash, safeDecrypt } from '../encryption.js';
import { INLINE_BASE64 } from '../variable-binary-stream.js';
import { isClock, isJavaClass } from './projected-text.js';
import { RegexProvider } from './providers/regex-provider.js';
import { PresidioProvider } from './providers/presidio-provider.js';
import { GcpDlpProvider } from './providers/gcp-dlp-provider.js';
import { AwsComprehendProvider } from './providers/aws-comprehend-provider.js';
import { AzurePiiProvider } from './providers/azure-pii-provider.js';
import { applyRedactions, buildRedactions, mergeDetections } from './utils.js';
import type { PiiDetection, PiiProvider, PiiProviderOptions, PiiScope } from './types.js';

const DEFAULT_TENANT_ID = 'default';
const DEFAULT_DENY_KEYS = ['password', 'secret', 'token', 'ssn', 'iban', 'base64'];
const VALID_SCOPES: PiiScope[] = ['processDetails', 'history', 'logs', 'errors', 'audit'];

export type PiiSettings = {
  piiRegexEnabled: boolean;
  piiExternalProviderEnabled: boolean;
  piiExternalProviderType: string | null;
  piiExternalProviderEndpoint: string | null;
  piiExternalProviderAuthHeader: string | null;
  piiExternalProviderAuthToken: string | null;
  piiExternalProviderProjectId: string | null;
  piiExternalProviderRegion: string | null;
  piiRedactionStyle: string;
  piiScopes: PiiScope[];
  piiMaxPayloadSizeBytes: number;
};

type SettingsResolver = (req: Request) => Promise<PiiSettings>;

// Only a decoder-generated clock can disambiguate these matches. Keep
// scanning zone names, other text and all external provider findings.
function clockDigits(text: string, detection: PiiDetection): boolean {
  if (detection.type !== 'PHONE' && detection.type !== 'SSN') return false;
  const seconds = /^(?:(?:\d{4}|[+-]\d{6})-\d\d-\d\dT)?\d\d:\d\d:(\d\d\.\d{1,9})(?=$|Z|[+-])/.exec(text);
  if (!seconds) return false;
  const end = seconds[0].length;
  return detection.start >= end - seconds[1].length && detection.end <= end;
}

class PiiRedactionService {
  private readonly regexProvider = new RegexProvider();
  private readonly providers: Record<string, PiiProvider> = {
    presidio: new PresidioProvider(),
    gcp_dlp: new GcpDlpProvider(),
    aws_comprehend: new AwsComprehendProvider(),
    azure_pii: new AzurePiiProvider(),
  };
  private readonly cache = new Map<string, string>();
  private readonly cacheLimit = 1000;

  async redactPayload<T>(req: Request, payload: T, scope: PiiScope, prepareForMasking?: () => T): Promise<any> {
    const settings = await this.resolveSettings(req);
    if (!this.isEnabled(settings, scope)) return payload;

    const tenantId = req.tenant?.tenantId || DEFAULT_TENANT_ID;
    // Resolve the policy once and remove opaque values before any provider
    // sees them. With masking off, preserve the original response contract.
    return this.redactValue(prepareForMasking ? prepareForMasking() : payload, settings, tenantId);
  }

  private async resolveSettings(req: Request): Promise<PiiSettings> {
    const resolver = req.app?.locals?.piiSettingsResolver as SettingsResolver | undefined;
    if (resolver) return resolver(req);
    const settings = await platformSettingsService.getWithSecrets();
    return {
      ...settings,
      piiScopes: this.normalizeScopes(settings.piiScopes),
    };
  }

  private isEnabled(settings: PiiSettings, scope: PiiScope): boolean {
    if (!settings.piiRegexEnabled && !settings.piiExternalProviderEnabled) return false;
    if (!Array.isArray(settings.piiScopes)) return false;
    return settings.piiScopes.includes(scope);
  }

  private async redactValue(value: any, settings: PiiSettings, tenantId: string, objectField = false): Promise<any> {
    if (value == null) return value;
    if (typeof value === 'string') {
      return this.redactText(value, settings, tenantId);
    }
    if (Array.isArray(value)) {
      return Promise.all(value.map((item, index) => typeof item === 'string'
        ? this.redactText(item, settings, tenantId, isClock(value, String(index), item))
        : this.redactValue(item, settings, tenantId, objectField)));
    }
    if (typeof value === 'object') {
      const out: Record<string, any> = Object.create(null);
      let invalidJson = false;
      for (const [key, child] of Object.entries(value)) {
        // A JSON-backed engine Object is transported as text. Apply the same
        // key rules as native JSON before returning the original wire shape.
        if (key === 'value' && typeof child === 'string' && value.type === 'Object'
          && value.valueInfo?.serializationDataFormat === 'application/json') {
          let parsed: unknown;
          try {
            parsed = JSON.parse(child);
          } catch {
            // Invalid JSON cannot be inspected for protected fields.
            out.value = null;
            invalidJson = true;
            continue;
          }
          const masked = await this.redactValue(parsed, settings, tenantId, true);
          const text = JSON.stringify(masked);
          out.value = text === JSON.stringify(parsed) ? child : text;
          continue;
        }
        // Denied object fields may contain numbers, collections or nested
        // records. Mask the entire field before considering external providers.
        if ((typeof child === 'string' || (objectField && child != null)) && this.shouldDenyKey(key)
          && !isJavaClass(value, key, child)) {
          out[key] = buildRedactions([{ start: 0, end: typeof child === 'string' ? child.length : 1, type: 'SENSITIVE' }], settings.piiRedactionStyle)
            .map((r) => r.replacement)
            .join('');
          continue;
        }
        if (typeof child === 'string') {
          out[key] = await this.redactText(child, settings, tenantId, isClock(value, key, child));
          continue;
        }
        const nestedField = objectField || (key === 'value' && (value.type === 'Object' || value.type === 'Json'));
        out[key] = await this.redactValue(child, settings, tenantId, nestedField);
      }
      if (invalidJson) {
        out.valueRedacted = true;
        delete out.valueInfo;
        delete out.javaPreview;
      }
      return out;
    }
    return value;
  }

  private shouldDenyKey(key: string): boolean {
    const normalized = String(key || '').toLowerCase();
    return DEFAULT_DENY_KEYS.some((deny) => normalized.includes(deny));
  }

  private async redactText(text: string, settings: PiiSettings, tenantId: string, decodedClock = false): Promise<string> {
    if (!text) return text;
    // Opaque embedded content cannot be inspected as natural language.
    // Suppress it before cache lookup or external provider transmission.
    if (/^data:[^,]{0,128};base64,/i.test(text) || /^(?:JVBERi0|iVBORw0KGgo|\/9j\/|R0lGOD[dl]h|UklGR|rO0AB)/.test(text)
        || (text.length > INLINE_BASE64 && /^[a-zA-Z0-9+/]+=*$/.test(text))) {
      return buildRedactions([{ start: 0, end: text.length, type: 'SENSITIVE' }], settings.piiRedactionStyle)
        .map(r => r.replacement).join('');
    }
    const cacheKey = this.buildCacheKey(text, settings, tenantId, decodedClock);
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;

    const detections: PiiDetection[] = [];
    if (settings.piiRegexEnabled) {
      const local = await this.regexProvider.analyze(text);
      detections.push(...(decodedClock ? local.filter(d => !clockDigits(text, d)) : local));
    }

    if (settings.piiExternalProviderEnabled && settings.piiExternalProviderType) {
      const provider = this.providers[settings.piiExternalProviderType];
      if (provider && this.canSendExternal(text, settings.piiMaxPayloadSizeBytes)) {
        try {
          const external = await provider.analyze(text, this.toProviderOptions(settings));
          detections.push(...external.map((d): PiiDetection => ({ ...d, source: 'external' as const })));
        } catch {
          // External provider failure should not block regex-only redaction
        }
      }
    }

    const merged = mergeDetections(detections);
    if (!merged.length) {
      this.setCache(cacheKey, text);
      return text;
    }

    const redactions = buildRedactions(merged, settings.piiRedactionStyle);
    const redacted = applyRedactions(text, redactions);
    this.setCache(cacheKey, redacted);
    return redacted;
  }

  private canSendExternal(text: string, maxBytes: number): boolean {
    return Buffer.byteLength(text, 'utf8') <= maxBytes;
  }

  private toProviderOptions(settings: PiiSettings): PiiProviderOptions {
    return {
      endpoint: settings.piiExternalProviderEndpoint,
      authHeader: settings.piiExternalProviderAuthHeader,
      authToken: settings.piiExternalProviderAuthToken
        ? safeDecrypt(settings.piiExternalProviderAuthToken)
        : null,
      projectId: settings.piiExternalProviderProjectId,
      region: settings.piiExternalProviderRegion,
    };
  }

  private normalizeScopes(scopes: string[]): PiiScope[] {
    return (scopes || []).filter((scope): scope is PiiScope => VALID_SCOPES.includes(scope as PiiScope));
  }

  private buildCacheKey(text: string, settings: PiiSettings, tenantId: string, decodedClock: boolean): string {
    const signature = [
      decodedClock ? 'clock' : 'text',
      settings.piiRegexEnabled ? 'r1' : 'r0',
      settings.piiExternalProviderEnabled ? settings.piiExternalProviderType || 'none' : 'none',
      settings.piiRedactionStyle || '<TYPE>',
      settings.piiMaxPayloadSizeBytes,
    ].join(':');
    return `${tenantId}:${signature}:${hash(text)}`;
  }

  private setCache(key: string, value: string) {
    this.cache.set(key, value);
    if (this.cache.size > this.cacheLimit) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey) this.cache.delete(firstKey);
    }
  }
}

export const piiRedactionService = new PiiRedactionService();
