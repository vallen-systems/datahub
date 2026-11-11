import React from 'react';
import { render, screen } from '@testing-library/react';
import { FormatSelect } from './format-select';
import type { QuerySpec } from '../types';

const TIMESERIES: QuerySpec = {
  version: 1,
  dimensions: [{ kind: 'time' }],
  aggregations: [{ column: 'x', fn: 'avg' }],
};

describe('FormatSelect', () => {
  test('shows a pin the spec cannot render as Auto', () => {
    render(<FormatSelect spec={TIMESERIES} format="histogram" onChange={jest.fn()} />);
    expect(screen.getByLabelText('Auto')).toBeChecked();
  });

  test('shows a pin the spec can render', () => {
    render(<FormatSelect spec={TIMESERIES} format="table" onChange={jest.fn()} />);
    expect(screen.getByLabelText('Table')).toBeChecked();
  });
});
