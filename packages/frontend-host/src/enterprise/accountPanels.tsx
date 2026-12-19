import React from 'react';
import { getComponentOverride } from './extensionRegistry';

type Panel = React.ComponentType<Record<string, unknown>>;
// Optional display options on the existing signed contribution. Older modules
// keep the separate screens. No identity or authorization comes from a panel.
type MethodPresentation = {
  title: string;
  emailLabel: string;
  alternateLabel: string;
  recoveryTitle: string;
  review?: { title: string; intro: string; help: string; skip: string; recovery: string };
  selectedMethod?: () => string | undefined;
  existingHelp?: string;
  connectionLabel?: (name: string) => string;
  passkeyLabel: string;
  providerLabel: (name: string) => string;
  offerEnrollmentInSettings?: boolean;
  resumeGuide?: boolean;
  chooseBetweenMemberships?: boolean;
  restorePending?: (method: string) => void;
  pendingMethod?: () => string | undefined;
  clearPending?: () => void;
};
type AccountPanels = Readonly<{
  methodHint?: Panel & { presentation?: MethodPresentation };
  onSelection?: (method: string) => void;
  session?: Panel;
  workspace?: Panel;
  project?: Panel;
}>;
let active: AccountPanels | undefined;
export const accountPanels = () => active;
export const methodPresentation = () => active?.methodHint?.presentation;
export function installAccountPanels(panels: AccountPanels | undefined) { active = panels; }

// Optional presentation contributions from the required account entry owner.
// Keep login controls, navigation, permissions and all mutations inside the host.
export function validateAccountPanels(plugin: unknown): AccountPanels | undefined {
  if (!plugin || typeof plugin !== 'object' || !('accountPanels' in plugin)) return;
  const panels = plugin.accountPanels;
  const names = ['methodHint', 'onSelection', 'session', 'workspace', 'project'];
  if (!panels || typeof panels !== 'object' || Array.isArray(panels) ||
    Object.entries(panels).some(([name, value]) => !names.includes(name) || typeof value !== 'function')) {
    throw new Error('Invalid account panel');
  }
  return Object.freeze({ ...panels });
}

export function getWorkspacePanel() {
  return active?.workspace ?? getComponentOverride('dashboard-getting-started');
}

export function AccountPanel({ name, props, fallback }: {
  name: 'workspace' | 'project'; props: Record<string, unknown>; fallback?: React.ReactNode
}) {
  const Panel = name === 'workspace' ? getWorkspacePanel() : active?.project;
  return Panel ? <Panel {...props} /> : name === 'workspace' ? <>{fallback}</> : null;
}
