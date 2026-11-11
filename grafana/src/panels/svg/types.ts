export type BaseRule = {
  fillColor?: string;
};

export type ThresholdRule = BaseRule & {
  value: number;
};

export type NodeRule = {
  /** SVG element id — identity within the panel options. */
  nodeId: string;
  /** Optional human-readable label shown in the hover tooltip and editor header. */
  name?: string;
  fieldName?: string;
  link?: string;
  base: BaseRule;
  thresholds: ThresholdRule[];
};

export type SvgSource = {
  filename: string;
  /** Sanitized SVG markup. */
  content: string;
};

export type SvgPanelOptions = {
  svg: SvgSource;
  nodes: NodeRule[];
};

export const DEFAULT_OPTIONS: SvgPanelOptions = {
  svg: { filename: '', content: '' },
  nodes: [],
};
