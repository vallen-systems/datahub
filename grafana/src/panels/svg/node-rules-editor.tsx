import React, { useMemo, useState } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2, StandardEditorProps } from '@grafana/data';
import { Button, Collapse, Icon, Stack, useStyles2 } from '@grafana/ui';
import { extractNodes } from './svg';
import type { BaseRule, NodeRule, SvgPanelOptions, ThresholdRule } from './types';
import { NodeRuleBody } from './node-rule-row';

type Props = StandardEditorProps<NodeRule[], unknown, SvgPanelOptions>;

type ThresholdDotsProps = {
  base: BaseRule;
  thresholds: ThresholdRule[];
};

const getStyles = (theme: GrafanaTheme2) => ({
  empty: css({
    color: theme.colors.text.secondary,
    fontStyle: 'italic',
    fontSize: theme.typography.sm.fontSize,
  }),
  header: css({
    display: 'flex',
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    minWidth: 0,
    gap: theme.spacing(1),
  }),
  title: css({
    fontSize: theme.typography.sm.fontSize,
    fontWeight: theme.typography.fontWeightRegular,
    color: theme.colors.text.primary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flex: 1,
    minWidth: 0,
  }),
  summary: css({
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    flexShrink: 0,
  }),
  metric: css({
    fontSize: theme.typography.sm.fontSize,
    color: theme.colors.text.secondary,
    fontFamily: theme.typography.fontFamilyMonospace,
  }),
  dots: css({
    display: 'inline-flex',
    gap: 2,
  }),
  dot: css({
    width: 8,
    height: 8,
    borderRadius: '50%',
    border: `1px solid ${theme.colors.border.weak}`,
  }),
  linkIcon: css({
    color: theme.colors.text.secondary,
  }),
});

function ThresholdDots({ base, thresholds }: ThresholdDotsProps) {
  const styles = useStyles2(getStyles);
  const sorted = [...thresholds].sort((a, b) => a.value - b.value);
  const ordered = [base, ...sorted].filter((r) => r.fillColor !== undefined);
  if (ordered.length === 0) {
    return null;
  }
  return (
    <span className={styles.dots}>
      {ordered.slice(0, 5).map((t, i) => (
        // eslint-disable-next-line react/no-array-index-key -- static, never reordered
        <span key={i} className={styles.dot} style={{ background: t.fillColor }} />
      ))}
    </span>
  );
}

type HeaderSummaryProps = {
  rule: NodeRule;
  svgName: string | undefined;
};

function HeaderSummary({ rule, svgName }: HeaderSummaryProps) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.header}>
      <span className={styles.title}>
        {svgName && `${svgName} `}
        <span className={styles.metric}>#{rule.nodeId}</span>
      </span>
      <span className={styles.summary}>
        {rule.fieldName && <span className={styles.metric}>{rule.fieldName}</span>}
        <ThresholdDots base={rule.base} thresholds={rule.thresholds} />
        {rule.link && <Icon name="link" size="sm" className={styles.linkIcon} />}
      </span>
    </div>
  );
}

export function NodeRulesEditor({ value, onChange, context }: Props) {
  const styles = useStyles2(getStyles);
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());

  const svgNodes = useMemo(() => extractNodes(context.options?.svg?.content ?? ''), [context.options?.svg?.content]);

  const rules = useMemo(() => value ?? [], [value]);
  const ruleByNodeId = useMemo(() => new Map(rules.map((r) => [r.nodeId, r])), [rules]);
  const orphans = useMemo(() => {
    const ids = new Set(svgNodes.map((n) => n.id));
    return rules.filter((r) => !ids.has(r.nodeId));
  }, [svgNodes, rules]);

  const upsert = (next: NodeRule) => {
    onChange([...rules.filter((r) => r.nodeId !== next.nodeId), next]);
  };

  const toggle = (nodeId: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  };

  const removeOrphans = orphans.length > 0 && (
    <Button
      variant="secondary"
      size="sm"
      icon="trash-alt"
      onClick={() => onChange(rules.filter((r) => !orphans.includes(r)))}
    >
      Remove {orphans.length} rule(s) for elements not in the SVG
    </Button>
  );

  if (svgNodes.length === 0) {
    return (
      <Stack direction="column" gap={1}>
        <span className={styles.empty}>Upload an SVG to start configuring elements.</span>
        {removeOrphans}
      </Stack>
    );
  }

  return (
    <Stack direction="column" gap={0}>
      {svgNodes.map(({ id, name: svgName }) => {
        const rule: NodeRule = ruleByNodeId.get(id) ?? { nodeId: id, base: {}, thresholds: [] };
        return (
          <Collapse
            key={id}
            label={<HeaderSummary rule={rule} svgName={svgName} />}
            isOpen={openIds.has(id)}
            onToggle={() => toggle(id)}
          >
            <NodeRuleBody rule={rule} data={context.data} onChange={upsert} />
          </Collapse>
        );
      })}
      {removeOrphans}
    </Stack>
  );
}
