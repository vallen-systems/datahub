import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { NodeRulesEditor } from './node-rules-editor';
import type { NodeRule } from './types';

const SVG_WITH_A = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/></svg>';

const rule = (nodeId: string): NodeRule => ({ nodeId, base: {}, thresholds: [] });

const renderEditor = (content: string, value: NodeRule[]) => {
  const onChange = jest.fn();
  render(
    <NodeRulesEditor
      value={value}
      onChange={onChange}
      context={{ data: [], options: { svg: { filename: '', content } } } as never}
      item={{} as never}
    />
  );
  return onChange;
};

describe('NodeRulesEditor', () => {
  test.each([
    ['SVG lacks the element', SVG_WITH_A, [rule('a'), rule('b')], [rule('a')]],
    ['no SVG', '', [rule('b')], []],
  ])('removes rules for missing elements: %s', (_, content, value, expected) => {
    const onChange = renderEditor(content, value);
    fireEvent.click(screen.getByRole('button', { name: /Remove 1 rule\(s\) for elements not in the SVG/ }));
    expect(onChange).toHaveBeenCalledWith(expected);
  });

  test('offers no removal when every rule has its element', () => {
    renderEditor(SVG_WITH_A, [rule('a')]);
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });
});
