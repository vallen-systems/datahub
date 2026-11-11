---
paths:
  - "server/**/*.ts"
---

# Server errors

- Impossible states: `assert`.
- Errors a caller can cause: `throw` a domain error.
- Messages: sentence case, no trailing period, values `"quoted"` or after a colon (`Unknown table: ${table}`). Except Influx routes: lowercase, as they chain into `partial write: line 2: …`.
