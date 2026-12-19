import React from 'react'
import { Tile, Button } from '@carbon/react'
import { Activity, FlowData, BatchJob, DecisionTree, GameConsole, Time } from '@carbon/icons-react'
import { PageLayout, PageHeader, PAGE_GRADIENTS } from '../../../shared/components/PageLayout'
import { useAuth } from '../../../shared/hooks/useAuth'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import {
  hasMissionControlSectionAccess,
  MISSION_CONTROL_BATCHES_ENGINE_PERMISSIONS,
  MISSION_CONTROL_CLEANUP_ENGINE_PERMISSIONS,
  MISSION_CONTROL_DECISIONS_ENGINE_PERMISSIONS,
  MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS,
} from '../../../shared/auth/permissions'
import { evaluateActionSnapshot } from '../../../shared/auth/guards'

function hasAnyEngineAction(permissions: any, actionId: string): boolean {
  const engines = Array.isArray(permissions?.engines) ? permissions.engines : []
  return engines.some((engine: any) => evaluateActionSnapshot(
    permissions,
    actionId,
    { type: 'engine', id: engine?.resourceId }
  ).allowed)
}

function hasRequiredEngineActions(permissions: any, actionIds: string[]): boolean {
  return actionIds.length > 0 && actionIds.every((actionId) => hasAnyEngineAction(permissions, actionId))
}

export default function MissionControlHome() {
  const { tenantNavigate } = useTenantNavigate()
  const { user, permissions } = useAuth()

  const sections = [
    {
      title: 'Processes',
      description: 'Monitor and manage process instances. View active processes, track incidents, and perform bulk operations on running instances.',
      icon: FlowData,
      path: '/mission-control/processes',
      color: 'var(--color-success)',
      permissions: MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS,
      actionIds: ['engine.instances.read'],
    },
    {
      title: 'Monitoring',
      description: 'Review alerts, check observation coverage and follow history cleanup trends.',
      icon: Activity,
      path: '/mission-control/monitoring',
      color: 'var(--color-info)',
      permissions: MISSION_CONTROL_CLEANUP_ENGINE_PERMISSIONS,
      actionIds: [],
    },
    {
      title: 'Jobs',
      description: 'Inspect timers, suspended jobs and failures on the selected engine.',
      icon: Activity,
      path: '/mission-control/jobs',
      color: 'var(--color-info)',
      permissions: MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS,
      actionIds: ['engine.runtime.jobs.read'],
    },
    {
      title: 'Batches',
      description: 'Track batch operations and background jobs. Monitor the status of bulk operations like retries, suspensions, and deletions.',
      icon: BatchJob,
      path: '/mission-control/batches',
      color: 'var(--color-info)',
      permissions: MISSION_CONTROL_BATCHES_ENGINE_PERMISSIONS,
      actionIds: ['engine.instances.read'],
    },
    {
      title: 'Decisions',
      description: 'View decision tables and evaluation history.',
      icon: DecisionTree,
      path: '/mission-control/decisions',
      color: 'var(--color-warning)',
      permissions: MISSION_CONTROL_DECISIONS_ENGINE_PERMISSIONS,
      actionIds: ['engine.instances.read'],
    },
    {
      title: 'History cleanup',
      description: 'Check the cleanup window, review retention and see how much history is eligible for removal.',
      icon: Time,
      path: '/mission-control/history-cleanup',
      color: 'var(--color-info)',
      permissions: MISSION_CONTROL_CLEANUP_ENGINE_PERMISSIONS,
      actionIds: [],
    },
  ].filter((section) => hasMissionControlSectionAccess(permissions, user, section.permissions) || hasRequiredEngineActions(permissions, section.actionIds))

  return (
    <PageLayout style={{ 
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--spacing-5)',
      background: 'var(--color-bg-primary)',
      minHeight: '100vh'
    }}>
      <PageHeader
        icon={GameConsole}
        title="Mission Control"
        subtitle="Manage and monitor your process automation infrastructure"
        gradient={PAGE_GRADIENTS.green}
      />

      <div style={{ 
        display: 'grid', 
        gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
        gap: 'var(--spacing-4)'
      }}>
        {sections.map((section) => {
          const Icon = section.icon
          return (
            <Tile
              key={section.path}
              style={{
                padding: 'var(--spacing-6)',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                border: '1px solid var(--color-border-primary)',
                borderRadius: '8px',
                backgroundColor: 'var(--color-bg-secondary)',
                boxShadow: '0 1px 3px rgba(0, 0, 0, 0.1)'
              }}
              onClick={() => tenantNavigate(section.path)}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = section.color
                e.currentTarget.style.transform = 'translateY(-2px)'
                e.currentTarget.style.boxShadow = '0 4px 12px rgba(0,0,0,0.15)'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = 'var(--color-border-primary)'
                e.currentTarget.style.transform = 'translateY(0)'
                e.currentTarget.style.boxShadow = '0 1px 3px rgba(0, 0, 0, 0.1)'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--spacing-4)' }}>
                <div style={{ 
                  padding: 'var(--spacing-3)',
                  borderRadius: 'var(--border-radius-md)',
                  backgroundColor: `${section.color}20`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <Icon size={32} style={{ color: section.color }} />
                </div>
                <div style={{ flex: 1 }}>
                  <h3 style={{ 
                    fontSize: 'var(--text-18)', 
                    fontWeight: 'var(--font-weight-semibold)',
                    marginBottom: 'var(--spacing-2)',
                    color: 'var(--color-text-primary)'
                  }}>
                    {section.title}
                  </h3>
                  <p style={{ 
                    fontSize: 'var(--text-14)', 
                    color: 'var(--color-text-secondary)',
                    lineHeight: '1.5',
                    marginBottom: 'var(--spacing-4)'
                  }}>
                    {section.description}
                  </p>
                  <Button 
                    size="sm" 
                    kind="ghost"
                    onClick={(e) => {
                      e.stopPropagation()
                      tenantNavigate(section.path)
                    }}
                  >
                    Open {section.title} →
                  </Button>
                </div>
              </div>
            </Tile>
          )
        })}
      </div>
    </PageLayout>
  )
}
