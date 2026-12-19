import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Edit } from '@carbon/icons-react';
import { ModifyIcon } from '@src/features/mission-control/shared/components/RuntimeActionIcons';
import { WrenchIcon } from '@src/features/mission-control/process-instance-detail/components/Icons';

describe('ProcessInstance Icons', () => {
  it('uses the Carbon Edit pencil for instance modification', () => {
    expect(ModifyIcon).toBe(Edit);
  });

  it('keeps the existing WrenchIcon export available', () => {
    const { container } = render(<WrenchIcon />);
    expect(container.querySelector('svg')).toBeInTheDocument();
  });
});
