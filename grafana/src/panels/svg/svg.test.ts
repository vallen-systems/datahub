import { applyStyle, extractNodes, findElementById, parseSvg, prepareSvg } from './svg';

describe('parseSvg', () => {
  test('parses valid SVG markup', () => {
    const svg = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/></svg>');
    expect(svg).not.toBeNull();
    expect(svg?.tagName.toLowerCase()).toBe('svg');
  });

  test('returns null for empty input', () => {
    expect(parseSvg('')).toBeNull();
  });

  test('returns null when the root element is not an SVG-namespaced <svg>', () => {
    expect(parseSvg('<div/>')).toBeNull();
    expect(parseSvg('<svg><rect/></svg>')).toBeNull();
  });

  test('returns null on unparseable content', () => {
    expect(parseSvg('<svg><<<')).toBeNull();
  });

  test('strips script, event handlers and javascript: links but keeps id and name', () => {
    const svg = parseSvg(`
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)">
        <script>alert(1)</script>
        <image href="x" onerror="alert(1)"/>
        <a xlink:href="javascript:alert(1)"><rect id="r" name="Pump"/></a>
        <foreignObject><iframe src="https://evil.example"/></foreignObject>
      </svg>`)!;
    const markup = svg.outerHTML;
    expect(markup).not.toMatch(/script|onload|onerror|javascript:|foreignObject|iframe/i);
    expect(svg.querySelector('#r')?.getAttribute('name')).toBe('Pump');
  });

  test('keeps only in-document hrefs and inline images', () => {
    const svg = parseSvg(`
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
        <image href="https://evil.example/i.png"/>
        <image xlink:href="//evil.example/i.png"/>
        <image href=" data:image/png;base64,AA"/>
        <a href="https://evil.example"/>
        <a href="#x"/>
        <pattern xlink:href="#p"/>
        <linearGradient xlink:href="https://evil.example/g.svg#g"/>
      </svg>`)!;
    const hrefs = [...svg.querySelectorAll('*')].flatMap((el) =>
      [...el.attributes].filter((a) => a.localName === 'href').map((a) => `${el.localName} ${a.value}`)
    );
    expect(hrefs).toEqual(['image data:image/png;base64,AA', 'pattern #p']);
  });
});

describe('extractNodes', () => {
  test('extracts id and name when both are present', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="a" name="Pump A"/></svg>';
    expect(extractNodes(svg)).toEqual([{ id: 'a', name: 'Pump A' }]);
  });

  test('sets name to undefined when the attribute is absent', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/></svg>';
    expect(extractNodes(svg)).toEqual([{ id: 'a', name: undefined }]);
  });

  test('sets name to undefined when the attribute is an empty string', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="a" name=""/></svg>';
    expect(extractNodes(svg)).toEqual([{ id: 'a', name: undefined }]);
  });

  test('sorts named nodes before unnamed nodes, then by id within each group', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <rect id="c"/>
        <g id="b" name="B"><rect id="a" name="A"/></g>
        <rect id="d"/>
      </svg>
    `;
    expect(extractNodes(svg).map((n) => n.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  test('deduplicates nodes with the same id, keeping the first', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <rect id="a" name="First"/>
        <rect id="a" name="Second"/>
      </svg>
    `;
    expect(extractNodes(svg)).toEqual([{ id: 'a', name: 'First' }]);
  });

  test('returns an empty array for unparseable content', () => {
    expect(extractNodes('not svg')).toEqual([]);
  });
});

describe('prepareSvg', () => {
  test('returns null for empty input', () => {
    expect(prepareSvg('')).toBeNull();
  });

  test('sets width/height/preserveAspectRatio so the SVG fills its container', () => {
    const svg = prepareSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>');
    expect(svg?.getAttribute('width')).toBe('100%');
    expect(svg?.getAttribute('height')).toBe('100%');
    expect(svg?.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(svg?.style.display).toBe('block');
  });

  test('preserves an existing viewBox', () => {
    const svg = prepareSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="1 2 30 40"/>');
    expect(svg?.getAttribute('viewBox')).toBe('1 2 30 40');
  });

  test('synthesises a viewBox from width/height when missing', () => {
    const svg = prepareSvg('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"/>');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 200 100');
  });

  test('parses numeric width/height with units', () => {
    const svg = prepareSvg('<svg xmlns="http://www.w3.org/2000/svg" width="200px" height="100px"/>');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 200 100');
  });

  test('leaves viewBox unset when neither viewBox nor width+height are provided', () => {
    const svg = prepareSvg('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(svg?.hasAttribute('viewBox')).toBe(false);
  });
});

describe('findElementById', () => {
  test('finds a node by id', () => {
    const svg = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/></svg>')!;
    expect(findElementById(svg, 'a')?.tagName.toLowerCase()).toBe('rect');
  });

  test('returns null when no match exists', () => {
    const svg = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/></svg>')!;
    expect(findElementById(svg, 'missing')).toBeNull();
  });

  test('escapes ids that contain CSS special characters', () => {
    const svg = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect id="weird.id:1"/></svg>')!;
    expect(findElementById(svg, 'weird.id:1')?.getAttribute('id')).toBe('weird.id:1');
  });
});

describe('applyStyle', () => {
  const make = (markup: string): SVGSVGElement => parseSvg(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`)!;

  test('does nothing when fillColor is undefined', () => {
    const svg = make('<rect id="a" style="fill:blue"/>');
    const rect = findElementById(svg, 'a')!;
    applyStyle(rect, {});
    expect(rect.style.fill).toBe('blue');
  });

  test('applies fill to a leaf shape', () => {
    const svg = make('<rect id="a"/>');
    const rect = findElementById(svg, 'a')!;
    applyStyle(rect, { fillColor: 'red' });
    expect(rect.style.fill).toBe('red');
  });

  test('applies fill to descendant shapes when targeting a group', () => {
    const svg = make('<g id="g"><rect id="r"/><circle id="c"/><text id="t">x</text></g>');
    const group = findElementById(svg, 'g')!;
    applyStyle(group, { fillColor: 'green' });
    expect((findElementById(svg, 'r') as SVGElement).style.fill).toBe('green');
    expect((findElementById(svg, 'c') as SVGElement).style.fill).toBe('green');
    // text is not in the shape selector
    expect((findElementById(svg, 't') as SVGElement).style.fill).toBe('');
  });
});
