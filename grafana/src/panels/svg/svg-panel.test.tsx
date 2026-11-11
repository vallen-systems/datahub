import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { FieldType, toDataFrame, type PanelProps } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { SvgPanel } from './svg-panel';
import type { SvgPanelOptions } from './types';

function panel(options: SvgPanelOptions, value = 0) {
  const props = {
    options,
    data: { series: [toDataFrame({ fields: [{ name: 'v', type: FieldType.number, values: [value] }] })] },
    width: 100,
    height: 100,
    replaceVariables: (s: string) => s,
  } as unknown as PanelProps<SvgPanelOptions>;
  return (
    <React.StrictMode>
      <SvgPanel {...props} />
    </React.StrictMode>
  );
}

// `container` is the shadow root holding the SVG, if any.
function renderPanel(options: SvgPanelOptions, value?: number) {
  const result = render(panel(options, value));
  const shadow = [...result.container.querySelectorAll('div')].find((d) => d.shadowRoot)?.shadowRoot;
  return { ...result, container: shadow ?? result.container };
}

// VizTooltipContainer measures itself.
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(() => jest.restoreAllMocks());

test('shows a message instead of a blank panel when the stored SVG is invalid', () => {
  renderPanel({ svg: { filename: 'a.svg', content: '<svg>&nbsp;</svg>' }, nodes: [] });
  expect(screen.getByText('Invalid SVG. Re-upload it in the panel editor.')).toBeInTheDocument();
});

test.each([
  ['/d/abc?x=1#h', '/d/abc?x=1#h'],
  ['d/abc', '/d/abc'],
  ['http://localhost/d/abc', '/d/abc'],
  ['//evil.com/x', undefined],
  ['/\\evil.com', undefined],
  ['/\t/evil.com', undefined],
  ['javascript:alert(1)', undefined],
])('clicking a node linked to %j pushes %j', (link, expected) => {
  const push = jest.spyOn(locationService, 'push').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { container } = renderPanel({
    svg: { filename: 'a.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><rect id="n"/></svg>' },
    nodes: [{ nodeId: 'n', link, base: {}, thresholds: [] }],
  });

  fireEvent.click(container.querySelector('#n')!);

  expect(push.mock.calls).toEqual(expected ? [[expected]] : []);
});

test('a refresh restyles the mounted SVG and keeps the tooltip live', () => {
  const nodes = [
    { nodeId: 'n', name: 'Pump', fieldName: 'v', base: {}, thresholds: [{ value: 10, fillColor: 'red' }] },
  ];
  const rectSvg = { filename: 'a.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><rect id="n"/></svg>' };
  const { container, rerender } = renderPanel({ svg: rectSvg, nodes }, 5);
  const svg = container.querySelector('svg');
  fireEvent.mouseMove(container.querySelector('#n')!);
  expect(screen.getByText('v: 5')).toBeInTheDocument();

  rerender(panel({ svg: rectSvg, nodes }, 20));

  expect(container.querySelector('svg')).toBe(svg);
  expect(screen.getByText('v: 20')).toBeInTheDocument();

  const circleSvg = { filename: 'b.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><circle id="n"/></svg>' };
  rerender(panel({ svg: circleSvg, nodes }, 20));

  expect(container.querySelectorAll('svg')).toHaveLength(1);
  expect(screen.queryByText('v: 20')).not.toBeInTheDocument();
  expect(container.querySelector<SVGElement>('circle#n')!.style.fill).toBe('red');
});

test('restores the original inline fills when no rule applies anymore', () => {
  const svg = {
    filename: 'a.svg',
    content:
      '<svg xmlns="http://www.w3.org/2000/svg"><g id="g"><rect id="a" style="fill:blue !important"/><rect id="b"/></g></svg>',
  };
  const nodes = [
    { nodeId: 'g', fieldName: 'v', base: {}, thresholds: [{ value: 10, fillColor: 'red' }] },
    { nodeId: 'a', fieldName: 'v', base: {}, thresholds: [{ value: 10, fillColor: 'green' }] },
  ];
  const { container, rerender } = renderPanel({ svg, nodes }, 20);
  const a = container.querySelector<SVGElement>('#a')!;
  const b = container.querySelector<SVGElement>('#b')!;
  expect([a.style.fill, b.style.fill]).toEqual(['green', 'red']);

  rerender(panel({ svg, nodes }, 0));

  expect([a.style.getPropertyValue('fill'), a.style.getPropertyPriority('fill')]).toEqual(['blue', 'important']);
  expect(b.style.getPropertyValue('fill')).toBe('');
});
