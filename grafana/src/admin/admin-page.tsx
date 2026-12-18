import React, { type ReactNode, useState } from 'react';
import { useAsync } from 'react-use';
import { type NavModelItem, store } from '@grafana/data';
import { config, DataSourcePicker, getDataSourceSrv, PluginPage } from '@grafana/runtime';
import { Alert, Field, LinkButton, LoadingPlaceholder, Stack } from '@grafana/ui';
import type { DatahubClient, Token } from '../client';
import type { DataSource } from '../datasource/datasource';
import { DATASOURCE_TYPE, errorMessage, errorStatus } from './api';

export type Admin = {
  uid: string;
  client: DatahubClient;
  current: Token;
};

// Per org, like Explore's last data source: uids differ between orgs sharing one localStorage.
const STORAGE_KEY = `vallen-datahub-app.datasource.${config.bootData.user.orgId}`;

/** The user's last choice, else the default data source. */
function useDataSourceUid() {
  const [uid, setUid] = useState(() => {
    const list = getDataSourceSrv().getList({ pluginId: DATASOURCE_TYPE });
    const stored: unknown = store.get(STORAGE_KEY);
    return (list.find((ds) => ds.uid === stored) ?? list.find((ds) => ds.isDefault) ?? list[0])?.uid;
  });
  const choose = (next: string) => {
    setUid(next);
    store.set(STORAGE_KEY, next);
  };
  return [uid, choose] as const;
}

const isAdminToken = (token: Token) => token.permissions.includes('admin');

function ConfigureAlert({ uid, title }: { uid: string; title: string }) {
  return (
    <Alert severity="warning" title={title}>
      <p>
        This page acts with the data source&apos;s token. Configure the data source with a token holding admin, e.g.
        _admin.
      </p>
      <LinkButton variant="secondary" href={`/connections/datasources/edit/${uid}`}>
        Configure data source
      </LinkButton>
    </Alert>
  );
}

/** Picks the data source whose server the page manages and checks what its token may do. */
export function AdminPage({
  actions,
  pageNav,
  children,
}: {
  actions?: ReactNode;
  pageNav?: NavModelItem;
  children: (admin: Admin) => ReactNode;
}) {
  const [uid, choose] = useDataSourceUid();
  const admin = useAsync(async (): Promise<Admin | undefined> => {
    if (!uid) {
      return undefined;
    }
    const { client } = (await getDataSourceSrv().get(uid)) as DataSource;
    return { uid, client, current: await client.fetchCurrentToken() };
  }, [uid]);
  // useAsync keeps the previous data source's value for one render after a switch.
  const loading = admin.loading || (admin.value !== undefined && admin.value.uid !== uid);

  let body: ReactNode;
  let pageActions: ReactNode;
  if (!uid) {
    body = <Alert title="No Vallen DataHub data source">Add a Vallen DataHub data source first.</Alert>;
  } else if (loading) {
    body = <LoadingPlaceholder text="Checking the data source's token…" />;
  } else if (errorStatus(admin.error) === 401) {
    body = <ConfigureAlert uid={uid} title="The data source's token was rejected" />;
  } else if (admin.error || !admin.value) {
    body = <Alert title="Can't reach the Vallen DataHub API">{errorMessage(admin.error)}</Alert>;
  } else if (!isAdminToken(admin.value.current)) {
    body = <ConfigureAlert uid={uid} title={`Token ${admin.value.current.name} can't manage this DataHub`} />;
  } else {
    body = <React.Fragment key={uid}>{children(admin.value)}</React.Fragment>;
    pageActions = actions;
  }

  return (
    <PluginPage actions={pageActions} pageNav={pageNav}>
      <Stack direction="column" gap={2}>
        {uid && (
          <Field label="Data source" noMargin>
            <DataSourcePicker
              type={DATASOURCE_TYPE}
              // type alone still lists "-- Grafana --"
              filter={(ds) => ds.type === DATASOURCE_TYPE}
              current={uid}
              noDefault
              width={40}
              onChange={(ds) => choose(ds.uid)}
            />
          </Field>
        )}
        {body}
      </Stack>
    </PluginPage>
  );
}
