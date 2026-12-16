import { afterEach, describe, expect, it } from 'vitest';
import { config } from '@enterpriseglue/shared/config/index.js';
import { genericSamlService } from '@enterpriseglue/shared/services/platform-admin/GenericSamlService.js';
import { MOCK_SAML_REQUEST_ID, MockSamlHttpsServer, MockSamlIdentityProvider } from '../../identity-mocks/index.js';

const configuration = {
  entityId: 'enterpriseglue-ai',
  idpEntityId: 'https://saml-mock.example.test',
  callbackUrl: 'http://localhost:5173/api/auth/providers/saml/callback',
  ssoUrl: 'https://idp.example.test/sso',
  signingCertificateRef: 'EG_SAML_PROTOCOL_CERT',
  nameIdAttribute: 'urn:example:subject',
  emailAttribute: 'urn:example:email',
  groupAttribute: 'urn:example:groups',
};

describe('loopback SAML protocol mock', () => {
  let transport: MockSamlHttpsServer | null = null;
  const originalApiOrigin = config.publicApiOrigin;

  afterEach(async () => {
    config.publicApiOrigin = originalApiOrigin;
    delete process.env.EG_SAML_PROTOCOL_CERT;
    await transport?.stop();
    transport = null;
  });

  it('serves metadata and a signed browser-post response over an ephemeral loopback port', async () => {
    transport = new MockSamlHttpsServer();
    await transport.start();
    process.env.EG_SAML_PROTOCOL_CERT = transport.provider!.certificate();

    const metadata = await transport.fetch(`${transport.issuer}/metadata`);
    expect(metadata.status).toBe(200);
    await expect(metadata.text()).resolves.toContain('SingleSignOnService');

    const sso = await transport.fetch(`${transport.issuer}/sso?RelayState=state-1`);
    const html = await sso.text();
    const response = html.match(/name="SAMLResponse" value="([^"]+)"/)?.[1];
    expect(response).toBeTruthy();
    expect(html).toContain('name="RelayState" value="state-1"');

    await expect(genericSamlService.validatePostResponse({
      ...configuration,
      ssoUrl: `${transport.issuer}/sso`,
      idpEntityId: transport.issuer,
    }, response!, MOCK_SAML_REQUEST_ID)).resolves.toMatchObject({ nameID: 'person@example.test', role: 'operator' });
  });

  it('requires both signatures by default and allows only the configured provider to omit the response signature', async () => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    const assertionOnly = provider.signedResponse({ signResponse: false });
    const optional = { ...configuration, requireSignedResponse: false };
    const validate = (config: Record<string, unknown>, response: string) =>
      genericSamlService.validatePostResponse(config, response, MOCK_SAML_REQUEST_ID);

    await expect(validate(configuration, assertionOnly)).rejects.toMatchObject({ code: 'invalid_signature' });
    await expect(validate(optional, assertionOnly)).resolves.toMatchObject({ nameID: 'person@example.test', role: 'operator' });
    await expect(validate(optional, provider.signedResponse())).resolves.toMatchObject({ nameID: 'person@example.test' });
    await expect(validate({ ...configuration, requireSignedResponse: true }, assertionOnly)).rejects.toThrow();
    await expect(validate({ ...configuration, requireSignedResponse: 'false' }, assertionOnly)).rejects.toThrow();
    for (const signResponse of [true, false]) {
      await expect(validate(optional, provider.signedResponse({ signResponse, signAssertion: false })))
        .rejects.toMatchObject({ code: 'invalid_signature' });
    }
  });

  it('rejects empty or non-login POSTs even when response signing is optional', async () => {
    process.env.EG_SAML_PROTOCOL_CERT = new MockSamlIdentityProvider().certificate();
    const optional = { ...configuration, requireSignedResponse: false };
    const logout = '<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"/>';
    for (const response of ['', Buffer.from(logout).toString('base64')]) {
      await expect(genericSamlService.validatePostResponse(optional, response, MOCK_SAML_REQUEST_ID))
        .rejects.toMatchObject({ code: 'invalid_signature' });
    }
  });

  it('rejects invalid signatures and inconsistent unsigned envelopes even when response signing is optional', async () => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    const optional = { ...configuration, requireSignedResponse: false };
    const decode = (signed: boolean) => Buffer.from(provider.signedResponse({ signResponse: signed }), 'base64').toString('utf8');
    const unsigned = decode(false);
    const signed = decode(true);
    for (const xml of [
      // Only the envelope changes. The assertion still carries a valid signature.
      signed.replace('ID="_response-', 'ID="_changed-'),
      signed.replace('Version="2.0"', 'Version="2.1"'),
      unsigned.replace('payments', 'administrators'),
      unsigned.replace('Destination="', 'Destination="https://other.example.test/'),
      unsigned.replace('status:Success', 'status:Responder'),
      unsigned.replace(configuration.idpEntityId, 'https://other.example.test'),
      unsigned.replace(MOCK_SAML_REQUEST_ID, '_unknown_request_00000000000000000000000000000000'),
    ]) {
      await expect(genericSamlService.validatePostResponse(optional, Buffer.from(xml).toString('base64'), MOCK_SAML_REQUEST_ID))
        .rejects.toMatchObject({ code: 'invalid_signature' });
    }
    provider.rotateSigningMaterial();
    await expect(genericSamlService.validatePostResponse(optional, provider.signedResponse({ signResponse: false }), MOCK_SAML_REQUEST_ID))
      .rejects.toMatchObject({ code: 'invalid_signature' });
  });

  it.each([
    ['wrong issuer', { assertionIssuer: 'https://other.example.test' }],
    ['wrong recipient', { confirmations: [{ recipient: 'https://other.example.test/callback' }] }],
    ['missing request', { confirmations: [{ requestId: null }] }],
    ['wrong request', { confirmations: [{ requestId: '_other_request_00000000000000000000000000000000000' }] }],
    ['non-bearer method', { confirmations: [{ method: 'urn:oasis:names:tc:SAML:2.0:cm:holder-of-key' }] }],
    ['missing expiry', { confirmations: [{ expires: null }] }],
    ['split recipient and request', { confirmations: [{ recipient: 'https://other.example.test' }, { requestId: null }] }],
    ['expired matching confirmation', { confirmations: [{ recipient: 'https://other.example.test' }, { expires: new Date(0) }] }],
    ['wrong audience', { audience: 'another-service' }],
    ['expired assertion', { notBefore: new Date(0), notOnOrAfter: new Date(1000) }],
  ])('rejects a signed assertion with %s even when the unsigned envelope matches', async (_label, options) => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    const response = provider.signedResponse({ ...options, signResponse: false });
    await expect(genericSamlService.validatePostResponse({ ...configuration, requireSignedResponse: false }, response, MOCK_SAML_REQUEST_ID))
      .rejects.toMatchObject({ code: 'invalid_signature' });
  });

  it('accepts a signed assertion addressed to the configured API origin', async () => {
    config.publicApiOrigin = 'https://api.example.test';
    const callbackUrl = `${config.publicApiOrigin}/api/auth/providers/saml/callback`;
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();
    const apiConfiguration = { ...configuration, callbackUrl };

    await expect(genericSamlService.validatePostResponse(apiConfiguration, provider.signedResponse({ callbackUrl }), MOCK_SAML_REQUEST_ID))
      .resolves.toMatchObject({ nameID: 'person@example.test' });
    await expect(genericSamlService.validatePostResponse(apiConfiguration, provider.signedResponse(), MOCK_SAML_REQUEST_ID))
      .rejects.toThrow();
  });

  it('applies in-process subject and multi-valued group changes to the next browser-post assertion', async () => {
    transport = new MockSamlHttpsServer();
    await transport.start();
    transport.provider!.setAttributes({
      nameID: 'changed@example.test',
      'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': ['operations', 'payments'],
      role: ['operator', 'reviewer'],
    });
    process.env.EG_SAML_PROTOCOL_CERT = transport.provider!.certificate();

    const html = await (await transport.fetch(`${transport.issuer}/sso`)).text();
    const response = html.match(/name="SAMLResponse" value="([^"]+)"/)?.[1];
    const profile = await genericSamlService.validatePostResponse({
      ...configuration,
      ssoUrl: `${transport.issuer}/sso`, idpEntityId: transport.issuer,
    }, response!, MOCK_SAML_REQUEST_ID);

    expect(profile).toMatchObject({
      nameID: 'changed@example.test',
      role: ['operator', 'reviewer'],
      'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': ['operations', 'payments'],
    });
  });

  it.each([
    ['a wrong audience', { audience: 'another-service' }],
    ['a wrong recipient', { callbackUrl: 'https://other.example.test/saml/callback' }],
    ['an expired assertion', { notBefore: new Date(Date.now() - 420_000), notOnOrAfter: new Date(Date.now() - 360_000) }],
  ])('rejects a correctly signed assertion with %s', async (_label, options) => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();

    await expect(genericSamlService.validatePostResponse(configuration, provider.signedResponse(options), MOCK_SAML_REQUEST_ID))
      .rejects.toThrow();
  });

  it('normalizes a missing NameID through the configured immutable email attribute', async () => {
    const provider = new MockSamlIdentityProvider();
    provider.setAttributes({ nameID: '', 'urn:example:email': 'NoNameId@Example.test' });
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();

    const profile = await genericSamlService.validatePostResponse(configuration, provider.signedResponse(), MOCK_SAML_REQUEST_ID);
    expect(genericSamlService.extractUserClaims(configuration, profile)).toMatchObject({
      subjectId: 'NoNameId@Example.test',
      email: 'nonameid@example.test',
    });
  });

  it('rejects malformed SAML before a profile can be produced', async () => {
    const provider = new MockSamlIdentityProvider();
    process.env.EG_SAML_PROTOCOL_CERT = provider.certificate();

    await expect(genericSamlService.validatePostResponse(configuration, Buffer.from('<not-saml/>').toString('base64'), MOCK_SAML_REQUEST_ID))
      .rejects.toThrow();
  });
});
