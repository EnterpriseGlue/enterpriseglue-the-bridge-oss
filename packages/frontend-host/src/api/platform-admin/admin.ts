/**
 * Platform Admin API
 * Platform administration endpoints
 */

import type { z } from 'zod';
import type { AssignEngineOwnerRequest, AssignEngineDelegateRequest } from '@enterpriseglue/shared/schemas/platform-admin/admin.js';
import { apiClient } from '../../shared/api/client';
import { fetchList } from '../../shared/api/fetchList';
import type {
  CreateEnvironmentTag,
  EnvironmentTag as SharedEnvironmentTag,
  UpdateEnvironmentTag,
} from '@enterpriseglue/shared/schemas/platform-admin/environment-tag.js';
import type {
  AccessAuthorityMode,
  EngineOnboardingMode,
  EngineRuntimeAuthorizationMode,
  PlatformSettings,
  ProjectEngineTargetPolicyMode,
  UpdatePlatformSettings,
} from '@enterpriseglue/shared/schemas/platform-admin/platform-settings.js';
import type {
  GovernanceEngineSummary,
  GovernanceProjectSummary,
  UserListItem,
  UserSearchResult,
} from '@enterpriseglue/shared/schemas/platform-admin/admin.js';
import type {
  GitProviderAdminSummary,
  GitProviderAdminUpdateResponse,
  UpdateGitProviderRequest,
} from '@enterpriseglue/shared/schemas/platform-admin/git-provider.js';

export type {
  AccessAuthorityMode,
  EngineOnboardingMode,
  EngineRuntimeAuthorizationMode,
  GovernanceEngineSummary,
  GovernanceProjectSummary,
  PlatformSettings,
  ProjectEngineTargetPolicyMode,
  UpdatePlatformSettings,
  UserListItem,
  UserSearchResult,
};

// Types
export type EnvironmentTag = SharedEnvironmentTag;

export type ProjectGovernanceItem = GovernanceProjectSummary;
export type EngineGovernanceItem = GovernanceEngineSummary;

// API
export const platformAdminApi = {
  // Platform Settings
  getSettings: () =>
    apiClient.get<PlatformSettings>('/api/admin/settings'),

  updateSettings: (data: UpdatePlatformSettings) =>
    apiClient.put<{ success: boolean }>('/api/admin/settings', data),

  // Environment Tags
  getEnvironments: () =>
    fetchList<EnvironmentTag>('/api/admin/environments'),

  createEnvironment: (data: CreateEnvironmentTag) =>
    apiClient.post<EnvironmentTag>('/api/admin/environments', data),

  updateEnvironment: (id: string, data: UpdateEnvironmentTag) =>
    apiClient.put<{ success: boolean }>(`/api/admin/environments/${id}`, data),

  deleteEnvironment: (id: string) =>
    apiClient.delete(`/api/admin/environments/${id}`),

  reorderEnvironments: (orderedIds: string[]) =>
    apiClient.post<{ success: boolean }>('/api/admin/environments/reorder', { orderedIds }),

  // Users
  getUsers: (params?: { limit?: number; offset?: number }) =>
    fetchList<UserListItem>('/api/users', params),

  searchUsers: (query: string) =>
    fetchList<UserSearchResult>('/api/admin/users/search', { q: query }),

  // Governance - Projects
  getProjectsForGovernance: (params?: { search?: string }) =>
    fetchList<ProjectGovernanceItem>('/api/admin/projects', params),

  assignProjectOwner: (projectId: string, data: { userId: string; reason: string }) =>
    apiClient.post<{ success: boolean }>(`/api/admin/projects/${projectId}/assign-owner`, data),

  assignProjectDelegate: (projectId: string, data: { userId: string; reason: string }) =>
    apiClient.post<{ success: boolean }>(`/api/admin/projects/${projectId}/assign-delegate`, data),

  // Governance - Engines
  getEnginesForGovernance: (params?: { search?: string; accessDirectory?: 'true' }) =>
    fetchList<EngineGovernanceItem>('/api/admin/engines', params),

  assignEngineOwner: (engineId: string, data: z.infer<typeof AssignEngineOwnerRequest>) =>
    apiClient.post<{ success: boolean }>(`/api/admin/engines/${engineId}/assign-owner`, data),

  assignEngineDelegate: (engineId: string, data: z.infer<typeof AssignEngineDelegateRequest>) =>
    apiClient.post<{ success: boolean }>(`/api/admin/engines/${engineId}/assign-delegate`, data),

  // Git Providers
  getGitProviders: () =>
    fetchList<GitProvider>('/git-api/admin/providers'),

  updateGitProvider: (id: string, data: UpdateGitProviderRequest) =>
    apiClient.put<GitProviderAdminUpdateResponse>(`/git-api/admin/providers/${id}`, data),
};

// Git Provider type
export type GitProvider = GitProviderAdminSummary;
