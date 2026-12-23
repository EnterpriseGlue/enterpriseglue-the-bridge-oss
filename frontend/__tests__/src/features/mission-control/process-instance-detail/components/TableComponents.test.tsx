import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LocalVariablesTable, GlobalVariablesTable } from '@src/features/mission-control/process-instance-detail/components/TableComponents';

vi.mock('@carbon/react', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  DataTable: ({ rows, headers, children }: any) => children({
    rows: rows.map((row: any) => ({
      ...row,
      cells: headers.map((header: any) => ({
        id: `${row.id}-${header.key}`,
        value: row[header.key],
        info: { header: header.key },
      })),
    })),
    headers,
    getTableProps: () => ({}),
    getHeaderProps: ({ header }: any) => ({ key: header.key }),
    getRowProps: ({ row }: any) => ({ key: row.id }),
  }),
  OverflowMenu: ({ children }: any) => <div>{children}</div>,
  OverflowMenuItem: ({ itemText, onClick, disabled, title }: any) => <button onClick={onClick} disabled={disabled} title={title}>{itemText}</button>,
  Table: ({ children }: any) => <table>{children}</table>,
  TableHead: ({ children }: any) => <thead>{children}</thead>,
  TableRow: ({ children, ...props }: any) => <tr {...props}>{children}</tr>,
  TableHeader: ({ children, ...props }: any) => <th {...props}>{children}</th>,
  TableBody: ({ children }: any) => <tbody>{children}</tbody>,
  TableCell: ({ children, ...props }: any) => <td {...props}>{children}</td>,
  TableContainer: ({ children }: any) => <div>{children}</div>,
}));

describe('TableComponents', () => {
  it('guards global and local actions per row and honors enclosing restrictions', () => {
    const visible = { id: 'v', name: 'visible', type: 'Json', value: { allowed: true } };
    const restricted = { id: 'r', name: 'hidden', type: 'Json', value: { secret: true }, valueRedacted: true };
    const { rerender } = render(<GlobalVariablesTable status="ACTIVE" data={{ visible, hidden: restricted }} openVariableEditor={vi.fn()} />);
    const verify = () => {
      expect(screen.getByRole('button', { name: 'View JSON visible' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'View JSON hidden' })).toBeNull();
      expect(screen.getByText('Restricted')).toBeVisible();
      const actions = screen.getAllByRole('button', { name: 'Copy value' });
      expect(actions[0]).toBeEnabled();
      expect(actions[1]).toBeDisabled();
    };
    verify();
    expect(screen.getAllByRole('button', { name: 'Edit' })[1]).toBeDisabled();
    // Reused adapter IDs must never select the other row's raw value.
    rerender(<LocalVariablesTable data={[visible, { ...restricted, id: visible.id }]} />);
    verify();
    rerender(<LocalVariablesTable data={[visible, restricted]} redactValues />);
    expect(screen.queryByRole('button', { name: /View JSON/ })).toBeNull();
    expect(screen.getAllByText('Restricted')).toHaveLength(2);
  });

  it('shows Java fields read-only alongside editable native JSON', () => {
    const openVariableEditor = vi.fn();
    const openVariableHistory = vi.fn();
    const details = { type: 'Json', value: { approved: true } };
    render(<GlobalVariablesTable status="ACTIVE" openVariableEditor={openVariableEditor}
      openVariableHistory={openVariableHistory} data={{
        statuses: { type: 'Object', value: ['ISSUED', 'LAPSED'], valueInfo: { serializationDataFormat: 'application/x-java-serialized-object' } },
        details,
      }} />);
    expect(screen.getByRole('button', { name: 'View object statuses' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'View JSON details' })).toBeVisible();
    const [previewEdit, jsonEdit] = screen.getAllByRole('button', { name: 'Edit' });
    expect(previewEdit).toBeDisabled();
    fireEvent.click(previewEdit);
    fireEvent.click(jsonEdit);
    expect(openVariableEditor).toHaveBeenCalledExactlyOnceWith('details', details);
    fireEvent.click(screen.getAllByRole('button', { name: 'History' })[0]);
    expect(openVariableHistory).toHaveBeenCalledWith(expect.objectContaining({ currentValue: ['ISSUED', 'LAPSED'] }));
  });

  it('disables copying incomplete objects in global and local menus', () => {
    const partial = { name: 'attachment', type: 'Object', value: { keep: true, skipped: null },
      javaPreview: { status: 'available' as const, fields: [],
        omitted: [{ path: ['skipped'], reason: 'custom' as const }] } };
    render(<>
      <GlobalVariablesTable status="ACTIVE" data={{ attachment: partial }} openVariableEditor={vi.fn()} />
      <LocalVariablesTable data={[partial]} />
    </>);
    expect(screen.getAllByRole('button', { name: 'View partial object attachment' })).toHaveLength(2);
    const copy = screen.getAllByRole('button', { name: 'Copy value' });
    expect(copy).toHaveLength(2);
    for (const button of copy) expect(button).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
  });

  it('renders empty state for local variables', () => {
    render(<LocalVariablesTable data={[]} />);
    expect(screen.getByText('No variables.')).toBeInTheDocument();
  });

  it('renders empty state for global variables', () => {
    render(<GlobalVariablesTable data={{}} />);
    expect(screen.getByText('No variables.')).toBeInTheDocument();
  });

  it('opens history for a global variable using the resolved history target', () => {
    const openVariableHistory = vi.fn();

    render(
      <GlobalVariablesTable
        data={{ amount: { value: 100, type: 'Integer' } }}
        openVariableHistory={openVariableHistory}
        historyTargetsByName={{
          amount: {
            variableInstanceId: 'var-1',
            variableName: 'amount',
            scope: 'global',
            activityInstanceId: null,
            currentType: 'Integer',
            currentValue: 100,
          },
        }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'History' }));

    expect(openVariableHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        variableInstanceId: 'var-1',
        variableName: 'amount',
        scope: 'global',
      })
    );
  });

  it('opens history for a local variable using the row historic instance id', () => {
    const openVariableHistory = vi.fn();

    render(
      <LocalVariablesTable
        data={[
          {
            id: 'hist-var-1',
            name: 'approved',
            value: true,
            type: 'Boolean',
            activityInstanceId: 'act-1',
          },
        ]}
        openVariableHistory={openVariableHistory}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'History' }));

    expect(openVariableHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        variableInstanceId: 'hist-var-1',
        variableName: 'approved',
        scope: 'local',
        activityInstanceId: 'act-1',
      })
    );
  });

  it('keeps global variable edit visible but disabled when variable updates are denied', () => {
    const openVariableEditor = vi.fn();

    render(
      <GlobalVariablesTable
        data={{ amount: { value: 100, type: 'Integer' } }}
        status="ACTIVE"
        openVariableEditor={openVariableEditor}
        canEditVariables={false}
        variableEditUnavailableReason="Missing permission engine:variables:edit"
      />
    );

    const editButton = screen.getByRole('button', { name: 'Edit' });
    expect(editButton).toBeDisabled();
    expect(editButton).toHaveAttribute('title', 'Missing permission engine:variables:edit');

    fireEvent.click(editButton);
    expect(openVariableEditor).not.toHaveBeenCalled();
  });

  it('redacts global variable values and disables value actions when variable reads are denied', () => {
    const openVariableEditor = vi.fn();
    const openVariableHistory = vi.fn();

    render(
      <GlobalVariablesTable
        data={{ amount: { value: 100, type: 'Integer' } }}
        status="ACTIVE"
        openVariableEditor={openVariableEditor}
        openVariableHistory={openVariableHistory}
        redactValues
        valueUnavailableReason="Missing permission engine:instance:view"
        canViewVariableHistory={false}
        variableHistoryUnavailableReason="Missing permission engine:instance:view"
      />
    );

    expect(screen.getByText('Restricted')).toBeInTheDocument();

    const editButton = screen.getByRole('button', { name: 'Edit' });
    expect(editButton).toBeDisabled();
    expect(editButton).toHaveAttribute('title', 'Missing permission engine:instance:view');

    const historyButton = screen.getByRole('button', { name: 'History' });
    expect(historyButton).toBeDisabled();
    expect(historyButton).toHaveAttribute('title', 'Missing permission engine:instance:view');

    const copyValueButton = screen.getByRole('button', { name: 'Copy value' });
    expect(copyValueButton).toBeDisabled();
    expect(copyValueButton).toHaveAttribute('title', 'Missing permission engine:instance:view');

    fireEvent.click(editButton);
    fireEvent.click(historyButton);
    expect(openVariableEditor).not.toHaveBeenCalled();
    expect(openVariableHistory).not.toHaveBeenCalled();
  });

  it('honors the backend valueRedacted marker even when the caller did not precompute a UI redaction flag', () => {
    const openVariableEditor = vi.fn();

    render(
      <GlobalVariablesTable
        data={{ customerReference: { value: null, type: 'String', valueRedacted: true } }}
        status="ACTIVE"
        openVariableEditor={openVariableEditor}
        canEditVariables
      />
    );

    expect(screen.getByText('Restricted')).toBeInTheDocument();
    const editButton = screen.getByRole('button', { name: 'Edit' });
    expect(editButton).toBeDisabled();
    expect(editButton).toHaveAttribute('title', 'Variable value access is required');
    fireEvent.click(editButton);
    expect(openVariableEditor).not.toHaveBeenCalled();
  });
});
