import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { parseSvg } from './svg';
import { SvgUploader } from './svg-uploader';

const upload = (markup: string) => {
  const onChange = jest.fn();
  const { container } = render(
    <SvgUploader value={undefined!} onChange={onChange} context={{} as never} item={{} as never} />
  );
  // jsdom's File lacks text().
  const file = Object.assign(new File([markup], 'a.svg'), { text: async () => markup });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  return onChange;
};

describe('SvgUploader', () => {
  test('stores XML that parses again, keeping U+00A0 and < in attributes', async () => {
    const onChange = upload(
      '<svg xmlns="http://www.w3.org/2000/svg"><text id="t" aria-label="a&lt;b">A B</text></svg>'
    );
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const svg = parseSvg(onChange.mock.calls[0][0].content)!;
    expect(svg.querySelector('#t')?.textContent).toBe('A B');
    expect(svg.querySelector('#t')?.getAttribute('aria-label')).toBe('a<b');
  });

  test('rejects a file that is not SVG', async () => {
    const onChange = upload('<html><body/></html>');
    expect(await screen.findByText('Not a valid SVG file.')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
