import React, { type ChangeEvent } from 'react';
import type { DataSourcePluginOptionsEditorProps } from '@grafana/data';
import { Field, Input, SecretInput } from '@grafana/ui';
import type { Config, SecureJsonData } from '../types';
import { TEST_IDS } from '../../components/test-ids';

type Props = DataSourcePluginOptionsEditorProps<Config, SecureJsonData>;

export function ConfigEditor({ options, onOptionsChange }: Props) {
  const { secureJsonData, secureJsonFields } = options;

  const onUrlChange = (event: ChangeEvent<HTMLInputElement>) => {
    onOptionsChange({ ...options, url: event.target.value });
  };

  const onTokenChange = (event: ChangeEvent<HTMLInputElement>) => {
    onOptionsChange({
      ...options,
      secureJsonData: { ...secureJsonData, token: event.target.value },
    });
  };

  const onTokenReset = () => {
    onOptionsChange({
      ...options,
      secureJsonFields: { ...secureJsonFields, token: false },
      secureJsonData: { ...secureJsonData, token: '' },
    });
  };

  return (
    <>
      <Field label="URL" description="Base URL of the DataHub server">
        <Input
          width={60}
          id="config-editor-url"
          data-testid={TEST_IDS.configEditor.url}
          value={options.url}
          placeholder="http://localhost:8000"
          onChange={onUrlChange}
        />
      </Field>
      <Field label="Token" description="Secret token for authenticating requests to the server">
        <SecretInput
          width={60}
          id="config-editor-token"
          data-testid={TEST_IDS.configEditor.token}
          isConfigured={secureJsonFields?.token ?? false}
          value={secureJsonData?.token ?? ''}
          placeholder="Your secret token"
          onChange={onTokenChange}
          onReset={onTokenReset}
        />
      </Field>
    </>
  );
}
