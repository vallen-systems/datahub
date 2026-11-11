import React, { useState } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2, StandardEditorProps } from '@grafana/data';
import { FileUpload, Stack, useStyles2 } from '@grafana/ui';
import { parseSvg } from './svg';
import type { SvgSource } from './types';

type Props = StandardEditorProps<SvgSource>;

export function SvgUploader({ value, onChange }: Props) {
  const styles = useStyles2(getStyles);
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (file: File) => {
    setError(null);
    try {
      const svg = parseSvg(await file.text());
      if (!svg) {
        setError('Not a valid SVG file.');
        return;
      }
      onChange({ filename: file.name, content: new XMLSerializer().serializeToString(svg) });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to read file');
    }
  };

  const hasSvg = Boolean(value?.content);

  return (
    <Stack direction="column" gap={1}>
      <FileUpload
        accept=".svg,image/svg+xml"
        onFileUpload={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) {
            void handleFile(file);
          }
          event.currentTarget.value = '';
        }}
      >
        {hasSvg ? 'Replace SVG' : 'Upload SVG'}
      </FileUpload>
      {hasSvg && (
        <span className={styles.filename}>
          {value.filename || 'unnamed.svg'} ({formatBytes(value.content.length)})
        </span>
      )}
      {error && <span className={styles.error}>{error}</span>}
    </Stack>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const getStyles = (theme: GrafanaTheme2) => ({
  filename: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.sm.fontSize,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  error: css({
    color: theme.colors.error.text,
    fontSize: theme.typography.sm.fontSize,
  }),
});
