import DOMPurify from 'dompurify';
import type { BaseRule } from './types';

const SHAPE_SELECTOR = 'path,rect,circle,ellipse,polygon,polyline,line';

export function parseSvg(content: string): SVGSVGElement | null {
  if (!content) {
    return null;
  }
  const doc = new DOMParser().parseFromString(content, 'image/svg+xml');
  if (doc.querySelector('parsererror')) {
    return null;
  }
  const root = doc.documentElement;
  if (root?.namespaceURI !== 'http://www.w3.org/2000/svg' || root.localName !== 'svg') {
    return null;
  }
  // Stored content can bypass the uploader (panel or dashboard JSON), so sanitize on every parse.
  DOMPurify.sanitize(root, { IN_PLACE: true, USE_PROFILES: { svg: true, svgFilters: true } });
  // Remote hrefs track viewers; <a> links navigate away (the panel has its own links).
  for (const el of root.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const allowed =
        (attr.value.startsWith('#') && el.localName !== 'a') ||
        (el.localName === 'image' && /^data:image\//i.test(attr.value));
      if (attr.localName === 'href' && !allowed) {
        el.removeAttributeNode(attr);
      }
    }
  }
  return root as unknown as SVGSVGElement;
}

export type SvgNode = {
  id: string;
  name: string | undefined;
};

export function extractNodes(svgContent: string): SvgNode[] {
  const svg = parseSvg(svgContent);
  if (!svg) {
    return [];
  }
  const seen = new Set<string>();
  const nodes: SvgNode[] = [];
  svg.querySelectorAll('[id]').forEach((el) => {
    const id = el.getAttribute('id');
    if (id && !seen.has(id)) {
      seen.add(id);
      nodes.push({ id, name: el.getAttribute('name') || undefined });
    }
  });
  return nodes.sort((a, b) => {
    const aHasName = a.name !== undefined;
    const bHasName = b.name !== undefined;
    if (aHasName !== bHasName) {
      return aHasName ? -1 : 1;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Parses and normalizes the SVG: ensures a viewBox, makes it fill its container,
 * and sets `display: block`.
 */
export function prepareSvg(content: string): SVGSVGElement | null {
  const svg = parseSvg(content);
  if (!svg) {
    return null;
  }
  if (!svg.hasAttribute('viewBox')) {
    const w = svg.getAttribute('width');
    const h = svg.getAttribute('height');
    if (w && h) {
      svg.setAttribute('viewBox', `0 0 ${parseFloat(w)} ${parseFloat(h)}`);
    }
  }
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.style.display = 'block';
  return svg;
}

export function findElementById(svg: SVGSVGElement, id: string): SVGElement | null {
  return svg.querySelector<SVGElement>(`#${CSS.escape(id)}`);
}

/**
 * Applies the rule's fill color to `node` and any descendant shape elements
 * (path, rect, circle, ellipse, polygon, polyline, line). No-op if `fillColor`
 * is undefined, so unset rules don't override the SVG's own styling.
 * Returns a function that restores the previous inline fills.
 */
export function applyStyle(node: SVGElement, rule: BaseRule): () => void {
  const fill = rule.fillColor;
  if (fill === undefined) {
    return () => {};
  }
  const targets: SVGElement[] = [node];
  node.querySelectorAll<SVGElement>(SHAPE_SELECTOR).forEach((el) => targets.push(el));
  const restores = targets.map((t) => {
    const value = t.style.getPropertyValue('fill');
    const priority = t.style.getPropertyPriority('fill');
    t.style.fill = fill;
    return () => t.style.setProperty('fill', value, priority);
  });
  return () => restores.forEach((restore) => restore());
}
