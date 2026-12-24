# ColorYourKU — Claude Code project rules
This project is the 2027 고려대학교 보건과학대학 새내기새로배움터 website. Read this file before every change. The Korean implementation spec (saeteo-admin-implementation.md) is the functional source of truth; read applicable sections and actual files before coding. Maintain the original Color Your KU event brand and working invitation animation.

## Project structure
- docs/index.html: original participant-facing static website (GitHub Pages source).
- docs/admin.html, related JS/CSS: authenticated event operation UI.
- supabase/migrations/: versioned schema. **Never edit a previously applied migration.**
- supabase/functions/: server-side Edge Functions; no private data access directly from clients.
- supabase/tests/database/: local pgTAP tests. scripts/coloryourku_preflight.py: static verification.
- .github/workflows/: PR CI; no production credentials or production deployment.
- GitHub Pages source main:/docs. Relative paths (e.g. ./admin.html) must work for root AND project-prefix domains. Preserve existing logos/fonts, existing SPA hash routing/back navigation, photo/invitation saving and mobile layout.

## Non-negotiable product behavior
- No attendee-specific lookup code. Name + final 4 digits of phone (string), exact normalized single match only; no names/contact/department/roster returned by this lookup. Only application status, or own division + group name/number + member count. Weak identification is a known residual risk; fail closed when duplicate, disabled, ambiguous, bot or rate-limit checks fail.
- Bulk group assignment only: one complete CSV of every confirmed attendee, preview using stable application_ref, revision check, single transaction, no partial data, full announcement separated from import. Group rosters only via the approved member view (user-approved 2026-12-24): owner toggle ON while groups are announced, Supabase Auth 6-digit email OTP (one-time authentication, not an issued lookup code; DB stores only an HMAC of the email, consenting applicants only), same group's confirmed members only, names only when both viewer and member consented (others shown as private), never contact/phone/department/email/application_ref/student number. Cancelled or pending participants cannot retain a group. Cancel operation updates status AND clears group_id in one mutation.
- Announcements and FAQ/Q&A only after publication. Private Q&A stays private; anonymous question ticket is separate from attendee lookup. Do not automatically publish personal text.
- Administrators use Supabase Auth + verified AAL2, active owner/editor allowlist checked on every request. Reject forged/expired JWT, disabled accounts, missing role. Server derives actor from verified token.
- Public APIs require server-verified CAPTCHA and DB-backed rate limit. Public lookup calls service-only saeteo_lookup_participant after gates. The response must remain minimal. Do not weaken defenses to fix 401 or 429 errors.
- Update administrator-edited records conditionally using id + expected row_version, incremented by database trigger. Zero rows = HTTP 409 conflict; refresh and review changed fields. Do not overwrite changes or silently retry mutations. Avoid changing application_status/application_ref when unchanged; modifying them invalidates group snapshot.
- Preserve data and avoid PII in Git, chat, tools, screenshots, logs, analytics. Actual roster/CSV, secrets, DB dumps, production data never belong in source repo. Only publishable key and URL may be in client config. Keep secrets in server environment; do not retrieve/print them.

## Working with GitHub
1. Check pwd, git status --short, git branch --show-current, git remote -v (never print an embedded credential).
2. If there are uncommitted changes or the remote differs from user-approved repository, stop and report. Don't overwrite, stash, or discard others' work. Use latest approved main with git pull --ff-only only if clean and user authorizes fetching, then create a descriptive feature/... or fix/... branch.
3. Propose scope and test plan. Work on feature branch, make minimal changes, review diff. No destructive shell commands, force pushes or direct main commits.
4. Execute:
   - python3 scripts/coloryourku_preflight.py --root . (use --bootstrap only before admin.html exists).
   - Local Supabase only: supabase start → confirm actual local target → supabase db reset only on disposable local DB with user approval for the reset → supabase test db. Never use remote/linked/db-url reset or test flags.
   - Browser regression, API negative-path test, mobile (320/390/768/1140 px). Ensure a screenshot or browser check is real, not claimed if environment unavailable.
5. Report exact changed files, passing tests, failures, and unverified items. User reviews. Commit only intended files and push feature branch/create PR when authorized. Do not merge, deploy, alter DNS or production Supabase without explicit user approval.
6. Main is production; user reviews PR and CI checks, then merges. Pages auto-publishes main. For backend/schema work, verify backward-compatible staging and apply approved additive migration/API deploy ahead of frontend merge. Never reset or overwrite the hosted DB. Changes to existing Supabase tables require a new dated migration and compatible forward-fix plan.

## Secrets & CI gate
- Do not put service_role, secret keys, JWT, real CSV/xlsx, DB connection strings, backups, actual inquiries/participant data or local .env into public repository.
- .gitignore must exclude .env, .env.* except .env.example, *.csv except approved header-only templates, *.xlsx, *.xls, *.ods, *.dump, *.backup, *.sqlite, *.db, *.pem, *.key, supabase/.temp/, supabase/.branches/, .claude/settings.local.json, .DS_Store, node_modules/. Verify git tracked files and history; .gitignore does not remove committed files. Header-only template exception requires human review.
- Do not bypass secret scanning or CI to deploy. CI uses pull_request (not pull_request_target with untrusted code), minimal permissions, synthetic local DB, no prod secrets. Pin and record dependency/action/CLI versions; set protected main/required checks after initial workflows run.
- A failed static test, missing API test, 401, CORS failure, migration drift, bad CSV or auth failure is a blocker; correct root cause, not by disabling RLS/MFA, removing checks, force-pushing, changing DNS arbitrarily or swallowing errors.
- Git revert repairs source code only; it DOES NOT revert data changes. Use forward-compatible DB fixes or separately planned/approved restore with backup and impact review. If incident, close affected lookups/Q&A, revoke exposed credentials and investigate. Do not mass-delete data.

## Completion
For each task deliver summary, diff, tests and statuses, known limitations, deployment/rollback instructions. Never assert an unexecuted DB/browser/CI test passed. Initial build remains unconnected until real GitHub account, approved Supabase project, CAPTCHA and admin setup and staging tests are configured.
