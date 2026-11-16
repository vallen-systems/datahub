---
paths:
  - "server/**/*.ts"
---

# Server errors

- Impossible states: `assert`.
- Errors a caller can cause: `throw` a domain error (`errors.ts`, or one local to the route that maps it). Domain
  and storage code carry no HTTP status.
- Transient driver failures already surface as `UnavailableError`; never map or catch them in a route.
- The route picks the status. `asHttpError` (`http/error.ts`) when the domain message is the answer; a route that
  rewords it builds its `HTTPException` itself (vJSON `toHttpException`, Influx). A domain error left unmapped
  answers 500.
- 404 when the resource the request targets is unknown (path, Influx `?db=`, vJSON database); 422 for any other
  unknown name (body, `select=`); 409 for a duplicate.
- Bare `HTTPException` only where no domain error is involved (auth, body, encoding, Influx parsing, `_admin`'s 409).
- List each status the route maps in `responses`; `createOperation` already adds 400/401/403/413/415/503. Test
  each one: tests fail on an undocumented status a test hits, and on any 500.
- Messages: sentence case, no trailing period, values `"quoted"` or after a colon (`Unknown table: ${table}`).
  Except Influx routes: lowercase, as they chain into `partial write: line 2: …`.
