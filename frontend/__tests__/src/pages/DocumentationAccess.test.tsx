import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DocumentationAccess from '@src/pages/DocumentationAccess';
import Signup from '@src/pages/Signup';
import CloudEmailAuth from '@src/pages/CloudEmailAuth';
import { apiClient } from '@src/shared/api/client';
import { useAuth } from '@src/shared/hooks/useAuth';
import { accountDestination, getDocumentationRequest } from '@src/utils/documentationAccess';
import userEvent from '@testing-library/user-event';
vi.mock('@src/shared/api/client', () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@src/shared/hooks/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('@src/shared/components/PublicAuthShell', () => ({ default: ({ title, description, children }: { title: string; description: string; children: React.ReactNode }) => <><h1>{title}</h1><p>{description}</p>{children}</> }));
vi.mock('@src/enterprise/extensionRegistry', () => ({ isMultiTenantEnabled: () => false }));
const browserRequest = `?state=${'s'.repeat(43)}&challenge=${'c'.repeat(43)}`;
beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); vi.mocked(apiClient.get).mockResolvedValue([{ id: 'google', displayName: 'Google', protocol: 'oidc' }]); vi.mocked(apiClient.post).mockResolvedValue({}); vi.mocked(useAuth).mockReturnValue({ isAuthenticated: false, isLoading: false } as ReturnType<typeof useAuth>); });
describe('documentation-only account entry', () => {
  it('offers existing account methods without requesting organization provisioning', async () => {
    render(<MemoryRouter initialEntries={[`/documentation/access${browserRequest}`]}><DocumentationAccess /></MemoryRouter>);
    expect(screen.getByText(/Documentation is free/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Continue with email' })).toHaveAttribute('href', '/signup/email?intent=documentation');
    expect(screen.getByRole('link', { name: 'Log in with a passkey' })).toHaveAttribute('href', '/signup/email/signin?intent=documentation');
    expect(apiClient.post).not.toHaveBeenCalled();
    expect(apiClient.get).toHaveBeenCalledWith('/api/auth/cloud-signup/providers');
  });
  it('uses the configured staging documentation origin without an organization route when browser context is missing', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ documentationOrigin: 'https://docs.staging.enterpriseglue.ai' });
    render(<MemoryRouter initialEntries={['/documentation/access']}><DocumentationAccess /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Open documentation' })).toHaveAttribute('href', 'https://docs.staging.enterpriseglue.ai');
    expect(apiClient.get).toHaveBeenCalledExactlyOnceWith('/api/auth/documentation/configuration');
    expect(apiClient.post).not.toHaveBeenCalled();
  });
  it('starts the subscriber handoff from the configured origin for a verified signed-in reader', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ documentationOrigin: 'https://docs.staging.enterpriseglue.ai' });
    vi.mocked(useAuth).mockReturnValue({ isAuthenticated: true, isLoading: false,
      user: { isEmailVerified: true, mustResetPassword: false },
    } as ReturnType<typeof useAuth>);
    render(<MemoryRouter initialEntries={['/documentation/access']}><DocumentationAccess /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Open documentation' })).toHaveAttribute('href',
      'https://docs.staging.enterpriseglue.ai/?account=1');
  });
  it.each([
    { path: '/cloud/onboarding', allowed: true, visible: true },
    { path: undefined, allowed: true, visible: false },
    { path: '/cloud/onboarding', allowed: false, visible: false },
  ])('shows a separate organization action only for a registered, authorized route ($visible)', async ({ path, allowed, visible }) => {
    vi.mocked(apiClient.get).mockResolvedValue({ documentationOrigin: 'https://docs.staging.enterpriseglue.ai' });
    vi.mocked(useAuth, { partial: true, deep: true }).mockReturnValue({ isAuthenticated: true, isLoading: false,
      user: { isEmailVerified: true, email: 'reader@example.test' },
      hasPlatformPermission: () => allowed,
    });
    render(<MemoryRouter initialEntries={['/documentation/access?view=account']}><DocumentationAccess onboardingPath={path} /></MemoryRouter>);
    await screen.findByRole('link', { name: 'Back to documentation' });
    const action = screen.queryByRole('link', { name: 'Request an organization' });
    if (visible) expect(action).toHaveAttribute('href', '/cloud/onboarding?new=1');
    else expect(action).not.toBeInTheDocument();
    expect(apiClient.post).not.toHaveBeenCalled();
  });
  it('keeps a documentation request across the identity-provider redirect without accepting external destinations', () => {
    const first = getDocumentationRequest(browserRequest); expect(first).not.toBeNull();
    expect(getDocumentationRequest('')).toEqual(first);
    expect(accountDestination(true)).toBe('/documentation/access');
    expect(getDocumentationRequest('?state=bad&challenge=bad&returnTo=https://other.test')).toBeNull();
  });
  it('uses documentation copy and preserves the account-only email method', async () => {
    render(<MemoryRouter initialEntries={['/signup?intent=documentation']}><Routes><Route path='/signup' element={<Signup />} /><Route path='/documentation/access' element={<DocumentationAccess />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Continue with email' })).toHaveAttribute('href', '/signup/email?intent=documentation');
    expect(screen.getByRole('heading', { name: 'Continue to EnterpriseGlue' })).toBeInTheDocument();
    expect(screen.queryByText(/then create your EnterpriseGlue organization/)).not.toBeInTheDocument();
  });
  it('carries documentation intent into email verification without a provisioning request', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ siteKey: null });
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/signup/email?intent=documentation']}><CloudEmailAuth /></MemoryRouter>);
    const submit = screen.getByRole('button', { name: 'Continue with email' });
    await user.type(screen.getByRole('textbox', { name: 'Email address' }), 'reader@example.test');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith('/api/auth/cloud-signup/email/request', { email: 'reader@example.test', intent: 'documentation' });
  });
});
