export const DATASOURCE = { type: 'vallen-datahub-datasource', uid: 'datahub' } as const;

export const SEED = { database: 'e2e', table: 'hits' } as const;

/** A second database, for variables that chain on `$database`. */
export const SEED_OTHER = { database: 'e2e-other', table: 'events' } as const;

/** 2020-01-01 12:00:00 to 12:00:03 UTC, as `/api/ds/query` takes it. */
export const RANGE = { from: '1577880000000', to: '1577880003000' };
