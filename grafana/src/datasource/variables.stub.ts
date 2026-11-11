import { setTemplateSrv, type TemplateSrv } from '@grafana/runtime';

/** Puts the code under test on a dashboard with `variables`; an array value makes a multi-value one. */
export function stubVariables(variables: Record<string, string | string[]>) {
  setTemplateSrv({
    getVariables: () =>
      Object.entries(variables).map(([name, value]) => ({
        type: 'custom',
        name,
        multi: Array.isArray(value),
        includeAll: false,
      })),
    replace: (target = '', _scopedVars?: unknown, format?: (value: string | string[]) => string) =>
      target.replace(/\$(\w+)/g, (match, name: string) => {
        const value = variables[name];
        return value === undefined ? match : format ? format(value) : String(value);
      }),
    containsTemplate: (target = '') => /\$\w+/.test(target),
  } as unknown as TemplateSrv);
}
