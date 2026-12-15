import React, { useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { locationUtil, type Field, type GrafanaTheme2, type PanelProps } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { Portal, useStyles2, VizTooltipContainer } from '@grafana/ui';
import { TransformComponent, TransformWrapper } from 'react-zoom-pan-pinch';
import { resolveRules, type ResolvedRule } from './evaluate';
import { applyStyle, findElementById, prepareSvg } from './svg';
import type { SvgPanelOptions } from './types';

type Props = PanelProps<SvgPanelOptions>;

type Tooltip = {
  nodeId: string;
  x: number;
  y: number;
};

function navigateTo(link: string): void {
  try {
    const url = new URL(link, document.baseURI);
    if (url.origin === window.location.origin) {
      locationService.push(locationUtil.stripBaseFromUrl(url.pathname + url.search + url.hash));
    } else if (url.protocol === 'http:' || url.protocol === 'https:') {
      window.location.href = url.href;
    }
  } catch {
    // Invalid URL, or one the router rejects (it decodes `/%5Cx` to the cross-origin `/\x`).
  }
}

function formatValue(field: Field, value: number | null): string {
  const display = field.display?.(value);
  const formatted = display && `${display.text ?? ''}${display.suffix ? ` ${display.suffix}` : ''}`.trim();
  return formatted || (value === null ? 'null' : String(value));
}

function tooltipFor(rule: ResolvedRule): { name?: string; metric?: string } | null {
  if (!rule.match && !rule.name) {
    return null;
  }
  const metric = rule.match
    ? `${rule.match.displayName}: ${formatValue(rule.match.field, rule.match.value)}`
    : undefined;
  return { name: rule.name, metric };
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrapper: css({
    overflow: 'hidden',
    // Clips the SVG's `:host` rules, which override the host's own styles.
    contain: 'paint',
    background: theme.colors.background.primary,
  }),
  svgHost: css({
    width: '100%',
    height: '100%',
  }),
  placeholder: css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: theme.colors.text.secondary,
    fontStyle: 'italic',
  }),
  tooltipName: css({
    fontWeight: theme.typography.fontWeightMedium,
    color: theme.colors.text.primary,
  }),
  tooltipMetric: css({
    color: theme.colors.text.secondary,
  }),
});

export function SvgPanel({ options, data, width, height, replaceVariables }: Props) {
  const styles = useStyles2(getStyles);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);

  const svg = useMemo(() => prepareSvg(options.svg?.content ?? ''), [options.svg?.content]);
  const resolved = useMemo(() => resolveRules(options.nodes, data.series), [options.nodes, data.series]);
  const ruleById = useMemo(() => new Map(resolved.map((r) => [r.nodeId, r])), [resolved]);
  const ruleSelector = useMemo(
    () => [...ruleById.keys()].map((id) => `[id="${CSS.escape(id)}"]`).join(','),
    [ruleById]
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !svg) {
      return;
    }
    // A shadow root keeps the SVG's <style> from styling the rest of Grafana.
    const shadow = container.shadowRoot ?? container.attachShadow({ mode: 'open' });
    shadow.appendChild(svg);
    return () => {
      shadow.replaceChildren();
      // The hovered SVG element is gone, so mouseleave never fires —
      // clear the tooltip to avoid a stale display.
      setTooltip(null);
    };
  }, [svg]);

  useEffect(() => {
    if (!svg) {
      return;
    }
    const restores: Array<() => void> = [];
    for (const r of resolved) {
      const node = findElementById(svg, r.nodeId);
      if (!node) {
        continue;
      }
      restores.push(applyStyle(node, r.style));
      if (r.link) {
        const cursor = node.style.cursor;
        node.style.cursor = 'pointer';
        restores.push(() => {
          node.style.cursor = cursor;
        });
      }
    }
    return () => restores.reverse().forEach((restore) => restore());
  }, [svg, resolved]);

  const ruleAt = (event: React.SyntheticEvent): ResolvedRule | null => {
    // The event's target is the shadow host; the hit element is first in the composed path.
    const target = event.nativeEvent.composedPath()[0];
    if (!ruleSelector || !(target instanceof Element)) {
      return null;
    }
    const el = target.closest(ruleSelector);
    return el ? (ruleById.get(el.getAttribute('id')!) ?? null) : null;
  };

  if (!svg) {
    return (
      <div className={styles.placeholder} style={{ width, height }}>
        {options.svg?.content
          ? 'Invalid SVG. Re-upload it in the panel editor.'
          : 'Upload an SVG in the panel editor to get started.'}
      </div>
    );
  }

  const tooltipRule = tooltip && ruleById.get(tooltip.nodeId);
  const tooltipContent = tooltipRule && tooltipFor(tooltipRule);

  return (
    <div className={styles.wrapper} style={{ width, height }}>
      <TransformWrapper
        minScale={0.5}
        maxScale={20}
        smooth={false}
        wheel={{ step: 0.05 }}
        doubleClick={{ mode: 'reset' }}
        panning={{ velocityDisabled: true }}
      >
        <TransformComponent
          wrapperStyle={{ width: '100%', height: '100%' }}
          contentStyle={{ width: '100%', height: '100%' }}
        >
          <div
            ref={containerRef}
            className={styles.svgHost}
            onMouseMove={(e) => {
              const rule = ruleAt(e);
              setTooltip(rule ? { nodeId: rule.nodeId, x: e.clientX, y: e.clientY } : null);
            }}
            onMouseLeave={() => setTooltip(null)}
            onClick={(e) => {
              const link = ruleAt(e)?.link;
              if (link) {
                navigateTo(replaceVariables(link));
              }
            }}
          />
        </TransformComponent>
      </TransformWrapper>
      {tooltip && tooltipContent && (
        <Portal>
          <VizTooltipContainer position={{ x: tooltip.x, y: tooltip.y }} offset={{ x: 12, y: 12 }}>
            {tooltipContent.name && <div className={styles.tooltipName}>{tooltipContent.name}</div>}
            {tooltipContent.metric && <div className={styles.tooltipMetric}>{tooltipContent.metric}</div>}
          </VizTooltipContainer>
        </Portal>
      )}
    </div>
  );
}
