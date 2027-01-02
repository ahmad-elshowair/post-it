# post-it Development Guidelines

Auto-generated from all feature plans. Last updated: 2027-01-01

## Active Technologies

- TypeScript 5.x (strict mode), Node.js + Express 4, express-rate-limit, rate-limit-redis, Redis, pg 8 (002-fix-auth-rate-limit)
- Redis (rate limit counters), PostgreSQL (user data) (002-fix-auth-rate-limit)
- TypeScript 5.x (strict mode), Node.js + Express 4, pg (node-postgres), db-migrate, express-rate-limit, rate-limit-redis, express-validator (004-bookmark-posts)
- PostgreSQL 15+ (primary), Redis (rate limiting) (004-bookmark-posts)
- TypeScript 5.x (strict mode), Node.js + Express 4, pg 8 (node-postgres), db-migrate, express-validator, express-rate-limit (006-system-audit-log)
- PostgreSQL 15+ (primary), Redis (RBAC permission cache — reused) (006-system-audit-log)
- PostgreSQL 15+ (reports table), Redis (rate limiting — already in stack) (008-reports-moderation)
- PostgreSQL 15+ (FTS tsvector/tsquery, GIN index, plpgsql trigger), db-migrate, express-validator, express-rate-limit (009-full-text-search)
- TypeScript 5.x (strict mode), Node.js + Express 4, pg 8, db-migrate, express-validator, express-rate-limit, multer 1.4, file-type 22, node-cron 3, Redis (012-direct-messages)
- PostgreSQL 15+ (`link_previews`, `messages`, `conversation_user_state`, `user_blocks`), Redis (rate limiting + idempotency), Local FS via `IMediaStorage` (012-direct-messages)

- TypeScript 5.x (strict mode), Node.js + Express 4, React 18, Zustand 5, Multer 1.4, Helmet 7, pg 8, jsonwebtoken 9, bcryptjs 3 (001-rate-limit-security)

## Project Structure

```text
src/
tests/
```

## Commands

- Lint: `pnpm run lint` (run in both `client/` and `server/`)
- Prettier: `pnpm run prettier:check` (run in both `client/` and `server/`)
- Fix lint: `pnpm run lint:fix`
- Fix prettier: `pnpm run prettier`
- Test: `pnpm test` (run from `server/`; a non-zero exit means a failing, skipped, todo, or focused test, or no tests collected)

## Code Style

- TypeScript 5.x (strict mode)
- Prettier config (both client & server): `{ "semi": true, "singleQuote": true, "tabWidth": 2, "trailingComma": "all", "printWidth": 100 }`
- ESLint: `eslint-config-prettier` is enabled in both client and server
- Always run `pnpm run lint` and `pnpm run prettier:check` before committing
- Commit messages follow the constitution's "Message style" (v1.6.0): a short Conventional Commits subject in the imperative mood, a blank line, then bullets that are concise, direct and short and do not restate the diff

### Error Handling Rules

- **Always preserve caught errors**: When rethrowing after a catch, use `throw new CustomError('message', { cause: error })` to preserve the original stack trace (`preserve-caught-error` rule)
- **No useless try/catch**: Do not wrap code in try/catch if you only rethrow the error without adding context (`no-useless-catch` rule)

### TypeScript Rules

- **Type & interface placement**: Keep single-file types/interfaces local (`type`/`interface` without `export`) in the file that uses them; centralize any type/interface shared across two or more modules in `types/` (`T*`) or `interfaces/` (`I*`) rather than exporting ad-hoc from services, models, or utilities
- **No non-null assertions on optional chains**: Never use `!` after `?.` (e.g., `obj?.prop!`). Handle `undefined` explicitly with checks or defaults (`@typescript-eslint/no-non-null-asserted-optional-chain`)
- **No explicit `any`**: Avoid `any` type. Use proper types, `unknown`, or generics instead (`@typescript-eslint/no-explicit-any`)
- **Unused parameters**: Prefix unused parameters with `_` (e.g., `_next`) (`@typescript-eslint/no-unused-vars` with `argsIgnorePattern: "^_"`)

### JSDoc / Documentation Rules (Server)

- **No redundant function names**: Don't repeat the function name as the first line — start directly with the description. When the name already says everything, the block holds the tags alone
- **No explicit `@description` tag**: The first untagged paragraph is implicitly the description
- **No type annotations in `@param`**: TypeScript already enforces types. Use `@param req - context` not `@param {Request} req`. Only include `@param` when adding context beyond what the type conveys
- **Always include `@route`**: Document the HTTP method and path (e.g., `@route POST /api/auth/login`)
- **Document return values and side effects**: Include `@returns` with status codes and note side effects (cookie setting, token revocation, etc.)
- **Keep descriptions imperative and concise, and write one only where it says what the name and the route do not**: "Set the tokens in HttpOnly cookies" not "This function registers a new user"

**Apply to**: controllers, middleware, models, utilities

**Skip**: types/interfaces, route definitions (thin wrappers), config files, database pool setup

### JSDoc / Documentation Rules (Client)

- **Same base rules as server**: No redundant names, no `@description`, no type annotations in `@param`, keep descriptions imperative
- **No `@route` tag**: Client functions aren't HTTP endpoints
- **No `@returns` with status codes**: That's server-side
- **Document instead**: what triggers the function, what state it touches (stores, localStorage, cookies), and what errors it can throw
- **For hooks**: document only non-obvious behavior (debounce strategy, retry logic, timeout handling); the return type carries the shape
- **For services**: document the flow — especially auth operations that involve token sync, CSRF handling, and error recovery
- **For API layer**: document interceptor behavior and retry strategies

**Apply to**: `api/` (axiosInstance, interceptors, ApiError), `hooks/` (useSecureApi, useDebouncedLike, useAuthVerification), `services/` (authService, auth, storage)

**Skip**: components (props types suffice), pages (composition layer), stores (Zustand interface is the documentation), hooks that are pure store selectors (useAuthState, useAuthActions, usePost), configs, types

### Comment Rules

A comment says what the code cannot. It never repeats what a name, a type or a signature already says (constitution, Quality Standards → Code Comments).

- **Remove**: a comment that only repeats the name of a variable, a constant, a type or one of its fields; a `@param`/`@returns`/`@throws` that repeats the signature; a comment that narrates the next statement
- **Keep**: why the code is written this way; a contract (units, formats, status codes, what is thrown, side effects, what is never printed or stored); the defect a fix guards against; the source of code taken from elsewhere
- **Keep on deliberate choices**: the comment on code that looks wrong, redundant or simplifiable but is correct — it says why the code is correct
- **Fix the code instead**: when a name or a structure needs a comment to be understood, rename or restructure it
- **Doc comment or line comment**: `/** */` is for what other modules call (a function, a method, a middleware); `//` is for what happens inside a function and for what a module keeps to itself
- **No requirement IDs**: a comment states its rule in words and never cites a requirement, a scenario or a spec (`FR-0xx`, `SC-0xx`, `(spec 015)`); the traceability lives in `specs/` and in the commit message
- **Before proposing a commit**: read every new file for comments that break these rules

### General Rules

- Use `const` over `let` when the variable is never reassigned (`prefer-const`)
- Do not use unnecessary escape characters in regex/string literals (`no-useless-escape`)

## Recent Changes

- 012-direct-messages: Planned Direct Messages (`link_previews`, `messages`, `conversation_user_state`, `user_blocks`), SSRF-safe async link unfurling, `IMediaStorage` image attachments, cursor pagination, blocks & message requests
- 008-reports-moderation: Added TypeScript 5.x (strict mode), Node.js + Express 4, pg 8 (node-postgres), db-migrate, express-validator, express-rate-limit
- 006-system-audit-log: Added TypeScript 5.x (strict mode), Node.js + Express 4, pg 8 (node-postgres), db-migrate, express-validator, express-rate-limit
- 004-bookmark-posts: Added TypeScript 5.x (strict mode), Node.js + Express 4, pg (node-postgres), db-migrate, express-rate-limit, rate-limit-redis, express-validator

- 008-reports-moderation: Added TypeScript 5.x (strict mode), Node.js + Express 4, pg 8 (node-postgres), db-migrate, express-validator, express-rate-limit
- 006-system-audit-log: Added TypeScript 5.x (strict mode), Node.js + Express 4, pg 8 (node-postgres), db-migrate, express-validator, express-rate-limit
- 004-bookmark-posts: Added TypeScript 5.x (strict mode), Node.js + Express 4, pg (node-postgres), db-migrate, express-rate-limit, rate-limit-redis, express-validator

<!-- SPECKIT START -->
## Active Feature Plan

- **No plan in progress.** [`specs/015-server-hardening/`](specs/015-server-hardening/spec.md) — Server Hardening & Known Gaps — is complete and merged into `main` (PR #19, `1597356`, 2026-12-29): 37 FRs, 19 SCs, 0 `[NEEDS CLARIFICATION]` markers, 102/102 checklist items verified, 49/49 tasks across Phases A–E, 20/20 `analyze.md` findings resolved; constitution is at v1.7.0. `post_it` and `post_it_test` carry its two migrations.
- **Next**: spec 013 — Notifications, 0/12; Step 0 (Pre-Spec Audit) from `playbook/spec-kit-database-upgrade/spec-013-notifications.md`. No `specs/013-notifications/` folder and no branch exist yet.
<!-- SPECKIT END -->

<!-- MANUAL ADDITIONS START -->
## Hand-off between tools

- Read `memory/where-i-stopped.md` at the start of every session and rewrite it before the session ends: where Ahmad stopped, the next steps, one line of history.
- The Spec Kit prompts, the tracker and the status notes live in `playbook/spec-kit-database-upgrade/`; update `tracker.md` and the spec's own file after each finished step.
- `GLOSSARY.md` at the repository root fixes the words the specs, the tests and the code share: read it before writing a spec or a plan, and add a term there when a spec coins or sharpens one.
- `memory/` and `playbook/` are local and git-ignored.
<!-- MANUAL ADDITIONS END -->
