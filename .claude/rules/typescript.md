---
paths:
  - "**/*.{ts,tsx}"
---

# TypeScript naming

- Files and folders: kebab-case, React components included. Dot-suffixes ok (`env.schema.ts`, `foo.test.tsx`).
- Variables, functions, params: camelCase.
- Module-level constants holding data that is never mutated (primitives, regexes, lookup maps, test fixtures): SCREAMING_SNAKE_CASE.
- Function-scoped constants, runtime instances, mutated objects: camelCase.
- Types, classes, components: PascalCase. No `I` prefix. Acronyms as words: `HttpClient`.
- Zod: schema `XSchema`, inferred type `X`.
- No `enum`. Use `const X = {...} as const` plus `type X = (typeof X)[keyof typeof X]`.
