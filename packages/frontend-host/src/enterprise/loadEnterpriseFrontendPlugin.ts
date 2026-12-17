import { useNavigate } from 'react-router-dom';
import type { EnterpriseFrontendPlugin, FrontendPluginContext } from '@enterpriseglue/enterprise-plugin-api/frontend';
import {
  Button,
  Checkbox,
  Column,
  Form,
  Grid,
  InlineLoading,
  InlineNotification,
  Link,
  ListItem,
  NumberInput,
  ProgressIndicator,
  ProgressStep,
  RadioButton,
  RadioButtonGroup,
  Stack,
  Tag,
  TextInput,
  Tile,
  UnorderedList,
} from '@carbon/react';
import React, { type ComponentType } from 'react';
import type { RouteObject } from 'react-router-dom';
import { 
  LEGACY_ENTERPRISE_PLUGIN_OWNER,
  replacePluginExtensions,
  type NavExtension,
} from './extensionRegistry';
import { apiClient, ApiError } from '../shared/api/client';
import { parseApiError, getUiErrorMessage, getErrorMessageFromResponse } from '../shared/api/apiErrorUtils';
import { PageHeader, PageLayout, PAGE_GRADIENTS } from '../shared/components/PageLayout';
import ConfirmModal from '../shared/components/ConfirmModal';
import InviteMemberModal from '../components/InviteMemberModal';
import { useAuth } from '../shared/hooks/useAuth';
import { useModal } from '../shared/hooks/useModal';
import { useToast } from '../shared/notifications/ToastProvider';

const emptyPlugin: EnterpriseFrontendPlugin = { routes: [], tenantRoutes: [], navItems: [], menuItems: [] };
const injectedPluginGlobal = '__ENTERPRISEGLUE_FRONTEND_PLUGIN__';

export const trustedModuleCarbonComponentsV1 = Object.freeze({
  Button,
  Checkbox,
  Column,
  Form,
  Grid,
  InlineLoading,
  InlineNotification,
  Link,
  ListItem,
  NumberInput,
  ProgressIndicator,
  ProgressStep,
  RadioButton,
  RadioButtonGroup,
  Stack,
  Tag,
  TextInput,
  Tile,
  UnorderedList,
});

type FrontendPluginModuleShape = {
  default?: unknown;
  enterpriseFrontendPlugin?: unknown;
  plugin?: unknown;
};

type FrontendPluginRuntimeShape = EnterpriseFrontendPlugin & {
  componentOverrides?: unknown[];
  featureOverrides?: unknown[];
  navItems?: unknown[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function isComponentOverrideCandidate(
  value: unknown
): value is { name: string; component: ComponentType<Record<string, unknown>> } {
  if (!isRecord(value)) {
    return false;
  }

  const { name, component } = value;
  const validComponentType = typeof component === 'function' || (isRecord(component) && component !== null);
  return typeof name === 'string' && validComponentType;
}

function isFeatureOverrideCandidate(value: unknown): value is { flag: string; enabled: boolean } {
  if (!isRecord(value)) {
    return false;
  }

  return typeof value.flag === 'string' && typeof value.enabled === 'boolean';
}

function isNavItemCandidate(value: unknown): value is NavExtension {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.id === 'string' &&
    typeof value.path === 'string' &&
    typeof value.label === 'string'
  );
}

async function dynamicImport(specifier: string): Promise<unknown> {
  const importer = new Function('s', 'return import(s)') as (s: string) => Promise<unknown>;
  return importer(specifier);
}

let cached: Promise<EnterpriseFrontendPlugin> | null = null;

function resolvePluginCandidate(mod: unknown): unknown {
  const imported = (mod ?? {}) as FrontendPluginModuleShape;
  return imported.default ?? imported.enterpriseFrontendPlugin ?? imported.plugin ?? mod;
}

function getInjectedPlugin(): unknown {
  return (globalThis as Record<string, unknown>)[injectedPluginGlobal];
}

export function createFrontendPluginContext(): FrontendPluginContext {
  return {
    api: {
      client: apiClient,
      errors: { ApiError: ApiError as any, parseApiError, getUiErrorMessage, getErrorMessageFromResponse },
    },
    components: {
      PageHeader,
      PageLayout,
      PAGE_GRADIENTS,
      ConfirmModal,
      InviteMemberModal,
      carbon: trustedModuleCarbonComponentsV1,
    },
    hooks: { useAuth, useModal, useToast, useNavigate },
    runtime: { react: React },
  };
}

export function registerFrontendPlugin(ownerId: string, pluginCandidate: unknown, initialize = true): EnterpriseFrontendPlugin {
  if (!pluginCandidate || typeof pluginCandidate !== 'object') {
    return emptyPlugin;
  }

  const plugin = pluginCandidate as FrontendPluginRuntimeShape;

  // Provide shared host utilities to the plugin via dependency injection
  if (initialize && typeof plugin.init === 'function') {
    plugin.init(createFrontendPluginContext());
  }

  const routes = Array.isArray(plugin.routes) ? plugin.routes : [];
  const tenantRoutes = Array.isArray(plugin.tenantRoutes)
    ? plugin.tenantRoutes
    : [];
  const registryRoutes = routes as unknown as RouteObject[];
  const registryTenantRoutes = tenantRoutes as unknown as RouteObject[];
  const legacyNavItems = Array.isArray(plugin.navItems) ? plugin.navItems : [];
  const navItems: NavExtension[] = legacyNavItems.length > 0
    ? (legacyNavItems as unknown[]).filter(isNavItemCandidate)
    : [];
  const componentOverrides = Array.isArray(plugin.componentOverrides)
    ? plugin.componentOverrides.filter(isComponentOverrideCandidate)
    : [];
  const featureOverrides = Array.isArray(plugin.featureOverrides)
    ? plugin.featureOverrides.filter(isFeatureOverrideCandidate)
    : [];

  replacePluginExtensions(ownerId, {
    rootRoutes: registryRoutes,
    tenantRoutes: registryTenantRoutes,
    navItems,
    componentOverrides,
    featureOverrides,
  });

  console.log('[Enterprise] Frontend plugin loaded');

  return {
    routes,
    tenantRoutes,
    navItems: legacyNavItems,
    menuItems: Array.isArray(plugin.menuItems) ? plugin.menuItems : [],
  };
}

/**
 * Load the enterprise frontend plugin if available.
 * 
 * Auto-detection: Plugin is loaded if @enterpriseglue/enterprise-frontend exists.
 * - OSS repo: Package doesn't exist → Returns empty plugin (OSS mode)
 * - EE repo: Package exists → Always loads, features controlled internally
 * 
 * Feature flags are handled by the EE plugin itself (e.g., MULTI_TENANT).
 */
export async function loadEnterpriseFrontendPlugin(): Promise<EnterpriseFrontendPlugin> {
  const injectedPlugin = getInjectedPlugin();
  if (injectedPlugin) {
    return registerFrontendPlugin(LEGACY_ENTERPRISE_PLUGIN_OWNER, resolvePluginCandidate(injectedPlugin));
  }

  try {
    const mod = await dynamicImport('@enterpriseglue/enterprise-frontend');
    return registerFrontendPlugin(LEGACY_ENTERPRISE_PLUGIN_OWNER, resolvePluginCandidate(mod));
  } catch {
    // Plugin not available (OSS mode) - expected in OSS repo
    return emptyPlugin;
  }
}

export function getEnterpriseFrontendPlugin(): Promise<EnterpriseFrontendPlugin> {
  if (!cached) {
    cached = loadEnterpriseFrontendPlugin();
  }
  return cached;
}
