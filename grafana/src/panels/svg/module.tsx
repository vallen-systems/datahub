import { PanelPlugin } from '@grafana/data';
import { SvgPanel } from './svg-panel';
import { SvgUploader } from './svg-uploader';
import { NodeRulesEditor } from './node-rules-editor';
import { DEFAULT_OPTIONS, type SvgPanelOptions } from './types';

export const plugin = new PanelPlugin<SvgPanelOptions>(SvgPanel).setPanelOptions((builder) =>
  builder
    .addCustomEditor({
      id: 'svg',
      path: 'svg',
      name: 'SVG',
      category: ['SVG'],
      defaultValue: DEFAULT_OPTIONS.svg,
      editor: SvgUploader,
    })
    .addCustomEditor({
      id: 'nodes',
      path: 'nodes',
      name: 'Nodes',
      category: ['Nodes'],
      defaultValue: DEFAULT_OPTIONS.nodes,
      editor: NodeRulesEditor,
    })
);
