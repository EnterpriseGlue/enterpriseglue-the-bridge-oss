import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { secretResolver } from './SecretResolver.js';
import { classifyIdentityProviderFailure } from './IdentityProviderFailure.js';
import { validateIdentityProviderCallbackUrl, validateIdentityProviderEndpointUrl, validateIdentityProviderSamlLogoutCallbackUrl } from './IdentityProviderEndpointPolicy.js';

const require = createRequire(import.meta.url);
const nodeSaml = require('@node-saml/node-saml');
const { parseDomFromString, xpath } = require('@node-saml/node-saml/lib/xml.js') as typeof import('@node-saml/node-saml/lib/xml.js');
const acceptedClockSkewMs = 300_000;

type SamlProfile = Record<string, unknown>;
type SignatureAlgorithm = 'sha256' | 'sha512';

export interface GenericSamlProviderConfiguration {
  entityId: string;
  idpEntityId: string;
  callbackUrl: string;
  ssoUrl: string;
  signingCertificateRef: string;
  signatureAlgorithm: SignatureAlgorithm;
  requireSignedResponse?: boolean;
  sloUrl?: string;
  logoutCallbackUrl?: string;
  requestSigningPrivateKeyRef?: string;
  requestSigningCertificateRef?: string;
  requestedAuthnContext: string[];
  mfaAuthnContextValues: string[];
  nameIdAttribute?: string;
  emailAttribute?: string;
  groupAttribute?: string;
}

export interface GenericSamlUserClaims {
  subjectId: string;
  email: string;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  directoryTenantId: string | null;
  claims: Record<string, unknown>;
}

function required(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`SAML ${field} is required`);
  return value.trim();
}

function normalizePemCertificate(input: string): string {
  const trimmed = input.trim();
  if (trimmed.includes('BEGIN CERTIFICATE')) return trimmed.replace(/\r\n/g, '\n');
  const body = trimmed.replace(/\s+/g, '');
  const lines = body.match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`;
}

function values(value: unknown): string[] {
  const source = Array.isArray(value) ? value : value == null ? [] : [value];
  return Array.from(new Set(source.map((entry) => String(entry).trim()).filter(Boolean)));
}

function first(profile: SamlProfile, ...keys: Array<string | undefined>): string | null {
  for (const key of keys) {
    if (!key) continue;
    const value = values(profile[key])[0];
    if (value) return value;
  }
  return null;
}

function configuration(raw: Record<string, unknown>): GenericSamlProviderConfiguration & { requireSignedResponse: boolean } {
  if (raw.requireSignedResponse !== undefined && typeof raw.requireSignedResponse !== 'boolean') {
    throw new Error('SAML requireSignedResponse must be a boolean');
  }
  if (raw.signatureAlgorithm !== undefined && raw.signatureAlgorithm !== 'sha256' && raw.signatureAlgorithm !== 'sha512') {
    throw new Error('SAML signatureAlgorithm must be sha256 or sha512');
  }
  const signatureAlgorithm: SignatureAlgorithm = raw.signatureAlgorithm === 'sha512' ? 'sha512' : 'sha256';
  const sloUrl = typeof raw.sloUrl === 'string' && raw.sloUrl.trim()
    ? validateIdentityProviderEndpointUrl(raw.sloUrl, 'SAML sloUrl', ['https:']).toString()
    : undefined;
  const logoutCallbackUrl = typeof raw.logoutCallbackUrl === 'string' && raw.logoutCallbackUrl.trim()
    ? validateIdentityProviderSamlLogoutCallbackUrl(raw.logoutCallbackUrl).toString()
    : undefined;
  const requestSigningPrivateKeyRef = typeof raw.requestSigningPrivateKeyRef === 'string' && raw.requestSigningPrivateKeyRef.trim()
    ? raw.requestSigningPrivateKeyRef.trim()
    : undefined;
  if (sloUrl && !logoutCallbackUrl) throw new Error('SAML logoutCallbackUrl is required when sloUrl is configured');
  if (sloUrl && !requestSigningPrivateKeyRef) throw new Error('SAML requestSigningPrivateKeyRef is required when sloUrl is configured');
  return {
    entityId: required(raw.entityId, 'entityId'),
    idpEntityId: required(raw.idpEntityId, 'idpEntityId'),
    callbackUrl: validateIdentityProviderCallbackUrl(required(raw.callbackUrl, 'callbackUrl'), 'saml').toString(),
    ssoUrl: validateIdentityProviderEndpointUrl(required(raw.ssoUrl, 'ssoUrl'), 'SAML ssoUrl', ['https:']).toString(),
    signingCertificateRef: required(raw.signingCertificateRef, 'signingCertificateRef'),
    signatureAlgorithm,
    requireSignedResponse: raw.requireSignedResponse !== false,
    sloUrl,
    logoutCallbackUrl,
    requestSigningPrivateKeyRef,
    requestSigningCertificateRef: typeof raw.requestSigningCertificateRef === 'string' && raw.requestSigningCertificateRef.trim()
      ? raw.requestSigningCertificateRef.trim()
      : undefined,
    requestedAuthnContext: Array.isArray(raw.requestedAuthnContext)
      ? raw.requestedAuthnContext.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())).slice(0, 20)
      : [],
    mfaAuthnContextValues: Array.isArray(raw.mfaAuthnContextValues)
      ? raw.mfaAuthnContextValues.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())).slice(0, 20)
      : [],
    nameIdAttribute: typeof raw.nameIdAttribute === 'string' ? raw.nameIdAttribute.trim() || undefined : undefined,
    emailAttribute: typeof raw.emailAttribute === 'string' ? raw.emailAttribute.trim() || undefined : undefined,
    groupAttribute: typeof raw.groupAttribute === 'string' ? raw.groupAttribute.trim() || undefined : undefined,
  };
}

function records(value: unknown): Array<Record<string, unknown>> {
  const source = Array.isArray(value) ? value : [value];
  return source.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
}

/**
 * With wantAuthnResponseSigned disabled, node-saml can fall back to a valid
 * assertion even when the response signature is invalid. Use its own parser
 * to allow only an absent signature. Never take claims from this unverified DOM.
 */
async function isUnsignedLoginResponse(encoded: string, config: GenericSamlProviderConfiguration): Promise<boolean> {
  const document = await parseDomFromString(Buffer.from(encoded, 'base64').toString('utf8'));
  const response = document.documentElement;
  const protocol = 'urn:oasis:names:tc:SAML:2.0:protocol';
  if (response.localName !== 'Response' || response.namespaceURI !== protocol) {
    throw new Error('Expected a SAML authentication response');
  }
  if (xpath.selectElements(response, "./*[local-name()='Signature']").length) return false;

  if (response.hasAttribute('Destination') && response.getAttribute('Destination') !== config.callbackUrl) {
    throw new Error('SAML response destination does not match the callback URL');
  }
  const issuers = xpath.selectElements(response, "./*[local-name()='Issuer']");
  if (issuers.length > 1 || (issuers.length === 1 && issuers[0].textContent !== config.idpEntityId)) {
    throw new Error('SAML response issuer does not match the configured identity provider');
  }
  const statuses = xpath.selectElements(response, "./*[local-name()='Status']");
  const codes = xpath.selectElements(response, "./*[local-name()='Status']/*[local-name()='StatusCode']");
  if (statuses.length !== 1 || statuses[0].namespaceURI !== protocol || codes.length !== 1
    || codes[0].namespaceURI !== protocol || codes[0].getAttribute('Value') !== 'urn:oasis:names:tc:SAML:2.0:status:Success') {
    throw new Error('Expected a successful SAML authentication response');
  }
  return true;
}

/** Bind the signed assertion to this ACS and request in the same subject confirmation. */
function requireExpectedRecipientAndRequest(profile: SamlProfile, callbackUrl: string, expectedRequestId: string, unsignedResponse: boolean): void {
  if (profile.inResponseTo !== expectedRequestId) {
    throw new Error('SAML response does not match the issued authentication request');
  }
  const getAssertion = profile.getAssertion;
  if (typeof getAssertion !== 'function') throw new Error('SAML response did not include a validated assertion');
  const assertion = getAssertion();
  const parsedAssertions = records(assertion).flatMap((entry) => records(entry.Assertion));
  const confirmations = parsedAssertions
    .flatMap((entry) => records(entry.Subject))
    .flatMap((subject) => records(subject.SubjectConfirmation));
  const now = Date.now();
  const matches = confirmations.some((confirmation) => {
    if (unsignedResponse && records(confirmation.$)[0]?.Method !== 'urn:oasis:names:tc:SAML:2.0:cm:bearer') return false;
    return records(confirmation.SubjectConfirmationData).some((data) => {
      const attributes = records(data.$)[0];
      if (attributes?.Recipient !== callbackUrl || attributes.InResponseTo !== expectedRequestId) return false;
      if (!unsignedResponse) return true;
      // node-saml may have checked the timestamps of a different confirmation.
      const { NotOnOrAfter, NotBefore } = attributes;
      return typeof NotOnOrAfter === 'string' && Date.parse(NotOnOrAfter) > now - acceptedClockSkewMs
        && (NotBefore === undefined || (typeof NotBefore === 'string' && Date.parse(NotBefore) <= now + acceptedClockSkewMs));
    });
  });
  if (!matches) throw new Error('SAML subject confirmation does not match the callback URL and authentication request');
}

function requestCorrelationCache(expectedRequestId: string) {
  return {
    async saveAsync(key: string, value: string) {
      return key === expectedRequestId ? { value, createdAt: Date.now() } : null;
    },
    async getAsync(key: string) {
      return key === expectedRequestId ? new Date().toISOString() : null;
    },
    async removeAsync(key: string | null) {
      return key === expectedRequestId ? key : null;
    },
  };
}

async function resolveSamlSecret(
  reference: string | undefined,
  purpose: 'saml.idp_signing_certificate' | 'saml.request_signing_private_key' | 'saml.request_signing_certificate',
  context?: { tenantId?: string | null; correlationId?: string },
): Promise<string | null> {
  if (!reference) return null;
  const stored = reference.startsWith('ref:') ? reference : `ref:${reference}`;
  if (!stored.includes('tenant-secret://')) return secretResolver.resolveStored(stored);
  if (!context?.tenantId) throw new Error('SAML tenant secret context is unavailable');
  return secretResolver.resolveTenantStored(stored, {
    tenantId: context.tenantId,
    purpose,
    ...(context.correlationId ? { correlationId: context.correlationId } : {}),
  });
}

async function clientOptions(
  raw: Record<string, unknown>,
  expectedRequestId: string,
  secretContext?: { tenantId?: string | null; correlationId?: string },
) {
  if (!/^_[A-Za-z0-9_-]{32,160}$/.test(expectedRequestId)) throw new Error('SAML authentication request id is invalid');
  const config = configuration(raw);
  const certificate = await resolveSamlSecret(config.signingCertificateRef, 'saml.idp_signing_certificate', secretContext);
  if (!certificate) throw new Error('SAML signing certificate reference is unavailable');
  const requestSigningPrivateKey = config.requestSigningPrivateKeyRef
    ? await resolveSamlSecret(config.requestSigningPrivateKeyRef, 'saml.request_signing_private_key', secretContext)
    : null;
  const requestSigningCertificate = config.requestSigningCertificateRef
    ? await resolveSamlSecret(config.requestSigningCertificateRef, 'saml.request_signing_certificate', secretContext)
    : null;
  if (config.sloUrl && !requestSigningPrivateKey) throw new Error('SAML request-signing private key reference is unavailable');
  return {
    config,
    options: {
      issuer: config.entityId,
      callbackUrl: config.callbackUrl,
      entryPoint: config.ssoUrl,
      idpIssuer: config.idpEntityId,
      idpCert: normalizePemCertificate(certificate),
      signatureAlgorithm: config.signatureAlgorithm,
      validateInResponseTo: 'always',
      requestIdExpirationPeriodMs: 10 * 60 * 1000,
      cacheProvider: requestCorrelationCache(expectedRequestId),
      generateUniqueId: () => expectedRequestId,
      acceptedClockSkewMs,
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: true,
      ...(config.sloUrl ? { logoutUrl: config.sloUrl } : {}),
      ...(requestSigningPrivateKey ? { privateKey: requestSigningPrivateKey } : {}),
      ...(requestSigningCertificate ? { publicCert: normalizePemCertificate(requestSigningCertificate) } : {}),
      disableRequestedAuthnContext: config.requestedAuthnContext.length === 0,
      ...(config.requestedAuthnContext.length > 0 ? { authnContext: config.requestedAuthnContext } : {}),
    },
  };
}

/** Authorization and logout always use the strict client. */
async function client(
  raw: Record<string, unknown>,
  expectedRequestId: string,
  secretContext?: { tenantId?: string | null; correlationId?: string },
) {
  const { config, options } = await clientOptions(raw, expectedRequestId, secretContext);
  return { config, saml: new nodeSaml.SAML(options) };
}

export class GenericSamlService {
  async createAuthorizationRequest(raw: Record<string, unknown>, relayState: string, requestId: string, secretContext?: { tenantId?: string | null; correlationId?: string }): Promise<{ url: string; entryPoint: string }> {
    try {
      const { config, saml } = await client(raw, requestId, secretContext);
      return { url: await saml.getAuthorizeUrlAsync(relayState, undefined, {}), entryPoint: config.ssoUrl };
    } catch (error) { throw classifyIdentityProviderFailure(error); }
  }

  async validatePostResponse(raw: Record<string, unknown>, samlResponse: string, expectedRequestId: string, secretContext?: { tenantId?: string | null; correlationId?: string }): Promise<SamlProfile> {
    try {
      const { config, options } = await clientOptions(raw, expectedRequestId, secretContext);
      // Only the saved sign-in policy permits an unsigned envelope. A signature
      // present on an optional response still triggers strict verification.
      const unsignedResponse = !config.requireSignedResponse && await isUnsignedLoginResponse(samlResponse, config);
      const saml = new nodeSaml.SAML({ ...options, wantAuthnResponseSigned: !unsignedResponse });
      const { profile, loggedOut } = await saml.validatePostResponseAsync({ SAMLResponse: samlResponse });
      if (loggedOut) throw new Error('Unexpected SAML logout response');
      if (!profile) throw new Error('SAML assertion did not contain a profile');
      const normalizedProfile = profile as SamlProfile;
      if (normalizedProfile.issuer !== config.idpEntityId) throw new Error('SAML assertion issuer does not match the configured identity provider');
      requireExpectedRecipientAndRequest(normalizedProfile, config.callbackUrl, expectedRequestId, unsignedResponse);
      return normalizedProfile;
    } catch (error) { throw classifyIdentityProviderFailure(error, 'invalid_signature'); }
  }

  extractUserClaims(raw: Record<string, unknown>, profile: SamlProfile): GenericSamlUserClaims {
    try {
      const config = configuration(raw);
      const nameId = first(profile, config.nameIdAttribute, 'nameID', 'nameId', 'NameID');
      const email = first(profile, config.emailAttribute, 'email', 'mail', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress') || (nameId?.includes('@') ? nameId : null);
      if (!email) throw new Error('SAML assertion must contain an email address');
      const subjectId = nameId || first(profile, 'oid', 'http://schemas.microsoft.com/identity/claims/objectidentifier') || email;
      const groups = values(profile[config.groupAttribute || 'groups']);
      const claims: Record<string, unknown> = { ...profile, sub: subjectId, email: email.toLowerCase() };
      if (groups.length) claims.groups = groups;
      return {
        subjectId,
        email: email.toLowerCase(),
        displayName: first(profile, 'name', 'displayName', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name'),
        firstName: first(profile, 'given_name', 'givenName', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname'),
        lastName: first(profile, 'family_name', 'surname', 'sn', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname'),
        directoryTenantId: first(profile, 'tid', 'tenantid', 'http://schemas.microsoft.com/identity/claims/tenantid'),
        claims,
      };
    } catch (error) { throw classifyIdentityProviderFailure(error, 'missing_subject'); }
  }

  authenticationAssurance(raw: Record<string, unknown>, profile: SamlProfile): { mfaVerified: boolean; authnContext: string[] } {
    const config = configuration(raw);
    const getAssertion = profile.getAssertion;
    const assertion = typeof getAssertion === 'function' ? getAssertion() : null;
    const authnContext = records(assertion).flatMap((entry) => records(entry.Assertion))
      .flatMap((entry) => records(entry.AuthnStatement))
      .flatMap((entry) => records(entry.AuthnContext))
      .flatMap((entry) => records(entry.AuthnContextClassRef))
      .map((entry) => entry._)
      .filter((entry): entry is string => typeof entry === 'string' && Boolean(entry));
    return {
      mfaVerified: config.mfaAuthnContextValues.length > 0
        && authnContext.some((value) => config.mfaAuthnContextValues.includes(value)),
      authnContext,
    };
  }

  async createLogoutRequest(
    raw: Record<string, unknown>,
    relayState: string,
    profile: { nameID: string; nameIDFormat: string; sessionIndex?: string },
    correlatedRequestId?: string,
    secretContext?: { tenantId?: string | null; correlationId?: string },
  ): Promise<{ url: string; requestId: string } | null> {
    const requestId = correlatedRequestId || `_${randomBytes(32).toString('base64url')}`;
    try {
      const { config, saml } = await client(raw, requestId, secretContext);
      if (!config.sloUrl) return null;
      return { url: await saml.getLogoutUrlAsync(profile, relayState, {}), requestId };
    } catch (error) { throw classifyIdentityProviderFailure(error); }
  }

  /** Accepts only XML-signed HTTP-POST LogoutRequest messages from the configured IdP. */
  async validatePostLogoutRequest(raw: Record<string, unknown>, samlRequest: string, secretContext?: { tenantId?: string | null; correlationId?: string }): Promise<SamlProfile> {
    const requestId = `_${randomBytes(32).toString('base64url')}`;
    try {
      const { config, saml } = await client(raw, requestId, secretContext);
      if (!config.sloUrl) throw new Error('SAML single logout is not configured');
      const { profile, loggedOut } = await saml.validatePostRequestAsync({ SAMLRequest: samlRequest });
      if (!loggedOut || !profile || profile.issuer !== config.idpEntityId) throw new Error('Invalid SAML LogoutRequest');
      return profile as SamlProfile;
    } catch (error) { throw classifyIdentityProviderFailure(error, 'invalid_signature'); }
  }

  async createLogoutResponse(raw: Record<string, unknown>, request: SamlProfile, relayState: string, secretContext?: { tenantId?: string | null; correlationId?: string }): Promise<string> {
    const requestId = `_${randomBytes(32).toString('base64url')}`;
    try {
      const { config, saml } = await client(raw, requestId, secretContext);
      if (!config.sloUrl) throw new Error('SAML single logout is not configured');
      return await saml.getLogoutResponseUrlAsync(request, relayState, {}, true);
    } catch (error) { throw classifyIdentityProviderFailure(error); }
  }

  async validateRedirectLogoutResponse(
    raw: Record<string, unknown>,
    query: Record<string, unknown>,
    originalQuery: string,
    expectedRequestId: string,
    secretContext?: { tenantId?: string | null; correlationId?: string },
  ): Promise<void> {
    try {
      if (typeof query.Signature !== 'string' || typeof query.SigAlg !== 'string') throw new Error('SAML Redirect LogoutResponse must be signed');
      const { saml } = await client(raw, expectedRequestId, secretContext);
      const { loggedOut } = await saml.validateRedirectAsync(query, originalQuery);
      if (!loggedOut) throw new Error('Invalid SAML LogoutResponse');
    } catch (error) { throw classifyIdentityProviderFailure(error, 'invalid_signature'); }
  }

  async validatePostLogoutResponse(raw: Record<string, unknown>, samlResponse: string, expectedRequestId: string, secretContext?: { tenantId?: string | null; correlationId?: string }): Promise<void> {
    try {
      const { saml } = await client(raw, expectedRequestId, secretContext);
      const { loggedOut } = await saml.validatePostResponseAsync({ SAMLResponse: samlResponse });
      if (!loggedOut) throw new Error('Invalid SAML LogoutResponse');
    } catch (error) { throw classifyIdentityProviderFailure(error, 'invalid_signature'); }
  }
}

export const genericSamlService = new GenericSamlService();
