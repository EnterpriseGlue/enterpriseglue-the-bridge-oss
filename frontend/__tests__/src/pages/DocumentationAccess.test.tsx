import '../account-entry-fixture';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation, useNavigationType } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installAccountPanels } from '@src/enterprise/accountPanels';
import DocumentationAccess from '@src/pages/DocumentationAccess';
import Signup from '@src/pages/Signup';
import CloudEmailAuth from '@src/pages/CloudEmailAuth';
import { apiClient } from '@src/shared/api/client';
import { useAuth } from '@src/shared/hooks/useAuth';
import { accountDestination, getDocumentationRequest } from '@src/utils/documentationAccess';
import userEvent from '@testing-library/user-event';
vi.mock('@src/shared/api/client', async (importOriginal) => ({ ...await importOriginal<typeof import('@src/shared/api/client')>(), apiClient: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@src/shared/hooks/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('@src/shared/components/PublicAuthShell', () => ({ default: ({ title, description, children }: { title: string; description: string; children: React.ReactNode }) => <><h1>{title}</h1><p>{description}</p>{children}</> }));
vi.mock('@src/enterprise/extensionRegistry', () => ({ isMultiTenantEnabled: () => false }));
const reader = {
  id: 'reader', email: 'reader@example.test', platformRole: 'user' as const,
  isActive: true, isEmailVerified: true, mustResetPassword: false, createdAt: 1,
};
const auth = vi.mocked(useAuth, { partial: true });
const browserRequest = `?state=${'s'.repeat(43)}&challenge=${'c'.repeat(43)}`;
beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); vi.mocked(apiClient.get).mockResolvedValue([{ id: 'google', displayName: 'Google', protocol: 'oidc' }]); vi.mocked(apiClient.post).mockResolvedValue({}); auth.mockReturnValue({ isAuthenticated: false, isLoading: false }); });
describe('documentation-only account entry', () => {
  it.each([
    { overrides: { isEmailVerified: false }, action: 'Verify your email address' },
    { overrides: { mustResetPassword: true }, action: 'Complete required password reset' },
  ])('keeps the required action ahead of settings ($action)', async ({ overrides, action }) => {
    auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: { ...reader, ...overrides } });
    vi.mocked(apiClient.get).mockResolvedValue({ documentationOrigin: 'https://docs.example.test' });
    render(<MemoryRouter initialEntries={['/documentation/access?view=account']}><DocumentationAccess /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: action })).toBeVisible();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(apiClient.get).not.toHaveBeenCalledWith('/api/auth/me/identity-providers');
  });

  it('replaces a bare sign-in return with the account URL and consumes the view hint', async () => {
    sessionStorage.setItem('enterpriseglue.documentation.account-view', 'true');
    auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: reader });
    vi.mocked(apiClient.get).mockResolvedValue({ documentationOrigin: 'https://docs.example.test' });
    function CurrentPage() {
      const location = useLocation();
      return <output>{useNavigationType()} {location.pathname}{location.search}{location.hash}</output>;
    }
    render(<MemoryRouter initialEntries={['/documentation/access#profile']}>
      <DocumentationAccess /><CurrentPage />
    </MemoryRouter>);
    expect(await screen.findByText('REPLACE /documentation/access?view=account#profile')).toBeVisible();
    expect(sessionStorage.getItem('enterpriseglue.documentation.account-view')).toBeNull();
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it('keeps account connections out of a tenant session, even on a linking return', async () => {
    const session = { principal: { type: 'user' as const, id: reader.id }, tenant: { id: 'existing' } };
    auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: { ...reader, session } });
    vi.mocked(apiClient.get).mockResolvedValue({ documentationOrigin: 'https://docs.example.test' });
    render(<MemoryRouter initialEntries={['/documentation/access?view=account&linkError=1']}><DocumentationAccess /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Back to documentation' })).toBeVisible();
    expect(screen.getByText('We couldn’t connect that sign-in method')).toBeVisible();
    expect(screen.getByRole('form', { name: 'Profile' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Sign-in methods' })).not.toBeInTheDocument();
    expect(apiClient.get).not.toHaveBeenCalledWith('/api/auth/me/identity-providers');
  });

  it('only offers a suggested method from the signed-in provider list and still requires confirmation', async () => {
    const methodHint = Object.assign(() => null, { presentation: {
      title: 'Entry', emailLabel: 'Email', alternateLabel: 'Other', recoveryTitle: 'Confirm', passkeyLabel: 'Key',
      providerLabel: (name: string) => name, pendingMethod: () => 'work',
    } });
    installAccountPanels({ methodHint });
    try {
      auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: reader });
      vi.mocked(apiClient.get).mockResolvedValue({
        providers: [{id:'work', displayName:'Work account', protocol:'oidc', linked:false, organization:null}],
      });
      render(<MemoryRouter initialEntries={['/documentation/access?view=account']}><DocumentationAccess /></MemoryRouter>);
      const confirm = await screen.findByRole('button', {name:'Confirm and continue'});
      expect(apiClient.post).not.toHaveBeenCalled();
      await userEvent.click(confirm);
      expect(apiClient.post).toHaveBeenCalledExactlyOnceWith('/api/auth/me/identity-providers/work/link', {confirm:true});
    } finally { installAccountPanels(undefined); }
  });

  it('resumes a verified reader’s requested guide once and offers retry if the grant fails', async () => {
    const methodHint = Object.assign(() => null, { presentation: {
      title: 'Entry', emailLabel: 'Email', alternateLabel: 'Other', recoveryTitle: 'Confirm', passkeyLabel: 'Key',
      providerLabel: (name: string) => name, resumeGuide: true,
    } });
    installAccountPanels({ methodHint });
    try {
      auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: reader });
      vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
      render(<MemoryRouter initialEntries={['/documentation/access' + browserRequest]}><DocumentationAccess /></MemoryRouter>);
      await screen.findByText(/could not open documentation/i);
      expect(apiClient.post).toHaveBeenCalledExactlyOnceWith('/api/auth/documentation/grant', {state:'s'.repeat(43), challenge:'c'.repeat(43)});
      expect(screen.getByRole('button', {name:'Continue reading'})).toBeEnabled();
    } finally { installAccountPanels(undefined); }
  });
  it('lets a verified reader confirm a provider without submitting a profile or requesting a tenant', async () => {
    const user = userEvent.setup();
    auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: reader });
    vi.mocked(apiClient.get).mockResolvedValue({
      providers: [{id:'work', displayName:'Work account', protocol:'oidc', linked:false, organization:null}],
    });
    vi.mocked(apiClient.post).mockResolvedValue({authorizationUrl:'http://invalid.example.test/'});
    render(<MemoryRouter initialEntries={['/documentation/access?view=account']}><DocumentationAccess /></MemoryRouter>);
    await user.click(await screen.findByRole('button', {name:'Connect Work account'}));
    await user.click(screen.getByRole('button', {name:'Cancel'}));
    expect(apiClient.post).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', {name:'Connect Work account'}));
    expect(apiClient.post).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', {name:'Confirm and continue'}));
    expect(await screen.findByText(/couldn’t start the connection/)).toBeInTheDocument();
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(apiClient.post).toHaveBeenCalledWith('/api/auth/me/identity-providers/work/link', {confirm:true});
  });

  it('offers existing account methods without requesting organization provisioning', async () => {
    render(<MemoryRouter initialEntries={[`/documentation/access${browserRequest}`]}><DocumentationAccess /></MemoryRouter>);
    expect(screen.getByText(/Documentation is free/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Continue with email' })).toHaveAttribute('href', '/signup/email?intent=documentation');
    expect(screen.getByRole('link', { name: 'Log in with a passkey' })).toHaveAttribute('href', '/signup/email/signin?intent=documentation');
    expect(apiClient.post).not.toHaveBeenCalled();
    expect(apiClient.get).toHaveBeenCalledWith('/api/auth/cloud-signup/providers');
  });
  it('preserves the approved topic across redirects without sending it as authority', async () => {
    const first = getDocumentationRequest(browserRequest + '&guide=first-project');
    expect(first?.guide).toBe('first-project');
    render(<MemoryRouter initialEntries={['/documentation/access']}><DocumentationAccess /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Sign in to read “Start your first project”' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(apiClient.post).not.toHaveBeenCalled();
    expect(getDocumentationRequest(browserRequest + '&guide=other.test')?.guide).toBeUndefined();
    expect(getDocumentationRequest('')?.guide).toBeUndefined();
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
    auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: reader });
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
    auth.mockReturnValue({ isAuthenticated: true, isLoading: false, user: reader, hasPlatformPermission: () => allowed });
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
