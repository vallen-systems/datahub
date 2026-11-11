import React from 'react';
import { PluginPage } from '@grafana/runtime';
import { Card, Grid } from '@grafana/ui';
import { DATABASES_URL, TOKENS_URL } from './urls';

const SECTIONS = [
  {
    title: 'Databases',
    description: 'Manage databases that hold your tables and data',
    url: DATABASES_URL,
  },
  {
    title: 'Tokens',
    description: 'Create and delete tokens to access the Vallen DataHub API',
    url: TOKENS_URL,
  },
];

function LandingPage() {
  return (
    <PluginPage subTitle="Manage databases and tokens">
      <Grid gap={3} minColumnWidth={34}>
        {SECTIONS.map((s) => (
          <Card key={s.title} href={s.url} noMargin>
            <Card.Heading>{s.title}</Card.Heading>
            <Card.Description>{s.description}</Card.Description>
          </Card>
        ))}
      </Grid>
    </PluginPage>
  );
}

export default LandingPage;
