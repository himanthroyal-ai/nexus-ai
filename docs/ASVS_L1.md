# NEXUS AI — OWASP ASVS 5.0 Level 1

Each Level 1 requirement of the **OWASP Application Security Verification Standard 5.0.0** (May 2025; 70 of its 345 requirements are Level 1), with the control in NEXUS that meets it and the test that checks it. The requirement text is shortened here. The full wording is in OWASP's CSV (`5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv` in the OWASP/ASVS repository), and the IDs are its own.

Mapped in Phase 10 (2026-12-16), against the code on branch `phase-10-testing-security`. The 2 rows that could only be checked on the live site were checked in Phase 11 (2026-12-16) and are now **Met**.

| Status | Meaning | Rows |
| --- | --- | --- |
| **Met** | Built, and a named test checks it. | 40 |
| **Met (review)** | True by how the code is built. Checked by reading the code in Phase 10; no test of its own. | 7 |
| **Provider** | Done by Supabase Auth or Cloudflare, not by code of ours. What we set, and what to check at deployment, is noted. | 8 |
| **Not applicable** | NEXUS has no such feature. The note says what would change that. | 15 |
| **Deployment** | Can only be checked on the deployed site. None left since Phase 11. | 0 |

## What this pass found and fixed

1. **A banned account kept working for up to an hour** (V7.4.2). Banning a user in Supabase Auth stops their refresh token, but the access token they already held still read and wrote their data until it expired; the local stack showed it. The database's session check, which every table and the file store run on each query, now also needs the user to exist, not be banned and not be deleted (migration `20261216040000_banned_accounts.sql`).
2. **The project chosen last stayed in the browser after sign-out** (V14.3.1). It is only an id, but it is the account's. Signing out now forgets it, as it already removed the files kept in the browser.
3. **Cloudflare's invocation logs would keep what SECURITY §12 says is never logged** (V14.2.1, and SECURITY §12). Workers Logs writes a line for each request with its URL and query string (the words of a chat search), its headers and the client's IP address (`cf-connecting-ip`). They are now switched off in `apps/api/wrangler.jsonc`. The Worker's own `request` line, with path, status and time, stays.
4. **Tests that were missing or weaker than they looked:**
   - Tokens that aren't valid yet (`nbf`), and tokens that carry their own key or name a key set or certificate to fetch (`jwk`, `jku`, `x5u`), are now tested (V9.1.3, V9.2.1).
   - Three database checks that a refused session "can write nothing" passed for the wrong reason: they wrote `owner_id`, which signed-in users may never write, so the insert failed whatever the session rule said. They now write only what a user may, and a new check shows such a write succeeds for a valid session.
   - `.git` is now among the files the served-files test proves are absent (V13.4.1).
5. **Documentation corrected:**
   - SECURITY §5 named `rehype-sanitize`, which isn't used. Answers are rendered with no raw HTML, so HTML in them is shown as text, and react-markdown's URL filter removes `javascript:` and `data:` links. A test already covered it; the wording was wrong.
   - SECURITY §12 said logs carry an HMAC of the user id. They carry no user id at all.
   - SECURITY §9 described the nightly encrypted backup as running. It is planned for deployment (Phase 11).
   - SECURITY §13 had no time frames for fixing vulnerable dependencies (V15.1.1); it now has them.
   - SECURITY §2 didn't say how sign-in resists guessing (V6.1.1); it now does.

## 1. Encoding and Sanitization

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V1.2.1 | Output encoding fits its context (HTML, attributes, CSS, headers). | Met | React escapes every text it renders. Answers are Markdown with no raw HTML, so HTML in an answer is shown as text. The pages' one inline script is fixed, and its hash is in the policy. Response headers are built from fixed values only (the data download's file name holds only the date). | `apps/web/test/markdown.test.tsx` ("shows HTML in an answer as text"); `e2e/headers.spec.ts` |
| V1.2.2 | URLs built from untrusted data are encoded; only safe protocols. | Met | The browser builds API paths with `encodeURIComponent` and `URLSearchParams`, and the API takes only UUIDs as path ids. Links in answers pass react-markdown's URL filter (`http`, `https`, `mailto` and relative links; `javascript:` and `data:` are removed). Pictures in answers are never loaded. The web reader fetches `http(s)` only, on ports 80 and 443. | `markdown.test.tsx` ("keeps links that could run script out of the page"); `apps/api/test/hostile-requests.test.ts` (non-UUID ids on all 27 routes); `packages/core/test/web-address.test.ts` |
| V1.2.3 | JavaScript and JSON are built with escaping. | Met (review) | JSON is built only by `JSON.stringify` (Hono's `c.json`, and each streamed event). No script is built from data: the site is a static export whose inline script is fixed. | — |
| V1.2.4 | Database queries are parameterized. | Met | Queries go through supabase-js and the Data API, which send values as parameters. SQL functions hold static SQL. The only dynamic SQL runs in a migration, over a fixed list of table names (`format('%I')`). One Data API filter is built from a string: the conversation list's cursor, whose three values are validated first (a boolean, a timestamp pattern, a UUID). | `apps/api/test/conversations.test.ts` ("refuses a tampered cursor"); `e2e/hostile-input.spec.ts`; `supabase/tests/database/24_isolation_catalogue.test.sql` |
| V1.2.5 | Protection against OS command injection. | Not applicable | The backend runs no commands: Workers have no shell or processes (SECURITY §7). Code a user chooses to run runs in their own browser's sandbox. | — |
| V1.3.1 | HTML from WYSIWYG editors is sanitized with a known library. | Not applicable | NEXUS accepts no HTML. Messages are text, shown as text or Markdown without raw HTML. The HTML that mammoth makes of a Word file, in the browser, becomes text blocks, with scripts and styles dropped (`htmlBlocks` in `packages/core/src/rag/blocks.ts`). | `markdown.test.tsx`; `packages/core/test/rag.test.ts` (`htmlBlocks`) |
| V1.3.2 | No `eval()` or other dynamic code execution. | Met | No source file uses `eval` or `new Function` (checked in Phase 10). Every page's policy refuses eval, and zod runs `jitless` so it never tries. The exception is deliberate: "Run" on a code block runs the person's own code, after they agree, in a sandboxed frame with no origin, under its own policy (SECURITY §7). | `e2e/headers.spec.ts` (a planted "eval allowed" was caught); `apps/web/test/sandbox-*.test.ts`; `e2e/code.spec.ts` |
| V1.5.1 | XML parsers are restrictive; external entities are off. | Met (review) | The only XML read is a Word file's, in the browser, by mammoth with `@xmldom/xmldom` 0.8.15, which resolves no external entities. Its worker may fetch only from the site (`connect-src 'self'`). | — |

## 2. Validation and Business Logic

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V2.1.1 | Documentation defines input validation rules. | Met | SECURITY §4 (bodies, text, files), and the API's schemas, published as its OpenAPI document (`/api/v1/openapi.json`, from `packages/shared`). | — |
| V2.2.1 | Input is validated against business expectations (allow lists, ranges, structure). | Met | Every body, query and path is parsed with strict zod schemas: lengths, ranges, enums, item counts, and unknown fields refused. Files are checked by allow list and content. Limits are set per person and per day. | `hostile-requests.test.ts`; `e2e/hostile-input.spec.ts`; `e2e/limits.spec.ts` |
| V2.2.2 | Validation is enforced at a trusted service layer. | Met | The Worker and the database check again everything the browser checks: a file's type, size and first bytes once it is stored, a picture's bytes, a recording's length, and every limit. | `e2e/hostile-input.spec.ts` (files sent past the browser, against the real Storage); `apps/api/test/attachments.test.ts` |
| V2.3.1 | Business flows run in order, without skipped steps. | Met | Onboarding (age, terms, Turnstile) comes first: the database's functions refuse anything else with `onboarding_required`. A consequential tool runs only after the person approves that call. A document is searchable only after the server has checked what arrived. Deleting the account needs a recent sign-in and the typed word. | `supabase/tests/database/02_turns.test.sql`, `10_documents.test.sql`; `apps/api/test/documents.test.ts`, `turn-tools.test.ts`; `e2e/tasks.spec.ts`; `e2e/account-api.spec.ts` |

## 3. Web Frontend Security

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V3.2.1 | Responses can't be rendered in the wrong context. | Met | API responses carry `default-src 'none'`, `nosniff`, no framing and `Cross-Origin-Resource-Policy: same-origin`. The data download is an attachment. People's files are never served from the app's origin: they come from Supabase Storage through one-minute signed links, and the buckets take only document and picture types (no HTML or SVG). | `e2e/headers.spec.ts`; `e2e/hostile-input.spec.ts` |
| V3.2.2 | Text is shown with safe rendering functions. | Met | React renders text as text. The only `dangerouslySetInnerHTML` is the fixed theme script. The QR code Supabase returns as SVG is shown as an image (`data:` URL), never inserted as markup. | `markdown.test.tsx`; `apps/web/test/two-factor.test.ts` |
| V3.3.1 | Cookies are `Secure` with a `__Host-` or `__Secure-` prefix. | Not applicable | NEXUS sets no cookies (checked: no `Set-Cookie`, no `document.cookie`). The session is a bearer token. Turnstile's cookies are Cloudflare's, on its own domain. | — |
| V3.4.1 | HSTS on every response, for at least a year. | Met | `max-age=31536000; includeSubDomains` on every static file (`_headers`) and every API response. | `e2e/headers.spec.ts` (every built file and every route) |
| V3.4.2 | CORS `Access-Control-Allow-Origin` is fixed or allow-listed; `*` only for public content. | Met | The API sends no CORS headers (in local development, exactly the dev page's origin). The code sandbox's files allow `*`; they are public build files. | `e2e/headers.spec.ts` (a preflight from another origin gets nothing) |
| V3.5.1 | Without CORS preflight, requests are checked for coming from the app (CSRF). | Met | Every API request carries the session as an `Authorization` header, never a cookie. A request another site makes from the person's browser has no token. | `apps/api/test/authorization.test.ts` (every route refuses a request without a token) |
| V3.5.2 | Relying on preflight, sensitive calls can't be made without one. | Met | A request a browser sends without preflight can carry neither an `Authorization` header nor a JSON body. Without the header, every route but health answers 401; a body that isn't JSON gets 415. | `authorization.test.ts`; `hostile-requests.test.ts` |
| V3.5.3 | Sensitive operations don't use GET, HEAD or OPTIONS. | Met (review) | The API's 19 GET routes only read (two return a one-minute signed link to the caller's own file). Everything that changes something is POST, PATCH, PUT or DELETE. Checked from the route list. | — |

## 4. API and Web Service

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V4.1.1 | Every response with a body has a matching `Content-Type`, with a charset where the type has one. | Met | Pages, scripts and styles: `text/…; charset=utf-8`. The API: `application/json`, which is UTF-8 by definition and has no charset parameter (RFC 8259). The stream: `text/event-stream; charset=utf-8`. The data download: `application/json; charset=utf-8`. pdf.js's character maps: `application/octet-stream`. | `e2e/headers.spec.ts` (every built file has a type of its own; the stream's type) |
| V4.4.1 | WebSockets use TLS. | Not applicable | NEXUS uses no WebSockets: answers stream over HTTPS. The code sandbox even removes `WebSocket` from its worker. | — |

## 5. File Handling

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V5.2.1 | Only files of a size the app can handle are accepted. | Met | Documents 20 MB each and 50 MB per person; pictures 10 MB in Storage and 5 MB once checked; recordings 4 MB and 2 minutes; CSV 200 columns; PDF pages and Word files' unzipped size limited. The Storage buckets enforce their own maximum. | `e2e/hostile-input.spec.ts`; `apps/api/test/documents.test.ts`, `attachments.test.ts` |
| V5.2.2 | A file's extension matches what is allowed, and its content matches the extension. | Met | Allow list of five document and four picture types, checked by extension, declared type and first bytes, in the browser and again by the server once stored. Pictures are redrawn in the browser and their headers parsed on the server. Recordings are measured from their own bytes. | `e2e/hostile-input.spec.ts`; `apps/web/test/documents-upload.test.ts`, `images.test.ts`; `apps/api/test/attachments.test.ts` |
| V5.3.1 | Uploaded files are never run as server code. | Met | Files are kept in Supabase Storage, never on the app's origin, and nothing on the server runs them. | `e2e/hostile-input.spec.ts` (HTML, SVG and scripts refused by the buckets) |
| V5.3.2 | File paths come from internal data, not user file names. | Met | Storage paths are built from ids: `{owner_id}/{document_id}/original.{ext}`. A file name is cleaned and only shown. | `supabase/tests/database/10_documents.test.sql`; `e2e/hostile-input.spec.ts` |

## 6. Authentication

Sign-in is through GitHub or Google only (OAuth with PKCE, through Supabase Auth). NEXUS has no passwords, so the password rows don't apply yet. When email and password sign-in arrives (Phase 11, only if a free SMTP provider checks out), these rows apply, and the notes say what each will need.

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V6.1.1 | Documentation says how rate limits and anti-automation defend against credential stuffing and brute force, and how they avoid malicious lockout. | Met | SECURITY §2: guessing a password is GitHub's or Google's problem, since NEXUS has none. Supabase Auth limits sign-ins and code checks per IP address, and the two-factor code to 15 tries a minute. Turnstile guards onboarding. Nothing locks an account, so nobody can lock someone else out. | — |
| V6.2.1 | Passwords are at least 8 characters (15 recommended). | Not applicable | No passwords. The local configuration already requires 15 characters (`minimum_password_length`); the hosted project must too. | — |
| V6.2.2 | Users can change their password. | Not applicable | No passwords. Supabase Auth supports it (`updateUser`). | — |
| V6.2.3 | Changing a password needs the current one and the new one. | Not applicable | No passwords. Supabase Auth doesn't ask for the current password, so the change would have to check it first by signing in with it. | — |
| V6.2.4 | New passwords are checked against at least the 3,000 most common. | Not applicable | No passwords. Supabase's leaked-password check is a paid feature, so NEXUS would check a list of its own on the server. | — |
| V6.2.5 | No composition rules. | Not applicable | No passwords. `password_requirements` is empty, so there would be none. | — |
| V6.2.6 | Password fields use `type=password`. | Not applicable | No password fields. | — |
| V6.2.7 | Pasting and password managers are allowed. | Not applicable | No password fields. | — |
| V6.2.8 | The password is checked exactly as typed. | Not applicable | No passwords. Supabase Auth hashes what it is sent, without truncating or changing case. | — |
| V6.3.1 | Brute-force and credential-stuffing controls work as documented. | Provider | GitHub and Google guard their own sign-ins. Supabase Auth's per-IP limits: 30 sign-ins per 5 minutes (configurable), and two-factor challenges and checks 15 a minute (not configurable). The local stack doesn't enforce the second: in Phase 10 it took 60 wrong codes in a row. So Phase 11 checks it on the hosted project. | Phase 11 |
| V6.3.2 | No default accounts (root, admin, sa). | Met | There are no built-in accounts. An administrator is a real user given `app_metadata.role = 'admin'` by the operator with the secret key; a role claimed in `user_metadata` counts for nothing. | `apps/api/test/authorization.test.ts`; `supabase/tests/database/23_admin.test.sql`; `e2e/admin.spec.ts` |
| V6.4.1 | Initial passwords or activation codes are random, follow policy and expire. | Not applicable | NEXUS generates none. The authenticator app's secret is Supabase Auth's, random. | — |
| V6.4.2 | No password hints or secret questions. | Met (review) | There are none. Losing the authenticator app means asking the operator, who removes the factor in the dashboard (SECURITY §2). | — |

## 7. Session Management

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V7.2.1 | Session tokens are verified by a trusted backend. | Met | The Worker verifies every token itself (signature, issuer, audience, expiry, role, a user id), and the database checks on every query that the token's session still exists. | `apps/api/test/auth.test.ts`; `supabase/tests/database/20_session_security.test.sql` |
| V7.2.2 | Sessions use dynamically generated tokens, not static keys. | Met | Supabase Auth issues each session a signed access token for an hour and a refresh token. The publishable key in the browser only names the project and grants nothing on its own. | `auth.test.ts` (the `anon` and `service_role` roles are refused) |
| V7.2.3 | Reference tokens are unique, from a CSPRNG, with at least 128 bits. | Provider | The refresh token is Supabase Auth's opaque token, generated by its server. Not tested by us. | — |
| V7.2.4 | A new session token on each sign-in, including re-authentication; the old one ends. | Met (review) | Each sign-in creates a new Supabase session. Signing in again, which deleting the account can ask for, signs out first, and that ends the old session on the server. Entering the two-factor code issues new tokens for the same session at `aal2`. | `e2e/security.spec.ts` (two-factor sign-in) |
| V7.4.1 | After logout or expiry, the session can't be used. | Met | Signing out ends the session on the server. The database then refuses the session's unexpired access token at once, on every table and the file store. | `e2e/auth.spec.ts` (the old refresh token stops working); `e2e/security.spec.ts` (a signed-out device's token gets nothing); `20_session_security.test.sql` |
| V7.4.2 | Disabling or deleting an account ends all its sessions. | Met | Deleting an account deletes its Auth user and, with it, every session. A banned account is refused at once (fixed in this pass: see above). | `20_session_security.test.sql` (banned, ban expired, soft-deleted); `e2e/security.spec.ts` ("a banned account gets nothing"); `auth.test.ts` (a deleted account's valid token reads as signed out) |

## 8. Authorization

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V8.1.1 | Documentation defines function-level and data-level access rules. | Met | SECURITY §3; DATABASE_DESIGN (each table's policies). | — |
| V8.2.1 | Function-level access needs explicit permission. | Met | Admin routes need the role in the verified token, and the database checks it again. Tools have permission levels, and consequential ones need the person's approval. | `authorization.test.ts`; `23_admin.test.sql`; `e2e/admin.spec.ts`; `apps/api/test/turn-tools.test.ts` |
| V8.2.2 | Data-level access needs explicit permission (no IDOR or BOLA). | Met | The owner always comes from the token. Row Level Security on every table and the file store, with foreign keys that include the owner. Someone else's id answers exactly as an unknown one (404). | `24_isolation_catalogue.test.sql` (every table and function, two users); `e2e/authorization.spec.ts` (a second user tries every id on every route) |
| V8.3.1 | Authorization is enforced at a trusted layer, never in the client. | Met | The API and the database decide everything; the browser only hides what can't be done. | as V8.2.1 and V8.2.2 |

## 9. Self-contained Tokens

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V9.1.1 | Tokens are checked by signature before their contents are trusted. | Met | `jose` verifies every token against the project's key set before any claim is read. | `auth.test.ts` (unsigned, signed by an untrusted key, an unknown key id) |
| V9.1.2 | Only allow-listed algorithms; never `none`. | Met | ES256 only. | `auth.test.ts` (`alg: none` and HS256 refused) |
| V9.1.3 | Keys come from preconfigured sources; `jku`, `x5u` and `jwk` headers aren't trusted. | Met | The key set's address is built from the configured project URL. Key addresses or keys in a token's header are ignored. | `auth.test.ts` (new: `jwk`, `jku` and `x5u`, each refused with nothing fetched) |
| V9.2.1 | Tokens are accepted only within their validity time (`nbf`, `exp`). | Met | `exp` is required and checked; `nbf` is checked when present. | `auth.test.ts` (expired; new: not valid yet) |

## 10. OAuth and OIDC

Supabase Auth is the authorization server, and GitHub and Google are upstream of it. These rows are its, configured by us.

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V10.4.1 | Redirect URIs are matched exactly against a per-client allow list. | Met | Supabase Auth allows only the redirect addresses set for the project. Locally they are patterns (`http://localhost:3100/**`); the hosted project lists exactly one, `https://nexus-ai.nexus-ai-assistant.workers.dev/auth/callback` (read back through the Management API, Phase 11), and GitHub's OAuth app has only Supabase's callback. The app also returns only to paths on its own site after sign-in (open-redirect guard). | `apps/web/test/auth.test.ts` (return path); `e2e/smoke/site.smoke.ts` ("Continue with GitHub" goes to GitHub with Supabase's callback) |
| V10.4.2 | An authorization code works once. | Provider | Supabase Auth's PKCE codes are single-use. The callback page exchanges the code once. | — |
| V10.4.3 | Authorization codes are short-lived (at most 10 minutes). | Provider | Supabase Auth's PKCE codes expire; not measured by us. | — |
| V10.4.4 | Each client may use only the grants it needs; never implicit or password grants. | Provider | The app uses the authorization code flow with PKCE only. The password grant goes when the hosted project's Email provider is off (Phase 11). Supabase can't switch the implicit flow off for a project. Its tokens would reach only an allowed redirect address, and the app's callback reads only a code. | Phase 11 |
| V10.4.5 | Refresh token replay is mitigated (rotation, with the family revoked on reuse). | Provider | Supabase Auth rotates refresh tokens (`enable_refresh_token_rotation`, reuse allowed for 10 seconds) and revokes the session when a used one comes back. Phase 11 checks the hosted project's setting. | `e2e/auth.spec.ts` (a signed-out refresh token is refused) |

## 11. Cryptography

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V11.3.1 | No insecure block modes (ECB) or weak padding (PKCS#1 v1.5). | Not applicable | NEXUS encrypts nothing itself: bringing your own keys was declined (ARCHITECTURE ADR-018). Data at rest is Supabase's (AES-256), and data in transit uses Cloudflare's and Supabase's TLS. The planned backup job (Phase 11) must use an authenticated mode. | — |
| V11.3.2 | Only approved ciphers and modes (such as AES-GCM). | Not applicable | As V11.3.1. | — |
| V11.4.1 | Only approved hash functions; never MD5 for cryptography. | Met (review) | SHA-256 only: a file's fingerprint and the policy's script hashes. Tokens are ES256. Random ids come from `crypto.randomUUID` and `getRandomValues`. No MD5 or SHA-1 in our code (checked in Phase 10). | — |

## 12. Secure Communication

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V12.1.1 | Only TLS 1.2 and 1.3, with the latest preferred. | Met | Cloudflare terminates TLS for the site and the API on workers.dev, which refuses TLS 1.0 and 1.1. A custom domain, if one is added, needs its Minimum TLS Version set to 1.2 (free). Supabase serves TLS 1.2 and later. | `e2e/smoke/site.smoke.ts` (TLS 1.0 and 1.1 refused, 1.2 and 1.3 work, on the live site) |
| V12.2.1 | TLS for every connection to external services, with no fallback to plain HTTP. | Provider | Every address NEXUS calls (Supabase, the model providers, search) is `https`, and HSTS keeps browsers on HTTPS. The web reader may fetch a public `http` page a search found; that is NEXUS reading the web, not a service of ours. | `e2e/headers.spec.ts` (HSTS) |
| V12.2.2 | Publicly trusted certificates. | Provider | Cloudflare's and Supabase's certificates. | — |

## 13. Configuration

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V13.4.1 | No source control metadata (`.git`) is deployed or reachable. | Met | What is deployed is the static export and the Worker's bundle, and neither holds `.git`. | `e2e/headers.spec.ts` (new: no `.git`, `.svn` or `.hg` file in the build; `/.git/HEAD` and `/.git/config` answer 404). Phase 11 repeats it live. |

## 14. Data Protection

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V14.2.1 | Sensitive data goes in the body or headers, never in the URL. | Met | Tokens travel in the `Authorization` header. Three things travel in URLs, each accepted. The chat search's words are in its query string, and they are kept out of logs (the Worker logs the path only, and Cloudflare's invocation logs are off: see above). A one-minute signed Storage link carries a token for one file. The OAuth callback carries a single-use PKCE code, useless without the browser's verifier. | `apps/api/test/hostile-requests.test.ts`; the logging rule in `apps/api/src/middleware/request-context.ts` |
| V14.3.1 | Authenticated data is cleared from the browser when the session ends. | Met | Signing out removes the session, the files kept for each account (documents and pictures) and, since this pass, the project chosen last. React state goes with the session. What stays is the device's own: the theme, and the agreement to run code. NEXUS sets no cookies, so `Clear-Site-Data` adds nothing, and signing out works offline. | `apps/web/test/second-factor.test.tsx` (new: the project choice is forgotten at sign-out, not before); `documents-file-cache.test.ts`, `images-file-cache.test.ts` |

## 15. Secure Coding and Architecture

| ID | Requirement | Status | How NEXUS meets it | Checked by |
| --- | --- | --- | --- | --- |
| V15.1.1 | Documentation sets time frames for fixing vulnerable components and for updating them. | Met | SECURITY §13 (added in this pass). | — |
| V15.2.1 | No component is past those time frames. | Met | `pnpm audit` finds no known vulnerability in any of the 869 packages (2026-12-15), and CI fails on a high or critical one in what ships. | CI (`pnpm audit --prod --audit-level high`) |
| V15.3.1 | Responses carry only the fields they need. | Met (review) | The API names the columns it reads, maps rows to response shapes (published in the OpenAPI document), and returns no rows whole. The data download returns the person's own data by design, without embeddings, search indexes or passage text. | `supabase/tests/database/19_account_data.test.sql` (the download: the person's rows only, without embeddings, indexes or passages' text) |
