const APP_URL = '/a/vallen-datahub-app';

export const DATABASES_URL = `${APP_URL}/databases`;

export const TOKENS_URL = `${APP_URL}/tokens`;

export const databaseUrl = (name: string) => `${DATABASES_URL}/${encodeURIComponent(name)}`;

/** Query param that opens a page's create drawer. */
export const CREATE_PARAM = 'new';

/** The tokens page with its create drawer open, `database` preselected. */
export function newTokenUrl(database: string) {
  const params = new URLSearchParams({ database, [CREATE_PARAM]: '' });
  return `${TOKENS_URL}?${params}`;
}
