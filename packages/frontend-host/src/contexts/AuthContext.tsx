import React, { createContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authService } from '../services/auth';
import { hasStoredSession, readSessionBootstrap, type InitialDashboardSession } from '../services/initialSession';
import { getTenancyCapabilities } from '../services/tenancy';
import { useActivityMonitor } from '../shared/hooks/useActivityMonitor';
import { ApiError } from '../shared/api/client';
import type { User, LoginRequest, LoginResponse, ResetPasswordRequest, ChangePasswordRequest, CurrentUserPermissions } from '../shared/types/auth';
import { accountPanels } from '../enterprise/accountPanels';
import { USER_KEY } from '../constants/storageKeys';
import { advanceBrowserSessionRevision, BrowserSessionChangedError } from '../utils/browserSession.js';
import { captureRequestSession } from '../utils/httpInterceptor.js';
import { getPublicAuthRoutePolicy } from '../utils/publicAuthRoute';
import { permissionSnapshotMatchesSession, permissionSnapshotAuthorityKey } from './authSessionPermissions';
import {
  hasAnyEnginePermission as snapshotHasAnyEnginePermission,
  hasAnyPlatformPermission as snapshotHasAnyPlatformPermission,
  hasAnyProjectPermission as snapshotHasAnyProjectPermission,
  hasAnyScopedEnginePermission as snapshotHasAnyScopedEnginePermission,
  hasEnginePermission as snapshotHasEnginePermission,
  hasPlatformPermission as snapshotHasPlatformPermission,
  hasProjectPermission as snapshotHasProjectPermission,
} from '../shared/auth/permissions';

/**
 * Authentication Context
 * Manages user authentication state and provides auth methods
 */

export interface AuthContextValue {
  user: User | null;
  permissions: CurrentUserPermissions | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** Changes when the browser authentication session is replaced or cleared. */
  sessionRevision?: number;
  /** The tab must require a fresh choice before changing the shared workspace. */
  organizationChangedInAnotherTab?: boolean;
  acknowledgeOrganizationChoice?: () => void;
  login: (credentials: LoginRequest) => Promise<LoginResponse>;
  logout: () => Promise<void>;
  resetPassword: (request: ResetPasswordRequest) => Promise<void>;
  changePassword: (request: ChangePasswordRequest) => Promise<void>;
  refreshUser: (organization?: { tenantId: string; tenantSlug: string }) => Promise<void>;
  setAuthenticatedUser: (user: User | null) => void;
  refreshPermissions: () => Promise<CurrentUserPermissions | null>;
  hasPlatformPermission: (permission: string) => boolean;
  hasAnyPlatformPermission: (permissions: string[]) => boolean;
  hasProjectPermission: (projectId: string | null | undefined, permission: string) => boolean;
  hasAnyProjectPermission: (projectId: string | null | undefined, permissions: string[]) => boolean;
  hasAnyEnginePermission: (permissions: string[]) => boolean;
  hasEnginePermission: (engineId: string | null | undefined, permission: string) => boolean;
  hasAnyScopedEnginePermission: (engineId: string | null | undefined, permissions: string[]) => boolean;
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
  initialDashboardSession?: Promise<InitialDashboardSession | undefined>;
}

const readStoredUser = (raw: string | null): User | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
};

function authenticatedSessionScope(user: User | null): string | null {
  if (!user) return null;
  const principalId = user.session?.principal?.id || user.id;
  const tenantId = user.session?.tenant?.id || 'root';
  return `${principalId}:${tenantId}`;
}

export function AuthProvider({ children, initialDashboardSession }: AuthProviderProps) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [permissions, setPermissions] = useState<CurrentUserPermissions | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sharedSessionLoading, setSharedSessionLoading] = useState(false);
  const permissionAuthorityRef = useRef<string | null>(null);
  const currentUserRef = useRef<User | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const permissionsRequestRef = useRef(0);
  const userRequestRef = useRef(0);
  const [sessionRevision, setSessionRevision] = useState(0);
  const [organizationChangedInAnotherTab, setOrganizationChangedInAnotherTab] = useState(false);

  const discardCachedAuthority = useCallback(() => {
    void queryClient.cancelQueries();
    queryClient.clear();
  }, [queryClient]);

  const invalidateSession = useCallback(() => {
    advanceBrowserSessionRevision();
    generationRef.current += 1;
    permissionsRequestRef.current += 1;
    userRequestRef.current += 1;
    permissionAuthorityRef.current = null;
    discardCachedAuthority();
    if (mountedRef.current) {
      setSharedSessionLoading(false);
      setPermissions(null);
      setSessionRevision(generationRef.current);
    }
    return generationRef.current;
  }, [discardCachedAuthority]);
  const isCurrentSession = useCallback((generation: number) => (
    mountedRef.current && generationRef.current === generation
  ), []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      advanceBrowserSessionRevision();
    };
  }, []);

  const persistUser = useCallback((nextUser: User | null) => {
    if (authenticatedSessionScope(currentUserRef.current) !== authenticatedSessionScope(nextUser)) invalidateSession();
    currentUserRef.current = nextUser;
    setUser(nextUser);
    setPermissions((currentPermissions) =>
      permissionSnapshotMatchesSession(nextUser, currentPermissions) ? currentPermissions : null,
    );
    try {
      if (nextUser) {
        localStorage.setItem(USER_KEY, JSON.stringify(nextUser));
      } else {
        localStorage.removeItem(USER_KEY);
      }
    } catch {
    }
  }, [invalidateSession]);

  const refreshPermissions = useCallback(async (prefetched?: PromiseSettledResult<CurrentUserPermissions>): Promise<CurrentUserPermissions | null> => {
    const generation = generationRef.current;
    const request = ++permissionsRequestRef.current;
    const isCurrent = () => isCurrentSession(generation) && request === permissionsRequestRef.current;
    try {
      if (prefetched?.status === 'rejected') throw prefetched.reason;
      const nextPermissions = prefetched?.value ?? await authService.getMyPermissions();
      if (!isCurrent()) return null;
      const accepted = permissionSnapshotMatchesSession(currentUserRef.current, nextPermissions) ? nextPermissions : null;
      const authority = permissionSnapshotAuthorityKey(accepted);
      if (permissionAuthorityRef.current !== authority) {
        advanceBrowserSessionRevision();
        discardCachedAuthority();
      }
      permissionAuthorityRef.current = authority;
      setPermissions(accepted);
      return accepted;
    } catch {
      if (isCurrent()) {
        advanceBrowserSessionRevision();
        permissionAuthorityRef.current = null;
        discardCachedAuthority();
        setPermissions(null);
      }
      return null;
    }
  }, [isCurrentSession, discardCachedAuthority]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== USER_KEY && event.key !== null) return;
      const nextUser = readStoredUser(event.key === null ? null : event.newValue);
      const changedScope = authenticatedSessionScope(currentUserRef.current) !== authenticatedSessionScope(nextUser);
      const generation = invalidateSession();
      if (changedScope) setOrganizationChangedInAnotherTab(true);
      if (getTenancyCapabilities().mode === 'pooled') {
        currentUserRef.current = null;
        setUser(null);
        setIsLoading(false);
        setSharedSessionLoading(Boolean(nextUser));
        if (!nextUser) return;

        // Storage announces a change. Only the cookie-backed requests can
        // establish the new tab's authenticated identity and permissions.
        void authService.readSharedBrowserSession(nextUser.session?.tenant?.slug).then(({ user, permissions }) => {
          if (!isCurrentSession(generation) || user.isEmailVerified === false
              || !permissionSnapshotMatchesSession(user, permissions)) return;
          currentUserRef.current = user;
          permissionAuthorityRef.current = permissionSnapshotAuthorityKey(permissions);
          setUser(user);
          setPermissions(permissions);
        }).catch(() => {
          // Keep this tab signed out if the cookie session cannot be verified.
        }).finally(() => {
          if (isCurrentSession(generation)) setSharedSessionLoading(false);
        });
        return;
      }
      currentUserRef.current = nextUser;
      setUser(nextUser);
      setPermissions(null);
      setIsLoading(false);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [invalidateSession, isCurrentSession]);

  /**
   * Load user from localStorage and validate token
   * Also supports cookie-based auth (Microsoft OAuth)
   */
  const clearAuth = useCallback(() => {
    invalidateSession();
    persistUser(null);
    setOrganizationChangedInAnotherTab(false);
    setIsLoading(false);
  }, [invalidateSession, persistUser]);

  useEffect(() => {
    // StrictMode remounts and explicit session changes invalidate every await.
    const generation = generationRef.current;
    const request = ++userRequestRef.current;
    const isCurrent = () => isCurrentSession(generation) && request === userRequestRef.current;
    const initAuth = async () => {
      let acceptedGeneration: number | null = null;
      const publicRoute = getPublicAuthRoutePolicy(window.location.pathname);
      const requestSession = captureRequestSession();
      const assertRequestSession = () => {
        if (!requestSession.isCurrent()) throw new BrowserSessionChangedError();
      };
      if (publicRoute?.skipSessionBootstrap) {
        if (isCurrent()) clearAuth();
        return;
      }
      try {
        let nextUser: User;
        let nextPermissions: PromiseSettledResult<CurrentUserPermissions> | undefined;
        try {
          const prepared = initialDashboardSession && await initialDashboardSession;
          if (!isCurrent()) return;
          assertRequestSession();
          // Both reads use the same cookie session. Accept the permissions
          // only after validating the account and its tenant below.
          const [me, permissions] = await (!publicRoute && prepared?.isCurrent()
            ? prepared.result
            : readSessionBootstrap(!publicRoute && hasStoredSession()));
          if (me.status === 'rejected') throw me.reason;
          nextUser = me.value;
          if (permissions.status === 'rejected') nextPermissions = permissions;
          else if (permissions.value) nextPermissions = { status: 'fulfilled', value: permissions.value };
        } catch (error) {
          if (!isCurrent()) return;
          assertRequestSession();
          // Protected reads already own one refresh/replay in the HTTP
          // interceptor. Only public auth pages disable that recovery and
          // need a bootstrap refresh for an expired (401) cookie session.
          if (!publicRoute || !(error instanceof ApiError) || error.status !== 401) throw error;
          await authService.refreshToken();
          if (!isCurrent()) return;
          assertRequestSession();
          nextUser = await authService.getMe();
        }
        if (!isCurrent()) return;
        assertRequestSession();
        if (nextUser?.isEmailVerified === false) {
          clearAuth();
          return;
        }
        persistUser(nextUser);
        // persistUser may advance the session generation on initial identity.
        acceptedGeneration = generationRef.current;
        await refreshPermissions(nextPermissions);
      } catch {
        if (isCurrent()) clearAuth();
      } finally {
        if (acceptedGeneration !== null ? isCurrentSession(acceptedGeneration) : isCurrent()) setIsLoading(false);
      }
    };
    void initAuth();
  }, [clearAuth, initialDashboardSession, isCurrentSession, persistUser, refreshPermissions]);

  const setAuthenticatedUser = useCallback((nextUser: User | null) => {
    if (!nextUser) {
      clearAuth();
      return;
    }
    invalidateSession();
    persistUser(nextUser);
    setOrganizationChangedInAnotherTab(false);
    setIsLoading(false);
    void refreshPermissions();
  }, [clearAuth, invalidateSession, persistUser, refreshPermissions]);

  /**
   * Login with email and password
   */
  const login = useCallback(async (credentials: LoginRequest) => {
    const generation = invalidateSession();
    const response = await authService.login(credentials);
    if (!isCurrentSession(generation)) throw new Error('Authentication changed while sign-in was pending');
    const requiresVerification =
      response?.emailVerificationRequired || response?.user?.isEmailVerified === false;

    if (requiresVerification) {
      clearAuth();
      return response;
    }

    // Store user info locally (tokens are in httpOnly cookies set by the server)
    persistUser(response.user);
    setOrganizationChangedInAnotherTab(false);
    const acceptedGeneration = generationRef.current;
    await refreshPermissions();
    if (!isCurrentSession(acceptedGeneration)) throw new Error('Authentication changed while sign-in was pending');
    setIsLoading(false);
    return response;
  }, [clearAuth, invalidateSession, isCurrentSession, persistUser, refreshPermissions]);

  /**
   * Logout and clear session
   */
  const logout = useCallback(async () => {
    clearAuth();
    const generation = generationRef.current;
    let federatedLogoutUrl: string | null = null;
    try {
      const response = await authService.logout();
      if (!isCurrentSession(generation)) return;
      federatedLogoutUrl = response?.federatedLogoutUrl || null;
    } catch (error) {
      console.error('Logout error:', error);
    }
    if (!isCurrentSession(generation)) return;
    if (federatedLogoutUrl) {
      try {
        const target = new URL(federatedLogoutUrl);
        if (target.protocol === 'https:' || (import.meta.env.DEV && target.protocol === 'http:')) window.location.assign(target.toString());
      } catch {
        console.error('Identity provider returned an invalid logout URL');
      }
    }
  }, [clearAuth, isCurrentSession]);

  /**
   * Reset password (first login)
   */
  const resetPassword = useCallback(async (request: ResetPasswordRequest) => {
    const generation = generationRef.current;
    const targetUser = currentUserRef.current;
    await authService.resetPassword(request);

    if (targetUser && isCurrentSession(generation)) {
      const updatedUser = {
        ...targetUser,
        firstName: request.firstName ?? targetUser.firstName,
        lastName: request.lastName ?? targetUser.lastName,
        mustResetPassword: false,
      };
      persistUser(updatedUser);
    }
  }, [isCurrentSession, persistUser]);

  /**
   * Change password
   */
  const changePassword = useCallback(async (request: ChangePasswordRequest) => {
    await authService.changePassword(request);
  }, []);

  /**
   * Refresh user data from server
   */
  const refreshUser = useCallback(async (organization?: { tenantId: string; tenantSlug: string }) => {
    const generation = generationRef.current;
    const request = ++userRequestRef.current;
    const isCurrent = () => isCurrentSession(generation) && request === userRequestRef.current;
    try {
      // The replacement cookies already belong to the destination. Route the
      // identity reads there before navigating away from the previous URL.
      const [nextUser, nextPermissions] = await (organization
        ? Promise.all([
          authService.getMe(organization),
          authService.getMyPermissions(organization).then(
            (value): PromiseSettledResult<CurrentUserPermissions> => ({ status: 'fulfilled', value }),
            (reason): PromiseSettledResult<CurrentUserPermissions> => ({ status: 'rejected', reason }),
          ),
        ])
        : Promise.all([authService.getMe(), undefined]));
      if (!isCurrent()) {
        if (organization) throw new BrowserSessionChangedError();
        return;
      }
      if (organization && (nextUser.id !== currentUserRef.current?.id
        || nextUser.session?.tenant.id !== organization.tenantId
        || (nextUser.session.tenant.slug && nextUser.session.tenant.slug !== organization.tenantSlug))) {
        throw new BrowserSessionChangedError();
      }
      if (nextUser.isEmailVerified === false) {
        clearAuth();
        if (organization) throw new BrowserSessionChangedError();
        return;
      }
      persistUser(nextUser);
      const committedGeneration = generationRef.current;
      await refreshPermissions(nextPermissions);
      if (organization && !isCurrentSession(committedGeneration)) throw new BrowserSessionChangedError();
    } catch (error) {
      if (!isCurrent()) {
        if (organization) throw new BrowserSessionChangedError();
        return;
      }
      console.error('Failed to refresh user:', error);
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) clearAuth();
      throw error;
    }
  }, [clearAuth, isCurrentSession, persistUser, refreshPermissions]);

  const activePermissions = permissionSnapshotMatchesSession(user, permissions) ? permissions : null;

  const hasPlatformPermission = useCallback((permission: string) =>
    snapshotHasPlatformPermission(activePermissions, permission), [activePermissions]);

  const hasAnyPlatformPermission = useCallback((permissionList: string[]) =>
    snapshotHasAnyPlatformPermission(activePermissions, permissionList), [activePermissions]);

  const hasProjectPermission = useCallback((projectId: string | null | undefined, permission: string) =>
    snapshotHasProjectPermission(activePermissions, projectId, permission), [activePermissions]);

  const hasAnyProjectPermission = useCallback((projectId: string | null | undefined, permissionList: string[]) =>
    snapshotHasAnyProjectPermission(activePermissions, projectId, permissionList), [activePermissions]);

  const hasAnyEnginePermission = useCallback((permissionList: string[]) =>
    snapshotHasAnyEnginePermission(activePermissions, permissionList), [activePermissions]);

  const hasEnginePermission = useCallback((engineId: string | null | undefined, permission: string) =>
    snapshotHasEnginePermission(activePermissions, engineId, permission), [activePermissions]);

  const hasAnyScopedEnginePermission = useCallback((engineId: string | null | undefined, permissionList: string[]) =>
    snapshotHasAnyScopedEnginePermission(activePermissions, engineId, permissionList), [activePermissions]);

  /**
   * Proactive token refresh - check every minute and refresh if needed
   * This prevents the token from expiring while the user is actively using the app
   */
  useEffect(() => {
    if (!user) return;

    const generation = generationRef.current;
    const proactiveRefresh = async () => {
      if (!isCurrentSession(generation)) return;
      try {
        await authService.refreshToken();
      } catch (error) {
        if (!isCurrentSession(generation)) return;
        console.error('Proactive token refresh failed:', error);
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          await logout();
        }
      }
    };

    // Refresh token every 10 minutes to keep the session alive
    const interval = setInterval(proactiveRefresh, 10 * 60 * 1000);

    return () => clearInterval(interval);
  }, [user, logout, isCurrentSession, sessionRevision]);

  /**
   * Inactivity-based auto-logout
   * Logs out user after 60 minutes of inactivity
   */
  useActivityMonitor({
    timeoutMs: 60 * 60 * 1000, // 60 minutes
    onInactive: () => {
      console.log('User inactive for 60 minutes - logging out');
      logout();
    },
    enabled: !!user, // Only monitor when user is logged in
  });

  const value: AuthContextValue = {
    user,
    permissions: activePermissions,
    isAuthenticated: !!user,
    isLoading: isLoading || sharedSessionLoading,
    sessionRevision,
    organizationChangedInAnotherTab,
    acknowledgeOrganizationChoice: () => setOrganizationChangedInAnotherTab(false),
    login,
    logout,
    resetPassword,
    changePassword,
    refreshUser,
    setAuthenticatedUser,
    refreshPermissions,
    hasPlatformPermission,
    hasAnyPlatformPermission,
    hasProjectPermission,
    hasAnyProjectPermission,
    hasAnyEnginePermission,
    hasEnginePermission,
    hasAnyScopedEnginePermission,
  };

  // Show loading state while initializing
  if (isLoading) {
    return (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        backgroundColor: 'var(--color-bg-secondary)'
      }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{
            width: '40px',
            height: '40px',
            margin: '0 auto var(--spacing-4)',
            border: '3px solid #e0e0e0',
            borderTopColor: '#0f62fe',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite'
          }} />
          <p style={{ color: 'var(--color-text-secondary)', fontSize: 'var(--text-14)' }}>
            Loading...
          </p>
          <style>{`
            @keyframes spin {
              to { transform: rotate(360deg); }
            }
          `}</style>
        </div>
      </div>
    );
  }

  const SessionExtension = user && !value.isLoading ? accountPanels()?.session : null;
  return (
    <AuthContext.Provider value={value}>
      {SessionExtension && user && <SessionExtension key={user.id} accountId={user.id}
        createdAt={user.createdAt} tenantId={user.session?.tenant.id} />}
      {children}
    </AuthContext.Provider>
  );
}
