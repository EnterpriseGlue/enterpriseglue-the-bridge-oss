import { afterEach, describe, expect, it, vi } from 'vitest';
import { genericSamlService } from '@enterpriseglue/shared/services/platform-admin/GenericSamlService.js';
import { secretResolver } from '@enterpriseglue/shared/services/platform-admin/SecretResolver.js';
import { MOCK_SAML_REQUEST_ID, MockSamlIdentityProvider } from '../../../../test/identity-mocks/index.js';
import { createSamlSigningMaterial } from '../../../../test/identity-mocks/samlSigningMaterial.js';

const configuration = {
  entityId: 'enterpriseglue-ai',
  idpEntityId: 'https://saml-mock.example.test',
  callbackUrl: 'http://localhost:5173/api/auth/providers/saml/callback',
  ssoUrl: 'https://idp.example.test/sso',
  signingCertificateRef: 'EG_SAML_CERT',
  nameIdAttribute: 'urn:example:subject',
  emailAttribute: 'urn:example:email',
  groupAttribute: 'urn:example:groups',
};

describe('GenericSamlService', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    delete process.env.EG_SAML_PROTOCOL_CERT;
    delete process.env.EG_SAML_SP_PRIVATE_KEY;
    delete process.env.EG_SAML_SP_CERT;
  });

  it('resolves an IdP signing certificate with the matching SAML tenant and purpose', async () => {
    const provider = new MockSamlIdentityProvider();
    const resolve = vi.spyOn(secretResolver, 'resolveTenantStored').mockResolvedValue(provider.certificate());
    const tenantReference = 'ref:tenant-secret://v1/tenant-alpha/saml.idp_signing_certificate/version-1';

    await expect(genericSamlService.validatePostResponse({
      ...configuration,
      signingCertificateRef: tenantReference,
    }, provider.signedResponse(), MOCK_SAML_REQUEST_ID, {
      tenantId: 'tenant-alpha', correlationId: 'saml-tenant-secret-test',
    })).resolves.toMatchObject({ nameID: 'person@example.test' });
    expect(resolve).toHaveBeenCalledWith(tenantReference, {
      tenantId: 'tenant-alpha', purpose: 'saml.idp_signing_certificate', correlationId: 'saml-tenant-secret-test',
    });
  });

  it('normalizes configured SAML attributes for provider-neutral provisioning and mappings', () => {
    const result = genericSamlService.extractUserClaims(configuration, {
      'urn:example:subject': 'subject-123',
      'urn:example:email': 'Person@Example.test',
      'urn:example:groups': ['finance', 'workflow-admins'],
      givenName: 'Person',
      sn: 'Example',
    });

    expect(result).toEqual(expect.objectContaining({
      subjectId: 'subject-123',
      email: 'person@example.test',
      firstName: 'Person',
      lastName: 'Example',
      claims: expect.objectContaining({ sub: 'subject-123', email: 'person@example.test', groups: ['finance', 'workflow-admins'] }),
    }));
  });

  it('fails closed when a SAML assertion has no configured or standard email attribute', () => {
    const extract = () => genericSamlService.extractUserClaims(configuration, { 'urn:example:subject': 'subject-123' });
    expect(extract)
      .toThrow('SAML assertion must contain an email address');
    expect(extract).toThrow(expect.objectContaining({ code: 'missing_subject' }));
  });

  it('rejects SHA-1 SAML signature configuration', () => {
    expect(() => genericSamlService.extractUserClaims({ ...configuration, signatureAlgorithm: 'sha1' }, {
      'urn:example:subject': 'subject-123',
      'urn:example:email': 'person@example.test',
    })).toThrow('SAML signatureAlgorithm must be sha256 or sha512');
  });

  it('validates a signed SAML response from the protocol mock', async () => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();

    const profile = await genericSamlService.validatePostResponse({
      ...configuration,
      signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
    }, provider.signedResponse(), MOCK_SAML_REQUEST_ID);

    expect(profile).toMatchObject({
      nameID: 'person@example.test',
      role: 'operator',
      'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': ['payments', 'operations'],
    });
  });

  it('rejects a signed SAML assertion modified after signing', async () => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    const tampered = Buffer.from(
      Buffer.from(provider.signedResponse(), 'base64').toString('utf8').replace('payments', 'administrators'),
    ).toString('base64');

    await expect(genericSamlService.validatePostResponse({
      ...configuration,
      signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
    }, tampered, MOCK_SAML_REQUEST_ID)).rejects.toMatchObject({ code: 'invalid_signature' });
  });

  it('requires the configured certificate to rotate with SAML signing material', async () => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    provider.rotateSigningMaterial();
    const response = provider.signedResponse();

    await expect(genericSamlService.validatePostResponse({
      ...configuration,
      signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
    }, response, MOCK_SAML_REQUEST_ID)).rejects.toThrow(/signature/i);

    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    await expect(genericSamlService.validatePostResponse({
      ...configuration,
      signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
    }, response, MOCK_SAML_REQUEST_ID)).resolves.toMatchObject({ nameID: 'person@example.test' });

  });

  it.each([
    ['missing request correlation', { inResponseTo: null }],
    ['wrong request correlation', { inResponseTo: '_wrong_authentication_request_000000000000000000000000000001' }],
    ['wrong identity provider issuer', { issuer: 'https://another-idp.example.test' }],
  ])('rejects a signed response with %s', async (_label, options) => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    await expect(genericSamlService.validatePostResponse({
      ...configuration,
      signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
    }, provider.signedResponse(options), MOCK_SAML_REQUEST_ID)).rejects.toMatchObject({ code: 'invalid_signature' });
  });

  it('uses fresh signing material for each test provider instance', () => {
    const first = new MockSamlIdentityProvider();
    const second = new MockSamlIdentityProvider();

    expect(first.certificate()).not.toEqual(second.certificate());
  });

  it('validates an XML-signed IdP LogoutRequest before exposing its session identifiers', async () => {
    const provider = new MockSamlIdentityProvider();
    const serviceProvider = createSamlSigningMaterial();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    process.env.EG_SAML_SP_PRIVATE_KEY = serviceProvider.privateKey;
    process.env.EG_SAML_SP_CERT = serviceProvider.certificate;
    const logoutConfiguration = {
      ...configuration,
      signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
      sloUrl: 'https://idp.example.test/slo',
      logoutCallbackUrl: 'http://localhost:5173/api/auth/identity/identity.saml.main/saml/logout',
      requestSigningPrivateKeyRef: 'EG_SAML_SP_PRIVATE_KEY',
      requestSigningCertificateRef: 'EG_SAML_SP_CERT',
    };

    await expect(genericSamlService.validatePostLogoutRequest(logoutConfiguration, provider.signedLogoutRequest({
      nameID: 'subject-1', sessionIndex: 'provider-session-1',
    }))).resolves.toMatchObject({ nameID: 'subject-1', sessionIndex: 'provider-session-1', issuer: provider.issuer });
  });

  it('still requires a signed logout response when login response signing is optional', async () => {
    process.env.EG_SAML_PROTOCOL_CERT = new MockSamlIdentityProvider().certificate();
    const logout = '<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" InResponseTo="' + MOCK_SAML_REQUEST_ID + '"/>';
    await expect(genericSamlService.validatePostLogoutResponse({
      ...configuration, signingCertificateRef: 'EG_SAML_PROTOCOL_CERT', requireSignedResponse: false,
    }, Buffer.from(logout).toString('base64'), MOCK_SAML_REQUEST_ID)).rejects.toMatchObject({ code: 'invalid_signature' });
  });

  it('signs RP-initiated SAML LogoutRequest redirects and rejects unavailable signing keys', async () => {
    const provider = new MockSamlIdentityProvider();
    const serviceProvider = createSamlSigningMaterial();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    process.env.EG_SAML_SP_PRIVATE_KEY = serviceProvider.privateKey;
    const logoutConfiguration = {
      ...configuration,
      signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
      sloUrl: 'https://idp.example.test/slo',
      logoutCallbackUrl: 'http://localhost:5173/api/auth/identity/identity.saml.main/saml/logout',
      requestSigningPrivateKeyRef: 'EG_SAML_SP_PRIVATE_KEY',
    };
    const result = await genericSamlService.createLogoutRequest(logoutConfiguration, 'relay-state', {
      nameID: 'subject-1', nameIDFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified', sessionIndex: 'provider-session-1',
    }, MOCK_SAML_REQUEST_ID);
    const target = new URL(result!.url);
    expect(result!.requestId).toBe(MOCK_SAML_REQUEST_ID);
    expect(target.origin).toBe('https://idp.example.test');
    expect(target.searchParams.get('Signature')).toBeTruthy();
    expect(target.searchParams.get('SigAlg')).toContain('sha256');

    delete process.env.EG_SAML_SP_PRIVATE_KEY;
    await expect(genericSamlService.createLogoutRequest(logoutConfiguration, 'relay-state', {
      nameID: 'subject-1', nameIDFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
    })).rejects.toThrow(/secret reference is unavailable|private key reference is unavailable/i);
  });

});
