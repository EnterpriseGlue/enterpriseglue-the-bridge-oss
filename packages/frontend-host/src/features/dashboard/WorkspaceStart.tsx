import React from 'react'
import { Tile } from '@carbon/react'
import { ArrowRight } from '@carbon/icons-react'

type Resource = 'Projects' | 'Engines'

function WorkspaceIllustration({ resource }: { resource: Resource }) {
  return (
    <div className="eg-setup-art" aria-hidden="true">
      <svg viewBox="0 0 360 112" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        {resource === 'Projects' ? <>
          <path d="M37 56h35m60 0h32m40 0h29V26h24m-24 30v30h72V56h18" />
          <path d="m66 52 6 4-6 4m92-8 6 4-6 4M251 22l6 4-6 4m66 22 6 4-6 4" />
          <circle cx="23" cy="56" r="14" className="eg-setup-paper" />
          <rect x="72" y="34" width="60" height="44" rx="6" className="eg-setup-accent" />
          <path d="M82 45h21m-21 6h13" />
          <path d="m184 36 20 20-20 20-20-20Z" className="eg-setup-paper" />
          <path d="m177 49 14 14m0-14-14 14" strokeWidth="3" />
          <rect x="257" y="9" width="48" height="34" rx="5" className="eg-setup-paper" />
          <path d="M305 26h32v16m-4-6 4 6 4-6" />
          <circle cx="337" cy="56" r="14" strokeWidth="4" className="eg-setup-paper" />
        </> : <>
          <path d="M45 31h52v25h48M45 81h52V56m118 0h56v-25h42m-42 25v25h42" />
          <g className="eg-setup-paper">
            <rect x="13" y="19" width="32" height="24" rx="4" />
            <rect x="13" y="69" width="32" height="24" rx="4" />
            <circle cx="325" cy="31" r="12" />
            <circle cx="325" cy="81" r="12" />
          </g>
          <path d="M158 12v88m22-88v88m22-88v88M136 34h88m-88 44h88" />
          <rect x="145" y="21" width="70" height="70" rx="6" className="eg-setup-accent" />
          <path d="M156 56h12l8 13 9-27 7 14h12" strokeWidth="3" />
        </>}
      </svg>
    </div>
  )
}

export function WorkspaceStart({ resource, description, onOpen, children }: {
  resource: Resource
  description: string
  onOpen: () => void
  children?: React.ReactNode
}) {
  return (
    <Tile className="eg-work-panel eg-setup">
      <WorkspaceIllustration resource={resource} />
      <div className="eg-setup-content">
        <h2><button type="button" onClick={onOpen}>{resource}<ArrowRight size={20} aria-hidden /></button></h2>
        <p>{description}</p>
        {children && <div className="eg-setup-actions">{children}</div>}
      </div>
    </Tile>
  )
}
