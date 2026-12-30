# Architecture and data structures

The detailed design reference: sheet schemas, data shapes, API surface and the
rationale behind the mechanisms.

> **Start with [APP_BRIEF.md](APP_BRIEF.md)** — it is the orientation document
> and states the business rules this page implements. Read this file when you
> need the exact shape of a row, a config value or an API action.
>
> Deployment identity, hosting and the live deployment id are in
> [DEPLOYMENT.md](DEPLOYMENT.md). The task module has its own reference,
> [TASKS.md](TASKS.md).

The V2 append-only ledger is **live**: `Omad_Transactions_V2` is the active
sheet and the legacy `Omad_Transactions` is kept intact for rollback.

## Components

| File | Role |
|---|---|
| `login.html` | Username and password only. Posts `login`, and stores the signed session it gets back as `omad_session` / `omad_role` / `omad_user` / `omad_session_expires` |
| `assets/session.js` | Loaded first by every web page: the session, the transport, the four kinds of request failure, and the per-screen snapshot |
| `assets/css/app.css` | The committed Tailwind build (`npm run build:css`) of `assets/css/tailwind.src.css`, which holds the design system's `.ui-*` components |
| `assets/icons/lucide.svg` | The committed Lucide icon sprite (`npm run build:icons`) — only the icons the pages name |
| `assets/ui.js` | `uiIcon(name)`: the markup for one sprite icon, for scripts that build HTML |
| `omad_admin.html` | Omad-D rent admin markup: dashboard, entry, history, settings |
| `assets/omad/*.js` | The Omad admin application, split by responsibility |
| `cafe_admin.html` | Café inventory, recipes, categories, settings |
| `cafe_pos.html` | Café point of sale, close-day |
| `mini.html` + `assets/mini/*.js` | The Telegram Mini App, served at `/mini`. `03a-outbox.js` sends an income / expense in the background after the form has closed (App Brief §12) |
| `apps-script/*.gs` | Apps Script backend **source of truth** — what CI uploads to the live project |
| `script.gs` | **Generated** single-file bundle of `apps-script/*.gs`; a review aid and manual-deployment fallback, no longer the production path |

The frontend is static HTML served from Cloudflare Pages; it talks to a single
Apps Script `/exec` web app over `fetch`.

### Backend modules

Apps Script files share one global scope, so the modules are concatenated in
filename order. `npm run build` regenerates `script.gs`; `npm run build:check`
(run in CI) fails if the bundle is stale.

The modules are also what gets **deployed**: on a green merge to `main`, CI
uploads `apps-script/*.gs` into the live project with clasp and moves the
existing deployment on to a new version, so the editor mirrors this directory
file for file. See [DEPLOYMENT.md](DEPLOYMENT.md).

| Module | Contents |
|---|---|
| `01_shared_utils.gs` | JSON/HTML/date helpers, `getConfig`/`setConfig`, per-request config memo |
| `01a_periods.gs` | Canonical `YYYY-MM` periods, Uzbek labels, legacy period resolution |
| `01c_cache.gs` | Revision counters and read-only summary cache |
| `01d_read_model.gs` | Materialised Omad summary: build, verify, rebuild |
| `02_validation.gs` | Rate limiting, length limits, input validators |
| `02a_auth.gs` | Users, password hashes, signed sessions, roles, login throttling |
| `03_settings.gs` | Script Properties, secrets, `checkAdminKey_`, Telegram settings actions |
| `04_audit_history.gs` | Backups, transaction archive, audit and debug logs |
| `05_exchange_rates.gs` | Rate normalisation, `toUZS_`, balances |
| `05a_calculations.gs` | Every monetary rule, mirrored by `assets/omad/02b-calc.js` |
| `06_tenants.gs` | Tenants and effective-dated rent |
| `07_planned_expenses.gs` | Planned expenses and recurrence |
| `08_omad_transactions.gs` | Legacy sheet read/normalise/append/rewrite; shared Omad read compatibility |
| `08a_tenant_paid.gs` | Tenant-paid-on-our-behalf pair: create, replace, report |
| `09_telegram_service.gs` | Telegram API calls and the `/yangi` conversation |
| `10_retry_queue.gs` | `Omad_Job_Queue` worker |
| `11_report_jobs.gs` | Server-composed business reports |
| `12_cafe.gs` | Café catalogue, pricing, sales, voids, close-day |
| `12a_cafe_catalogue.gs` | Recipe costing, catalogue revision, health warnings, stock movements |
| `12b_cafe_write_performance.gs` | Narrow café sale / stock-movement retry lookup and movements tail read; stock/idempotency rules stay in `12_cafe.gs` / `12a_cafe_catalogue.gs` |
| `13_migration.gs` | Legacy→V2 migration: preview, apply, verify, cutover, rollback |
| `14_ledger.gs` | Append-only ledger: create / correct / cancel / read / audit |
| `14a_ledger_write_performance.gs` | Narrow ledger request / transaction-id lookup, ID allocation and atomic multi-line entry creation |
| `14b_ledger_bulk.gs` | Bulk entry: many independent business actions in one submission |
| `15_system_status.gs` | Safe diagnostics for Sozlamalar → Tizim |
| `15a_maintenance.gs` | Operator repairs: dates, debug-log secrets, webhook rotation |
| `16_tasks_recurrence.gs` | Task module: pure Asia/Tashkent time + recurrence engine |
| `17_tasks_store.gs` | Task module: `Tasks` / `Task_Occurrences`, occurrences, views |
| `18_tasks_service.gs` | Task module: Telegram namespace (`t_done:`, photo proof, cards) |
| `19_tasks_scheduler.gs` | Task module: scheduler, queue jobs, edit reconciliation, web API |
| `19a_tasks_wizard.gs` | Task module: `📋 Vazifa` branch of `/yangi` |
| `19b_tasks_write_performance.gs` | Task module: exact-id row lookup, and `settleTaskSchedules_` behind `settle_tasks` / `mini_settle_tasks` |
| `20_api.gs` | `doPost` / `doGet` routing and server-side auth gates |
| `20a_write_performance_api.gs` | Batch-ledger API extension and one-report-per-group integration |
| `21_miniapp_auth.gs` | Telegram Mini App `initData` verification and authorization |
| `22_miniapp_api.gs` | Mini App summaries and write actions |
| `23_health.gs` | Mini App Bot API configuration and system health check |
| `24_supabase_store.gs` | `appDoc_()` and the `OMAD_STORAGE` switch; the Supabase stand-in for the spreadsheet |
| `25_supabase_import.gs` | The move from Sheets to Supabase: preview, copy + verify + switch, verify, rollback |
| `26_property_store.gs` | Moves the shared settings between Script Properties and the `app_properties` table (both directions, verified; the Edge function's ready marker is written last and deleted first; its `EDGE_*` rows never move); `edgeServesGroup_` |
| `27_database_backup.gs` | The nightly copy of the business tables into Google spreadsheets in Drive, in the original sheet layout; rotation and health check |
| `28_voice_entry.gs` | Voice entry: speech-to-text (Gemini), transcript-to-entries (Claude API), the checked draft, the web actions, the Telegram confirmation card and its callbacks, and the two API keys as settings. See [Voice entry](#voice-entry) |

The task-management feature (`/tasks`) is documented separately in
**[TASKS.md](TASKS.md)**. It is an isolated module: dedicated `Tasks` and
`Task_Occurrences` sheets, its own `t_done:` Telegram namespace claimed before
the `/yangi` handler, and its own frontend. It reuses the Telegram bot, the
`Omad_Job_Queue` and the Telegram settings.

An occurrence row has two writers, and the difference matters:

| | When |
|---|---|
| `writeOccurrenceRow_` | the caller has just decided the whole state of the occurrence and holds a current copy of it |
| `updateOccurrenceFields_` | the caller has been away — it takes the script lock, re-reads the row, applies only `fields` / `ifEmpty` / `meta`, and writes |

A queued Telegram send is the away case: it reads the occurrence, spends a
network round trip, and comes back owning exactly one fact (the message id, or
the prompt's). Writing its pre-send snapshot back is how a completion,
cancellation, skip or edit landing in that window used to be erased — the
attribution, the proof file and the reminder markers with it. `ifEmpty` exists
because a reminder becomes the occurrence's card only if it has none.

Delivery itself is recorded on the *job's* row (`markJobDelivered_`, one cell of
`Payload_JSON`) before the occurrence write is attempted, so a retry after a
failed write finishes the bookkeeping instead of re-sending the message.

The isolation is **one-way**:

> Tasks never touch financial data. The private `/yangi` conversation may
> **create** tasks, through the same four authorization gates that protect the
> accounting flow, and reading only the `Tasks` sheet.

Nothing in the task module reads or writes an Omad transaction, tenant, rate or
backup. The `📋 Vazifa` branch of `/yangi` (`19a_tasks_wizard.gs`) goes the
other way — it files a task from the private bot. Its callbacks use the
`bot_vz` prefix so they stay behind the private-chat check and the
authorization gate, and the module is never handed `configSheet`, so accounting
config is structurally out of reach.

### Frontend modules

`omad_admin.html` is markup only. The application loads as ordinary classic
scripts, in order, sharing one global scope:

`00-config.js` (URL + access guard) → `01-state.js` → `01b-periods.js` → `02-format.js` → `02b-calc.js` → `02c-money-input.js` →
`03-exchange-rates.js` → `04-tenants.js` → `05-planned-expenses.js` →
`06-api.js` → `07-dashboard.js` → `08-entry.js` → `09-history.js` →
`10-settings.js` → `10b-system.js` → `11-telegram-settings.js` → `12-app.js` →
`13-bulk.js` → `14-voice.js`.

`14-voice.js` (the "Ovoz bilan" dialog and its settings card) comes after
`13-bulk.js` because "Tahrirlash" hands a draft to the bulk grid, and it wraps
`switchTab` once more.

`13-bulk.js` comes after `12-app.js` on purpose: it wraps `switchTab` and
`callBackend`, both of which `12-app.js` defines or replaces, so loading it
earlier would wrap a function that is about to be thrown away. `14-voice.js`
loads after both.

`tests/static-analysis.test.js` parses every linked script and fails if any
page defines the same function twice, so a shadowed definition cannot come
back.

## Google Sheets storage

### `System_Config` — key/value sheet

Column A = key, column B = a JSON string.

| Key | Shape |
|---|---|
| `Omad_Tenants` | `[{ name, defaultRent, rent, currency, active, startPeriod, endPeriod, rentChanges: [{fromPeriod, amount}], exceptions: [{period, amount}], noRentPeriods: string[], disabledMonths: string[] }]` |
| `Omad_Rates` | `{ "<YYYY-MM>": { buy: number, sell: number } }` — legacy `"<MonthName>"` keys still read |
| `Omad_Rates_V1_Backup` | the pre-migration rate map, restored by rollback |
| `Omad_Migration_Fallback_Year` | the year applied to rows whose year cannot be derived |
| `Omad_Active_Transactions_Sheet` | which sheet reads and writes go to — the cutover switch |
| `Omad_Migration_Status` | `{ state, appliedAt, cutoverAt, rolledBackAt, fallbackYear, ... }` |
| `Omad_Template_Expenses` | `[{ id, name, amount, currency, startPeriod, month, frequency, intervalMonths, selectedMonths, ending: {type, untilPeriod, occurrences}, active, description }]` |
| `Omad_Read_Model` | derived, revision-keyed dashboard summary; safe to rebuild from the live ledger |
| `Cafe_Inventory` | café inventory array |
| `Cafe_Inventory_Rev` | optimistic-concurrency revision for inventory/admin saves |
| `Cafe_Recipes` | café recipe array |
| `Cafe_Categories` | `string[]` |
| `Cafe_Catalogue_Rev` | catalogue revision, independent from inventory sales |
| `Cafe_Settings` | `{ dailyTarget: number }` |

### `Omad_Transactions` — row-per-transaction

| Col | Header | Notes |
|---|---|---|
| 1 | `ID` | `"<epochMillis>_<cartIndex>"` |
| 2 | `Tenant` | tenant name, or `"Umumiy Naqd Puldan"` / `"Umumiy Bankdan"` for expenses |
| 3 | `Month` | canonical period `"2026-02"` after migration; a legacy month name (`"Fevral"`) before it |
| 4 | `Type` | `Income` \| `Expense` |
| 5 | `Amount` | original amount |
| 6 | `Currency` | `UZS` \| `USD` |
| 7 | `Method` | `Naqd` \| `Bank` |
| 8 | `Date` | `dd/MM/yyyy` display string |
| 9 | `Comment` | free text |
| 10 | `Telegram_Msg_ID` | group message id, for later edit/delete |
| 11 | `Request_ID` | idempotency key; empty on legacy rows |
| 12 | `Entry_Group_ID` | the business action this row belongs to (see below) |
| 13 | `Entry_Kind` | `""` or `tenant_paid_expense` (see below) |

### Entry groups

One business action can be several accounting rows: two currencies on one
payment, or the income/expense pair of a tenant-paid expense. Every row keeps
its own transaction id; the rows that belong together share one immutable
**`Entry_Group_ID`**.

The group id is **stored, never inferred**. Timestamps collide, and the
`<epochMillis>_<n>` id prefix cannot express a group whose rows were written
under different id bases — which is exactly what a two-sided entry needs. The
client generates the id once per business action and keeps it in
`sessionStorage`, so a retry lands in the same group instead of opening a
second one; an edit reuses the group it is editing.

| Where | Value |
|---|---|
| Web entry | `grp_web_<millis>_<random>`, generated once per submission |
| Telegram `/yangi` | `grp_<uuid>`, one per conversation |
| Ledger `create_transaction` | the supplied `groupId`, or a fresh `grp_<uuid>` |
| Rows written before the column | `grp_legacy_<idBase>` |

The last row is the only inference, and it exists solely so rows that predate
the column have a stable identity. It is deterministic, so reads resolve it in
memory and `backfill_entry_group_ids` writes exactly the same value into the
sheet — running it twice changes nothing. A row that already carries a group id
is never re-grouped.

Reporting, editing, cancellation and history all resolve rows through the group
id. Queued report jobs carry both `groupId` and the old `baseId`, so a job
sitting on `Omad_Job_Queue` across a deploy still finds its rows.

### Entry kinds

`Entry_Kind` (legacy column 13, ledger column 24) says *what* a group is:

| Value | Meaning |
|---|---|
| `""` | an ordinary entry — one or more lines of a single income or expense |
| `tenant_paid_expense` | the linked income/expense pair described below |

It is stored rather than deduced, because reporting and history both have to
know without reconstructing the intent from the rows. A correction inherits it,
so an entry cannot change kind by being edited.

## Tenant-paid-on-our-behalf expenses

A tenant sometimes settles one of our bills directly — the electrician — and
the amount comes off what they owe us. That is two accounting facts and always
was: the tenant paid us, and the bill was paid. Entering them as two separate
transactions worked, but nothing recorded that they were the same event, so
either half could be edited or deleted alone, the group received two unrelated
reports, and history showed two rows the reader had to pair up mentally.

`tenant_paid_expense` is one operation:

| | Row |
|---|---|
| income | `Tenant` = the tenant, `Type` = `Income` |
| expense | `Tenant` = `Umumiy Naqd Puldan` / `Umumiy Bankdan` (matching the method), `Type` = `Expense` |

Both carry the same amount, currency, method, period, `Entry_Group_ID` and
`Entry_Kind`, and are written in **one** `setValues` call — one spreadsheet
operation, so either both rows exist or neither does. Partial creation is not
a state the code can reach.

The expense is booked against the same method the credit was recorded under, so
**cash and bank do not move**: the tenant's balance changes, ours does not.
Income and expense are each still reported in the period totals rather than
netted away, because both facts are true.

| Property | How |
|---|---|
| one operation | one action, one request |
| idempotent | the client mints the group id once and keeps it in `sessionStorage`; a repeat resolves to the pair the first call created |
| one report | `isTenantPaidGroup_` selects `buildTenantPaidReportMessage_`, which states the zero cash impact explicitly — it looks like an error otherwise |
| one history card | rows are grouped by `Entry_Group_ID`, and a group whose rows are all `tenant_paid_expense` renders once |
| edited as a pair | `replaceGroupId` replaces the whole group under the same id, keeping the group's Telegram message so the report is edited rather than duplicated |
| cancelled as a pair | cancellation already resolves by group; the confirmation names both halves |

On the ledger the same operation cancels the old rows and appends replacements
rather than rewriting, and both halves freeze the same converted value, so the
pair nets to exactly zero however the rate moves afterwards.

The tenant must be a real tenant: an expense bucket has no balance to credit,
and choosing one would silently produce an entry that cancels itself out and
means nothing. The purpose is required, because it is what makes the expense
half readable a year later.

### Other sheets

| Sheet | Purpose |
|---|---|
| `Omad_Backups` | `[Timestamp, Reason, Snapshot_JSON]` — full snapshot before each Omad write |
| `Omad_Transaction_Archive` | `[Timestamp, Reason, Transaction_ID, Transaction_JSON]` |
| `Omad_Audit_Log` | `[Timestamp, Event, Details]` — append-only audit trail |
| `Telegram_Debug_Log` | `[Timestamp, Event, Details]` — secrets redacted on write |
| `Cafe_Sales` | `[Sana, Sotuvchi, Jami_Tushum, Sof_Foyda, Chek_Tafsilotlari, ID]`; new receipt JSON freezes the exact per-inventory quantity/cost consumed so a later recipe edit cannot change what a void restores. Legacy receipts without that snapshot retain the compatibility fallback. |
| `Cafe_Kun_Yakuni` | `[Sana, Sotuvchi, Jami_Tushum, Sof_Foyda, Tafsilotlar_JSON]` |
| `Cafe_Stock_Movements` | `[Sana, Yo'nalish, Sabab, Mahsulot_ID, Nomi, Miqdor, Birlik, Tannarx, Qoldiq, Izoh, Kim, Request_ID]` — every stock change that is not a sale |
| `Omad_Transactions_V2` | **append-only ledger** (schema V2) — written by the migration, read after cutover |
| `Omad_Job_Queue` | retry queue — `[Job_ID, Related_ID, Type, Payload_JSON, Status, Attempts, Next_Attempt_At, Last_Error, Created_At, Completed_At]` |

## Apps Script Script Properties

Secrets and configuration that must never reach the browser.

| Property | Secret | Purpose |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | **yes** | BotFather token |
| `OMAD_ADMIN_KEY` | **yes** | Internal break-glass credential: accepted as `omad_admin` on any web action, and the bootstrap password until the owner's account exists. No normal user needs it |
| `OMAD_USERS` | **yes** | `{ username: { role, salt, hash, pwv, updatedAt } }`. Passwords are 200 chained HMAC-SHA256 rounds over a per-user salt |
| `OMAD_SESSION_SECRET` | **yes** | HMAC key the session tokens are signed with. Generated on first use; never entered by hand |
| `OMAD_REV_OMAD` / `OMAD_REV_CAFE` / `OMAD_REV_TASKS` | no | Cache revision counters. Bumped by every write; part of every summary cache key |
| `TELEGRAM_AUTHORIZED_USER_ID` | no | The only user allowed to run `/yangi` |
| `TELEGRAM_GROUP_CHAT_ID` | no | Reporting group |
| `TELEGRAM_TASKS_GROUP_CHAT_ID` | no | Task cards, reminders and proof prompts group |
| `TELEGRAM_WEBHOOK_URL` | no | Last configured webhook URL (without the secret) |
| `TELEGRAM_WEBHOOK_SECRET` | **yes** | Random value embedded in the webhook URL; every inbound update must present it |
| `TELEGRAM_WEBHOOK_SECRET_PREVIOUS` | **yes, transient** | Accepted only during a webhook-secret rotation, then cleared |
| `TELEGRAM_WEBHOOK_ROTATED_AT` | no | Timestamp of the last successfully verified webhook-secret rotation |
| `TELEGRAM_WEBHOOK_STATUS` | no | JSON status snapshot |
| `TELEGRAM_LAST_SUCCESS` | no | `{ action, at }` |
| `TELEGRAM_LAST_ERROR` | no | `{ action, message, at }` — redacted |
| `ANTHROPIC_API_KEY` | **yes** | Voice entry: the Claude API key (`sk-ant-…`). Sent only as the `x-api-key` header |
| `VOICE_STT_API_KEY` | **yes** | Voice entry: the Google Gemini API key. Sent only as the `x-goog-api-key` header |
| `VOICE_PARSE_MODEL` / `VOICE_STT_MODEL` | no | Optional model names; absent means `claude-sonnet-5-5` / `gemini-3.8-flash`. A named Gemini model goes in front of `VOICE_STT_MODELS`; which one a recording goes to first is `Voice_Stt_Health` in System_Config, set by the last recording that was heard and by the check three times a day. Saving a key or model clears it |

## API actions (`doPost`)

Routing order in `20_api.gs` is load-bearing, because a name matched earlier is
gated differently: `mini_*` first, then tasks, then reads, then the rest; a café
action is matched last. Check it before adding an action name.

**Normal web calls use signed role-bearing sessions.** The middle column below only
records whether the internal `OMAD_ADMIN_KEY` break-glass credential can stand in
for an `omad_admin` session; it does not mean the browser normally sends that key.
Café actions additionally accept the café roles described in the permissions section.

| Action | Break-glass admin key accepted? | Notes |
|---|---|---|
| `login` | no | The only unauthenticated web action; validates username/password and returns a signed session |
| `verify_access` / `change_password` | **yes** | Validate the current signed web identity; password changes revoke older tokens through `pwv` |
| `list_users` / `set_user_password` | **yes** | `omad_admin` account management |
| `save_omad` / `migrate_omad` | **yes** | Whole-list save. Its **transaction half is refused while V2 is live** (`saveOmadSettingsOnly_` runs instead); tenants, rates and planned expenses still save through it. Optional `telegramReport: {operation, groupId, baseId, messageId}` queues a server-composed report |
| `tenant_paid_expense` | **yes** | One tenant-paid expense: two linked rows, one group, one report. `replaceGroupId` edits an existing pair |
| `get_telegram_settings` | **yes** | Never includes the token, but does carry the authorized user id and both chat ids |
| `save_telegram_settings` | **yes** | Validates before accepting |
| `test_telegram_connection` | **yes** | `getMe` |
| `send_telegram_test_message` | **yes** | Posts to the reporting group |
| `configure_telegram_webhook` | **yes** | `setWebhook` + `getWebhookInfo` |
| `get_job_queue_status` | **yes** | Pending/processing/completed/failed counts only |
| `process_jobs` | **yes** | Manually drains the retry queue |
| `get_system_status` | **yes** | Counts, timestamps and event names only — never secrets, amounts or message contents |
| `create_backup` | **yes** | Writes an `Omad_Backups` snapshot on demand |
| `retry_failed_jobs` | **yes** | Puts failed jobs back in the queue |
| `save_inventory`, `save_recipe`, `save_categories`, `save_cafe_settings` | **yes** | Café admin. The last three quote `expectedCatalogueRev`; `save_recipe` recomputes every cost from the inventory and answers with the catalogue as it stored it |
| `adjust_cafe_stock` | **yes** | One stock movement outside a sale — `{inventoryId, direction, reason, qty, note, cost?, requestId}` — applied under the script lock and written to `Cafe_Stock_Movements` |
| `save_sale`, `void_sale`, `close_day` | **yes** | Café POS |
| `get_omad_data` / `get_cafe_data` | **yes** | The authenticated replacements for the `doGet` reads. `get_omad_data` takes `scope: "dashboard"`, which answers with the read model's figures and a short recent list instead of the ledger (and with the whole list before cutover, because the legacy save submits it back) |
| `get_omad_history` | **yes** | One page of history as whole business actions — `{period?, offset, limit}` — newest first, every row of each group on the page |
| `verify_omad_read_model` / `rebuild_omad_read_model` | **yes** | Compare the stored summary against a fresh full-ledger build, and store a fresh one |
| `get_health` | **yes** | The seventeen-check system health report |
| `configure_mini_app` | **yes** | Installs and verifies the bot's Mini App menu button |
| `get_migration_status` | **yes** | Which sheet is live; the frontend picks its entry path from this |
| `preview_` / `apply_` / `verify_` / `cutover_` / `rollback_omad_migration` | **yes** | The migration sequence, above |
| `create_transaction_batch` / `create_transaction` / `correct_transaction` / `cancel_transaction` / `list_transactions` / `get_transaction` / `get_transaction_history` | **yes** | Append-only V2 ledger actions. New multi-line web entries use the batch action; edits deliberately keep the single-row correction/cancel path |
| `create_transaction_bulk` | **yes** | Many business actions in one submission. Routed through `isLedgerAction_` like the batch action, so it inherits the same role list |
| `voice_parse_entry` | **yes** | `{ text }` or `{ audio: { mime, data } }` (base64) → `{ transcript, entries, note, canConfirm }`; an entry may carry `debt` / `debtText` and `lookalike` / `lookalikeText` (what the ledger already says; `voiceWebDraft_` leaves out what the bot's drafts are rebuilt from). **Writes nothing**; the page saves a confirmed draft with `create_transaction_bulk`. Rate limited (`voice`, 20/min) |
| `get_voice_settings` / `save_voice_settings` / `test_voice_settings` | **yes** | The two API keys and model names. A key is never returned (only "stored" and its last four characters); a blank field keeps the stored one. The Claude key must look like `sk-ant-…`; the Gemini key only has to be 8–512 visible ASCII characters (what a header can carry) — Google issues several shapes, and "Tekshirish" is the judge. The test reads Claude's model description, which costs nothing, and asks every Gemini model for one word (a fraction of a cent), which also shows a model too busy to answer; the first that answers becomes the one a recording goes to first |
| `check_voice_save` | **yes** | `{ requestId: "wv_…" }` → `{ saved }`: whether the ledger holds rows of that web submission, read under the script lock. `saved: false` is final: the id is voided in the same step (`voidBulkRequest_`, a record in System_Config that both runtimes read), so the lost request is refused if it arrives later. Asked by the dialog after a save whose answer was lost. Not rate limited (it spends nothing outside) |
| `get_tasks` (**POST only**) / `save_task` / `cancel_task` / `pause_routine` / `resume_routine` / `skip_occurrence` / `complete_occurrence` / `reopen_occurrence` | **yes** | The task board — reads included; see [TASKS.md](TASKS.md) |
| `mini_home` / `mini_omad` / `mini_cafe` / `mini_tasks` | initData | Mini App reads — server-computed summaries |
| `mini_save_transaction` / `mini_tenant_paid` / `mini_bulk_entry` / `mini_task_action` | initData | Mini App writes, through the shared implementations. Attribution fields come from the verified identity, never from the request |
| `mini_flush_reports` | initData | Drains queued jobs so the group card arrives without waiting for the trigger |
| `audit_transaction_dates` | **yes** | Classifies every Date cell against the date its id proves. Writes nothing |
| `fix_transaction_dates` | **yes** | Corrects only provably transposed dates. `dryRun` reports without writing |
| `backfill_entry_group_ids` | **yes** | Writes the deterministic group id onto rows that predate the column |
| `purge_telegram_debug_secrets` | **yes** | Copies `Telegram_Debug_Log`, then re-redacts every row in place |
| `audit_telegram_secret_exposure` | **yes** | Reports whether anything credential-shaped remains in the debug log. Writes nothing |
| `rotate_telegram_webhook_secret` | **yes** | New verification secret, `setWebhook`, verify, or roll back |
| `get_storage_status` | **yes** | Which store is live and whether Supabase answers; never the key. With `benchmark: true` it also times one setting read and one whole-ledger read on each store, from Google's servers (read-only) |
| `preview_supabase_import` | **yes** | Converts every sheet row in memory, counts, checks the database is empty. Writes nothing |
| `apply_supabase_import` | **yes** | Copy + verify + switch, under the script lock; switches only if verification passes |
| `verify_supabase_import` | **yes** | Compares the two stores again. Writes nothing |
| `rollback_supabase_storage` | **yes** | Back to the spreadsheet. Routed before the store is opened, so before the settings move it works when Supabase cannot be reached; after it, it must delete `__PROPERTIES_READY` first and changes nothing while the database is down |

**Any action name starting with `mini_` is Mini-App-gated** — never name a new
admin action `mini_…`.

`doGet` is **inert**: it reads nothing and answers every request, whatever
action it names, with the same sentence. The anonymous `get_omad` / `get_cafe`
GET routes were removed — see below.

## Who may call what

The `/exec` URL is hardcoded in **five** places served from a public site
(`assets/omad/00-config.js`, `assets/mini/00-config.js`, `login.html`,
`cafe_admin.html`, `cafe_pos.html`), so everyone who has seen the frontend
knows it. Before the access key existed, that was enough to read the whole
financial ledger, the tenant list, every café sale and its margin — and to
write all of it. All five must always carry the same value.

There are exactly **three** ways to be authorized, and every action belongs to
one of them:

| Gate | Proves | Used by |
|---|---|---|
| **Session token** | you signed in as this person, in this role | the three web apps and the task board |
| **Telegram `initData`** | Telegram signed this, and you are the authorized user | the Mini App |
| **Webhook secret** + authorized user id | Telegram delivered this update | the bot |

### Sessions and roles

`login` takes a username and a password, checks them against the salted hashes
in `OMAD_USERS`, and returns

```
v1.<username>.<role>.<expirySeconds>.<passwordVersion>.<nonce>.<hmacSha256Hex>
```

signed with `OMAD_SESSION_SECRET`. The browser stores it and `callApi` attaches
it to every request. Verifying one is a hash, not a sheet read, so nothing about
the session depends on the cache or on the project staying warm.

The claims are readable by whoever holds the token — they describe that person —
and the signature is what makes them true. Editing the role and re-sending it
fails the signature check. The stored record is consulted too, so a changed
password (`pwv`), a changed role or a deleted account takes effect on the next
request rather than in thirty days.

Every gated action names the roles that may perform it, from the `AUTH_ROLES_*`
lists in `20_api.gs`:

| Role | May do |
|---|---|
| `omad_admin` | everything |
| `cafe_admin` | read the café; save inventory, recipes, categories, café settings; move stock (`adjust_cafe_stock`) |
| `cafe_seller` | read the café; `save_sale`, `void_sale`, `close_day` |

`OMAD_ADMIN_KEY` is still accepted, as `omad_admin`, so maintenance and
migration work against a project with no user store. It is compared **after**
its own strict rate limit, so the endpoint cannot be used to guess it.

Reads go over an **authenticated POST** (`get_omad_data`, `get_cafe_data`)
rather than a GET, because a GET puts its parameters in the URL — which is
where a credential must never be.

`get_cafe_data` takes a `scope`:

| `scope` | Answers |
|---|---|
| `"pos"` | catalogue + today's receipts for the named cashier |
| `"admin"` | catalogue + per-period totals + recent close-day records |
| absent | a manager gets the full historical payload (an older client); a seller gets the `pos` payload |

### Refusals

A refusal is a shape, not a sentence, because the client has to act on it:

| Field | Meaning | Client does |
|---|---|---|
| `authExpired: true` | the session is over or forged | clear it and return to login |
| `code: "forbidden"` | wrong role | show the message; the session is fine |
| `code: "throttled"` | rate limited | keep the screen, show Retry |
| anything else | an ordinary refusal | show the message |

`code: "stale_client"` is the one refusal the *browser* produces without asking:
a write attempted while the screen is showing a snapshot the server has not
confirmed this session. See [APP_BRIEF.md §11](APP_BRIEF.md#11-decisions-that-must-be-preserved).

**Only `authExpired` signs anybody out.** Treating a throttle as an expiry is
what emptied the café till mid-shift.

The GET surface is **inert**. `doGet` reads nothing and answers every request,
whatever action it names, with the same sentence. `get_omad` / `get_cafe` used
to answer there anonymously — that was the exposure, since the /exec URL is
hardcoded in pages served from a public site — and they are gone.

### The removed bypass must not come back

`LEGACY_CLIENT_GRACE` was a temporary rollout flag that let the actions the
pre-key frontend called accept a request carrying no key at all. It is gone,
along with the second access check (`checkAccessKeyDuringRollout_`) and the
anonymous GET routes. **Do not reintroduce any of them**, and do not add a new
flag that makes a business action optional-key: `tests/api-security.test.js`
asserts that neither the flag nor the bypass function exists.

If the key ever has to be rolled out again, the order matters and is the
opposite of the obvious one: get the frontend live and proven first — signed
in, reading, writing and reversing — and only then close the hole. Closing it
first takes the whole application down, because the frontend and the backend
deploy on different pipelines and do not land together.

`tests/anonymous-access.test.js` is the inventory, written from the outside: it
asks what a stranger holding the /exec URL can read and write, and pins the
answers at nothing. The health check *probes* `doGet` for both retired routes
on every run, because a flag describes what the source intended and a probe
describes what the deployed router does.

### The café is server-priced

`apps-script/12_cafe.gs`. The POS sends **which items and how many**. Everything
that decides money or stock is computed here, from what is stored:

| | |
|---|---|
| price | the product's `sellPrice`, or the recipe's |
| cost | the product's unit cost, or the recipe's ingredients |
| stock movement | the product's serving size, or the recipe's ingredient quantities |
| totals and profit | summed from the priced lines |
| close-day revenue/profit | totalled from the sales actually recorded |

`resolveCafeSaleLines_` refuses an item the catalogue does not contain rather
than selling it at whatever the caller suggested, and `cafeStockShortfall_`
refuses a sale the stock cannot cover.

Inventory is written in exactly one place, `writeCafeInventory_`, which bumps
`Cafe_Inventory_Rev`. The admin screen quotes the revision it was showing on
every save, and a mismatch is refused: the till depletes stock on the server
now, so an admin page opened in the morning and saved in the evening would
otherwise put the whole day's sales back. A counted stock level at close-day is
deliberately *not* version-checked, because a physical count is a measurement
rather than an edit of a stale copy. Reading the stock, deciding it is
sufficient and writing it back is a read-modify-write, so the whole of
`saveCafeSale_` runs under the script lock — two tills selling the last item at
the same moment would otherwise both succeed.

The sale carries a `requestId`. A retry, a double tap or a redelivered request
resolves to the sale the first attempt created; the response says `duplicate:
true` and the stock moves once. A void restores stock from the receipt that was
stored, never from an inventory the browser supplies, and voiding twice is a
no-op rather than a second refund of stock.

A void answers `{ stockRestored, unrestored: [{id, qty, cost}] }`.
`applyCafeStockMovement_` returns `{ inventory, missing }`, so every id in the
frozen `stockConsumption` is checked against the inventory as it is *now* — an
item can be deleted between the sale and the void, and then there is nothing to
restore its quantity on to. The money is voided regardless; the shortfall is
named in the answer, written to `Omad_Audit_Log` as
`cafe_sale_void_stock_unrestored` and to the debug log, and recorded **before**
the receipt row is deleted, since that row is the only place the frozen
consumption lives. Nothing is reconstructed: a missing quantity is reported.

> `stockRestored` used to be `!restored.error`, and on the frozen-snapshot path
> `restored` is `{consumption}` with no `error` property at all — so it read
> `true` for every modern receipt whether or not any stock had moved, the
> `debugLog_` branch beside it was unreachable, and the POS told the operator the
> goods had been returned.

Close-day accepts `countedInventory`, because a physical count is the one thing
only a person can supply. It ignores any revenue or profit the till reports.

### Telegram Mini App

`apps-script/21_miniapp_auth.gs`. Telegram signs `initData` with a key derived
from the bot token, so a caller without the bot token cannot produce a valid
one — and the bot token never leaves Script Properties.

```
secret_key = HMAC_SHA256(bot_token, key = "WebAppData")
expected   = hex(HMAC_SHA256(data_check_string, key = secret_key))
```

`data_check_string` is every field except `hash`, decoded, sorted by key, joined
with `\n`. The comparison is constant-time.

It never trusts a user id in the URL or the payload, a username, `initDataUnsafe`,
or anything in the browser. There is **no second user database**: the verified
numeric id is compared against `TELEGRAM_AUTHORIZED_USER_ID`, the same property
that decides who may run `/yangi`.

| Check | Refusal |
|---|---|
| no `initData` | `missing_init_data` |
| no `hash` | `missing_hash` |
| signature does not match | `bad_signature` |
| `auth_date` more than 24h old | `stale` |
| `auth_date` in the future | `auth_date_in_future` |
| signed, but a different user | `not_authorized` |

The 24-hour window is a session length rather than a request lifetime: Telegram
refreshes `initData` when the Mini App is opened but not while it stays open, so
a shorter window would break a Mini App left in the background mid-edit.

**The admin key is neither sent to the Mini App nor accepted from it.** A phone
screen is the wrong place for the key that also unlocks the settings and the
maintenance actions.

**Attribution comes from the signature, never from the payload.** A Mini App
task mutation has `completedById`, `completedBy`, `completedByName`,
`completedSource`, `createdBy` and `proofAwaitingUserId` **stripped** from the
request and rewritten from the verified `initData`. Stripped rather than
overwritten, so an attribution field added to the task engine later cannot
become spoofable merely by being forwarded. The `/tasks` board is deliberately
different: it is admin-key gated and picks a completer from a list on purpose.

`mini_*` actions are routed before everything else, so one can never fall
through into a handler with a different gate. They reuse the existing business
logic rather than reimplementing it — figures from `05a_calculations.gs`, tenant
debt from `06_tenants.gs`, tasks through `runTaskAction_` (the same code the
`/tasks` board runs, split out from behind the admin-key check), and the
tenant-paid pair from `08a_tenant_paid.gs`.

## The Telegram Mini App

A separate, phone-first frontend at **`/mini`** — not the admin pages shrunk.
Three tabs and nothing else:

| Tab | What it is |
|---|---|
| 💰 Omad | the month's figures, balances, tenant debt, recent activity, and three entries: income, expense, tenant-paid |
| ☕ Kafe | monitoring only — today, the month, the daily target, stock value, recent sales and closings |
| ✅ Vazifalar | the existing task engine at functional parity with `/tasks`: today / overdue / upcoming / waiting-for-proof / completed-today / history, all three task types, the photo rule, deadline date and time, every recurrence mode with its interval, start, end and due time, goals with their steps, reminders, complete, skip, reopen, pause, resume, cancel, create, edit |

The full web app remains the administration interface. Rates, tenant
schedules, planned expenses, migration and the maintenance actions are
deliberately not here.

### One read per request, and it computes nothing

Every figure arrives already calculated, and no screen pays for the others.
`miniOmadContext_` reads the ledger, the tenant list and the rate table **once**
and the three builders take that context, so `mini_home` answers the Omad tab
completely on one request; Café and Tasks are fetched when their tab is first
opened.

Sending the raw state to the phone instead is not an option to reach for: the
café state alone is a third of a megabyte, and totalling it in the browser
would be a second implementation of arithmetic that already exists in
`05a_calculations.gs`.

`tests/read-efficiency.test.js` counts sheet passes directly rather than timing
anything, so a regression here fails the build instead of just feeling slow.

Writes go through the same functions the web app and the bot use, so a Mini App
entry is indistinguishable from any other: same row shape, same
`Entry_Group_ID`, same idempotency, same queued group report. The write returns
as soon as the row is stored; the group card is queued and the client calls
`mini_flush_reports` **without awaiting it**, so the card appears in seconds
rather than at the next trigger tick. Losing that call costs a delay, never a
report — the job stays queued and the trigger sends it.

### Design

Telegram supplies the palette as CSS variables and changes them when the user
switches theme, so every colour is one of those with a fallback for the page
being opened outside Telegram; nothing is hardcoded light or dark. The tab bar
sits above `env(safe-area-inset-bottom)`, controls are at least 44px, amounts
group as they are typed, and forms are bottom sheets that Telegram's own back
button closes. No framework: seven small classic scripts, which is what makes
it start instantly on a phone connection.

### Configuration

**Sozlamalar → Tizim → Mini Appni Sozlash** does the whole BotFather setup
through the Bot API: `setChatMenuButton` installs the Mini App on the bot's
menu, `getChatMenuButton` reads it back — because `setChatMenuButton` answers
`ok: true` for a URL Telegram will later refuse to open — and the authorized
user and the webhook are checked in the same pass. There is no manual step.

## System health

**Sozlamalar → Tizim → Tizim Salomatligi** (`get_health`, admin key) is one
pass over everything that can stop working quietly. Green / warning / error
with a sentence each, and never a secret, a chat id or a deployment URL.

Seventeen checks, in `buildHealthReport_`:

| Check | Notices |
|---|---|
| Backend | it answered at all |
| Anonymous read | either retired GET route answering again |
| Deployment | **the webhook pointing at a different deployment than the one answering** — the failure this project has actually had, repeatedly |
| Telegram bot | the token is missing or the bot will not answer |
| Mini App | the menu button is unset, or points somewhere else |
| Authorized user | unset, or not numeric |
| Webhook | disconnected, erroring, or badly backed up |
| Tasks group | unset, or an `@username` that will silently match nothing |
| Trigger | `processPendingTelegramJobs` is missing — no reminder or report would ever be sent. It currently reports the list as *unreadable*: `ScriptApp.getProjectTriggers()` throws because the live manifest's OAuth scopes omit `script.scriptapp`. The trigger itself works |
| Queue | failed jobs, or a growing backlog |
| Sheets | one of the five required sheets is absent |
| Ledger | which transaction sheet is live, and whether V2 is on |
| Log protection | anything in the recent debug log that still looks like a credential |
| Storage | which store is live; Supabase selected but not answering is an error |
| Omad / Café / Tasks | each is reachable, with its row count (Omad: the live ledger) |

A failing bot does not take the report down with it: each check catches its own
errors, so one broken thing still leaves the other sixteen answers readable.

## Telegram reporting

There is **no generic Telegram proxy**. `telegram_send`, `telegram_edit` and
`telegram_delete` were removed — they let any unauthenticated caller post
arbitrary text into the reporting group.

Instead the browser submits a business operation and the server composes the
message from data it already stored:

| Browser action | Server behaviour |
|---|---|
| `save_omad` + `telegramReport.operation = "transaction_upsert"` | Builds the group report from the stored transaction group (`buildOmadGroupReportMessage_`), sends or edits it, and writes the message id back onto the rows |
| `save_omad` + `telegramReport.operation = "transaction_delete"` | Deletes the previously sent group message |
| `close_day` | Builds the café close-day report (`buildCafeCloseDayMessage_`) from the stored close-day payload |
| `create_transaction_batch` / `create_transaction` / `correct_transaction` / `cancel_transaction` | Queues one server-composed report for the affected business group after the ledger change succeeds |
| `create_transaction_bulk` / `mini_bulk_entry` | Queues **one report per entry** — each keeps its own group, so a later correction still edits its own card. `enqueueLedgerReportsBatch_` writes them all against one read of the queue |
| Telegram `/yangi` | Saves the transaction, then queues its own report |
| A confirmed voice-entry card (Telegram or web) | `createTransactionBulk_`, then one report per entry, exactly as `create_transaction_bulk` |

Every one of those becomes a **job on `Omad_Job_Queue`**, so a Telegram outage
degrades to "the report is late", never "the money is wrong". Jobs are claimed
under the script lock (status `Processing`), retried with exponential backoff
starting at ~30s, and give up after 5 attempts.

`processPendingTelegramJobs` is the entry point for the single time-driven
trigger, and it does the whole cycle: it runs the task scheduler first — so a
reminder coming due now is enqueued and sent in the same tick — and then drains
the queue. The scan is wrapped in a `try`, because this queue also carries the
accounting reports and a fault on the task side must never stop a financial
report going out. `processTaskSchedules` remains as a manual entry point;
running both is safe by construction (see [TASKS.md](TASKS.md)). After the
queue, `voiceCheckListenersIfDue_` asks the Gemini models for one word each
when eight hours have passed (App Brief §9), in its own `try`.

Job types: `omad_transaction_report`, `omad_transaction_delete_report`,
`cafe_close_day_report`, and the task module's `task_notify`, `task_reminder`,
`task_update_message` and `task_proof_prompt` (see [TASKS.md](TASKS.md)).

A job that exhausts its attempts gets one last call to
`onJobPermanentlyFailed_`, so a job type that left state behind can clean it up
— `task_proof_prompt` uses this to release an occurrence that would otherwise
wait for ever for a photo prompt that was never delivered.

### Fast saving

A save returns when the financial record is safely stored, not when Telegram or
a dashboard refresh finishes. Web accounting writes force `deferReports: true`,
so no Telegram network call rides on the response path; the durable queue is
drained by the existing time trigger. The browser releases the entry form and
refreshes the confirmed dashboard in the background. Rapid saves coalesce those
refreshes, and a background refresh never rehydrates a stale snapshot that would
block an immediate second save.

Other callers may still drain at most **one** queued job inline
(`JOB_QUEUE_INLINE_BATCH = 1`). The Mini App separately starts
`mini_flush_reports` without awaiting it so its card usually arrives before the
next trigger tick. Failing to *queue* a report never undoes a save the caller is
about to be told succeeded — the enqueue is wrapped and logged.

A **task** mutation splits the same way. `deferReports: true` keeps the row
write, the per-type occurrence reconciliation and the board view in the response,
and takes the whole-board schedule scan and the Telegram drain out of it. Both
clients then start `settle_tasks` / `mini_settle_tasks` without awaiting it;
`settleTaskSchedules_` runs one trigger cycle (`runTaskScheduler_` then
`processPendingJobs_(doc, JOB_QUEUE_MANUAL_BATCH)`), each half individually
wrapped so neither can throw into the caller. The follow-up request is coalesced
per client, so a burst of taps settles once. Nothing depends on it arriving: the
five-minute trigger runs the identical cycle, and the scan takes the script lock
and marks each reminder slot at enqueue time, so no number of entry points can
duplicate a card. An older backend that does not know the flag simply behaves as
it always did, which is what makes the two deploys independent.

Because the scan no longer runs behind every response, anything it used to
rebuild as a side effect has to be explicit: `resume_routine` now materialises
its own horizon (`materializeTaskOccurrencesOnce_`), which is reconciliation
rather than settling. `tests/task-write-performance.test.js` asserts that every
mutation leaves byte-identical rows deferred or not.

A **café stock movement** is complete when `adjust_cafe_stock` confirms it. The
response already carries the authoritative inventory, so the admin screen applies
that at once and the movement list / low-stock refresh becomes a background,
coalesced `get_cafe_data` rather than something the response waits for. A refresh
requested while one is running is queued instead of dropped.

The **café POS** no longer waits for the server at all. Sotish keeps the sale in
an outbox on the device (one key per sale, `cafe_pos_outbox:<cashier>:<requestId>`), empties the cart in the
same step — which is what stops a double tap — and sends it in the background,
one sale at a time, under the request id minted at Sotish (App Brief §12). The
day's figures move only on the server's confirmation, a receipt already counted
is recognised by its id, and close-day is refused while the outbox holds
anything. A device that cannot keep the outbox falls back to the old path, where
`Sotish` is disabled and relabelled `Sotilmoqda...` for the request. Backend
idempotency on `requestId` is unchanged and is what makes every resend safe.

The **Omad save** asks for the dashboard on its own answer
(`includeDashboard: true` → `withOmadDashboard_` in `20_api.gs`), so the screen
no longer spends a second Apps Script start-up on `get_omad_data` after each
write; and the **task board** paints its stored list on open and moves a ticked
card before the server answers (App Brief §12).

**Full-screen loaders are for work that genuinely needs the screen.** Initial
loads, migrations, cutover, backups, maintenance and the whole-list `save_omad`
keep theirs. An ordinary save whose form already disables its own button and
relabels it does not: the Omad entry and tenant-paid forms, the `/tasks` board
(a header `Bajarilmoqda...` plus an explicit `taskMutationInFlight` guard) and
the POS all show local state instead. Where an overlay was the *only* thing
stopping a second submission, the guard is now written down rather than implied.

That rule applies to the **Omad multi-line edit** and to the **Mini App's task
actions**, which both had none. An edit issues one `correct_transaction` per
line and then one `cancel_transaction` per removed line, sequentially, and the
loop used to re-read the live `cart` between requests while `existingIds` was
already snapshotted — targets fixed, source moving. So a line added or removed
mid-save redirected later corrections and moved the cancellation boundary, which
cancelled a row nobody asked to remove. Two changes: `submittedCartLines()`
freezes the lines before the first await (the create path already worked this
way, materialising the cart into one payload), and `entrySaveInFlight` disables
`＋`, the per-line `✕`, `Bekor qilish` and the tenant/period/comment fields for
the duration. The Mini App's `taskMutationInFlight` mirrors the board's, so
repeated taps no longer race two rebuilt views against each other.

Note the live `submitViaLedger` is the one in `assets/omad/12-app.js`, which
overrides the same-named function in `08-entry.js` (loaded earlier). Both carry
the fix so they cannot drift.

### Idempotency

Every write carries a request id.

| Source | Where the id comes from |
|---|---|
| Telegram `/yangi` | the conversation's `sessionId` |
| Web entry | generated once per submission, mirrored into `sessionStorage` |

The web id survives a mid-save refresh, so the resubmission carries the
original id and the server recognises it. It is cleared only once the
submission succeeds. A second click while a save is in flight is ignored.

For a new multi-line web entry, that stable base id is bound to the original
line count and each stored line carries the count-qualified form described in
the ledger section. This makes an uncertain retry with a changed cart a
conflict, not a mutation of the first request.

On the `/yangi` side the `sessionId` is written to the transaction's
`Request_ID`, and the insert looks that id up first, so a redelivered Telegram
update, a retried webhook or a repeated callback all resolve to the same single
transaction. Café sales carry their own `requestId` on the same principle.

### Webhook verification

Apps Script cannot read request headers, so Telegram's
`X-Telegram-Bot-Api-Secret-Token` is not observable. The strongest available
mechanism is a high-entropy secret embedded in the webhook URL
(`?wh=<secret>`), stored in `TELEGRAM_WEBHOOK_SECRET` and additionally passed
to `setWebhook` as `secret_token`. Updates that do not present it are dropped
before any state changes. If no secret is stored yet, updates are accepted
until the operator presses **🔄 Webhook** once.

## Periods

The canonical period is **`YYYY-MM`** (`2026-01`). Friendly Uzbek labels
(`Yanvar 2026`) are produced from it for display and never stored.
`apps-script/01a_periods.gs` and `assets/omad/01b-periods.js` implement the
same rules on both sides.

### Resolving a legacy row's period

Month-only values carry no year. Rather than assigning one year to everything,
`resolveTransactionPeriod_` works through, in order:

| # | Situation | Result | Confident |
|---|---|---|---|
| 1 | `Month` is already `2026-01` | used as-is | ✅ |
| 2 | month name **and** a valid date that agree | year from the date | ✅ |
| 3 | December row dated in early January (or January dated in late December) | the labelled month of the adjacent year | ✅ |
| 4 | any other month/date disagreement | flagged as a **conflict** | ❌ |
| 5 | a valid date and no month name | period from the date | ✅ |
| 6 | month name, no usable date | the **explicitly configured** fallback year | ❌ |
| 7 | neither | unresolved — listed for the operator | ❌ |

Two-digit years, impossible days (`31/04`), and `29/02` in a non-leap year are
rejected rather than guessed at.

Reads attach `period`, `periodSource` and `periodLabel` to every transaction,
so the app shows correct years **before** the sheet is migrated.

## Supabase storage

`apps-script/24_supabase_store.gs` and `25_supabase_import.gs`; the schema is
`supabase/migrations/`, applied to project `mybizmanager`
(`ksdqoftlxrkpyylbbyoi`).

### One surface, two stores

Every module reaches its data through `appDoc_()`. With `OMAD_STORAGE` unset
or `sheets` that is `SpreadsheetApp.getActiveSpreadsheet()`; with `supabase` it
is `supabaseDoc_()`, an object with the same `getSheetByName`, `insertSheet`,
`getSheets` and, per sheet, `getDataRange`, `getRange(r, c, n, m)`
(`getValues` / `setValues` / `setValue` / `clearContent`), `appendRow`,
`deleteRow(s)` and `getLastRow`. The business code is therefore the same code
on both stores — which is also why the whole test suite can run on both.

| Sheet idea | Table reality |
|---|---|
| a sheet | a table (`SUPABASE_SHEETS`: sheet → table, header → column, type) |
| row 1 | the header, synthesised from the mapping; writes to it are ignored, and re-appending exactly the header after a clear is a no-op. `System_Config` has none: it never had a fixed header, and `getConfig` scans every row |
| row N | the (N − header)th row by `seq`, the identity column every table carries |
| `getValues` / `getDataRange` | `GET … order=seq`, paged 1 000 at a time, so a table of any size is read whole; within a request a whole read is kept and reused (below) |
| `setValues` on existing rows | an update **by the `seq` that was read**; zero rows updated is an error |
| `setValues` / `appendRow` past the end | an insert of ≤200 rows (≤4 MB) per statement. Inside a batch the statements go in the batch's `mbm_apply` call; outside one (the move's copy, a test), a larger write is several requests and is **not** atomic |
| `deleteRow(s)` | delete by `seq` — or, for `Cafe_Sales`, stamping `voided_at` (the receipt survives, hidden) |
| `getConfig` / `setConfig` | every setting read once per request (in parallel with the row counts), and an upsert on `key` |
| `getLastRow` | `mbm_counts()`: every table's count in one call, once per request (and again under the lock) |
| a number format | nothing — Postgres columns are typed |

Cells cross the boundary through `supabaseToDb_` / `supabaseFromDb_`: `ts`
columns travel as ISO strings, `json` as JSON text (what `safeParseJSON_`
expects), `bool` accepts `"TRUE"`/`"FALSE"`, `datekey` / `timekey` / `period`
recover a value the spreadsheet had already coerced into a date, and empty
cells come back as `""` exactly as `getValues` returned them.

The client is `UrlFetchApp` to `<SUPABASE_URL>/rest/v1/<table>` with the secret
key in `apikey` (and `Authorization`, for a legacy JWT key). Any non-2xx throws
with the database's own message, redacted, so a refused write fails the
request rather than being reported as saved. `sb_secret_…` values are added to
`redactSecrets_` and to the secret scanner.

### Batching and parallel reads

On the spreadsheet a call stays inside Google; on Supabase each is an HTTPS
round trip, so the request's own document (`appDoc_()` →
`supabaseDoc_(credentials, { request: true })`) works to make few of them.
Documents opened for anything else — the move, the speed check, a test
inspecting tables — read and write directly.

**Writes are kept and sent as one transaction.** While a batch is open — the
script lock is held (`appScriptLock_()`, which every module uses instead of
`LockService`) or `withBatchedWrites_(fn)` is running — inserts, updates,
deletes and setting upserts are queued, merged where they can be (four cells
of one row become one update; consecutive inserts into one table become one
statement) and sent in a single `POST /rest/v1/rpc/mbm_apply` (migration
`20261102160523_batched_writes_and_counts.sql`). The function applies the
operations in order inside one transaction with every trigger and constraint,
returns the new `seq`s, and either everything lands or nothing does. That
holds per call: a batch larger than `SUPABASE_INSERT_MAX_CHARS` (4 MB — in
practice only a bulk tool's thousands of rows; every ordinary action is a few
KB) is split into several calls, each its own transaction, so a later one
failing leaves the earlier ones stored. A row
queued for insert has a placeholder identity until then; a write to it changes
the queued row.

The batch is sent early whenever something needs it stored:

| When | Why |
|---|---|
| a read of a table with queued writes | nothing reads around its own write |
| `telegramFetch_` / `deleteTelegramMessageIfPresent_` | a message never describes an unstored row |
| `markJobDelivered_` | the "already sent" mark is what prevents a duplicate send |
| the lock is taken | the boundary; reads made before it are forgotten too |
| the lock is released (even inside an outer batch) | the next execution may read the rows |
| the batch ends | — |

A cache revision bumped while writes are still unsent is bumped again once
they are stored (`noteRevisionBumpForPendingWrites_`), so a reader without the
lock cannot cache the old rows under the new revision.

If `mbm_apply` refuses, nothing of the batch is stored, every position and
count the request worked out is forgotten, and the error surfaces (a queue job
records it with `failJob_`). Batches: the ledger actions and the café actions
(under the lock), task mutations (`runTaskAction_`), and each queue job's
bookkeeping (`processPendingJobs_`). A create (`createTransaction_`,
`createTransactionBatch_`) takes an `inLock(result)` follow-up that its callers
use for the report job and the `Omad_Last_Operation` stamp, so the whole save
is one `mbm_apply`; the follow-up swallows its own errors (`runInLock_`), so a
failure to queue a report still never undoes the save.

**Reads are coalesced.** Settings come from one read of `system_config` per
request and row counts from one `mbm_counts()` call, fetched together with
`UrlFetchApp.fetchAll`. Tables marked `wholeReads` (the two ledgers, tasks,
occurrences, the job queue) serve every read from one whole read kept for the
request — updated in place by this request's own updates, dropped on an
insert or delete, and forgotten when the lock is taken. Tables marked
`readWith` (tasks and occurrences) are fetched together. A café sale's
idempotency lookup asks the database for the generated `request_id` instead
of reading every receipt (`findFirstRow`). Code that knows what it is about
to read names it: `storagePrefetch_(doc, sheetNames)` fetches the settings,
the counts and those whole tables in one round trip — the ledger write paths
call it right after taking the lock (which forgot everything read before).

A database without the two functions answers 404 to the request's first
`mbm_counts`, which every batch waits for before keeping anything. The store
then keeps nothing: every write is an immediate REST call, exactly as before
batching, so failure handling inside the business code (a correction voiding
its replacement) still runs where the failure happens; counts are per table.

### What the database adds

The ledger's `omad_ledger_guard` trigger refuses `DELETE`, and any `UPDATE`
that touches anything but `status`, `updated_at`, `telegram_msg_id` (or fills
an empty `entry_group_id`); a status may only go from `Active` to `Corrected`,
`Cancelled` or `Void`; `TRUNCATE` is refused. The audit log refuses `UPDATE`,
`DELETE` and `TRUNCATE`. Unique: transaction ids, an Active `request_id`, a
café receipt's `requestId` (a generated column), a stock movement's request id,
a routine's `(task_id, date_key)`. CHECKs cover periods, types, currencies,
methods, statuses, priorities, date keys and clock times. RLS is enabled on
every table with no policies and `anon`/`authenticated` have no grants.

One more trigger adds work rather than refusing it. `omad_direct_ledger_report`
(`20261230150000_report_direct_ledger_writes.sql`) is a deferred constraint trigger
on the ledger that fires only for writes made with SQL: its `WHEN` leaves out
sessions logged in as `authenticator`, which is every request of the app. At
the end of the transaction it looks at the written row's group and queues what
`11_report_jobs.gs` would have: `omad_transaction_report` while the group has
an active row (with the message id its rows carry, so a correction edits), or
`omad_transaction_delete_report` when the last one was retired (with
`unlessActive`, so the worker checks the stored rows again and deletes in one
step under the script lock). A `Pending`
job for the group is not queued twice, and any fault is caught and logged, so
the entry itself is never refused.

### The move

`apply_supabase_import`, under the script lock: refuse unless every table is
empty → convert every row of every mapped sheet in memory (the first bad cell
is named by sheet, row and column, and nothing is written) → insert in sheet
order → `verifySupabaseCopy_` → switch only if it passed. Verification
compares each cell's round trip through the store against what the database
returns (jsonb by meaning, since it reorders keys), and then reads the ledger
through `readOmadTransactions_` from both stores and compares all-time
cash/bank/total, every period's income and expense, and what every tenant paid.
`Omad_Read_Model` is not copied (it is derived and rebuilds on first read), nor
the `Type / Data JSON` label row. The Telegram debug log and its backup copies
(stored with `source_sheet`) are compared but cannot block the switch.

Around all of it `OMAD_STORAGE` holds `moving:<millis>:<uuid>`: `appDoc_()`
refuses every other request (the move's own execution keeps reading the
spreadsheet), the marker is cleared if the move does not switch, and it counts
as `sheets` once ten minutes old. `appScriptLock_()` re-checks the store when
the lock is taken and refuses if it is no longer the one the request chose,
which covers writers that were already waiting when the move or a rollback
(also locked) switched. A copy that throws is reported with the reset script's
name and recorded in `OMAD_STORAGE_IMPORT.failure`.

The switch writes `Omad_Storage_Cutover_At` into the database, sets
`OMAD_STORAGE=supabase` and bumps every cache revision. `supabase/reset_before_cutover.sql`
empties the tables for a second attempt and refuses once that key exists.

### State both runtimes share

`20261116120000_edge_shared_state.sql` adds what the Edge function must see
exactly as Apps Script does:

| Table | Holds | Written by |
|---|---|---|
| `app_properties` | every setting that was a Script Property, except the four that locate the database; plus the Edge function's own rows (`__PROPERTIES_READY`, `EDGE_NATIVE_ACTIONS`, `EDGE_APPS_SCRIPT_URL`, `EDGE_CRON_SECRET`, `EDGE_FUNCTION_URL`) | `mbm_apply` ops `upsert_property` / `delete_property`, batched with the request's other writes |
| `app_lease` | the script lock: one `script` row with an owner and an expiry (90 s, so a lease an execution died holding frees itself) | `mbm_lock(owner, ttl, wait)` (re-entrant, waits up to 6 s per call), `mbm_unlock(owner)`, or the `unlock` op inside the same `mbm_apply` that carries the locked writes |
| `app_cache` | CacheService entries both runtimes must agree on: the `/yangi` conversation, rate-limit buckets | the Edge shim; Apps Script keeps its own CacheService (the two only share what is not a display summary) |

An expiry alone does not keep out a writer that outlived its lease (an
execution stalled past 90 s while another took the lease over). What does is
the `fence` op of `20261116150000_lease_fencing.sql`: every batch written
under the lease carries `{ op: "fence", owner }` after its writes and before
the `unlock`, and `mbm_apply` refuses the whole batch unless that owner still
holds an unexpired lease, keeping the row share-locked until it commits. The
late writer gets an error and nothing of it is stored. The same migration
makes `mbm_lock` look before it tries: while somebody else holds the lease it
only reads and sleeps, so it never holds the row the holder needs to release
it; a try that loses a race answers at once and the caller asks again until
its own deadline. Its answer also carries `ready` (whether
`__PROPERTIES_READY` is still there), which the Edge runtime checks as it
takes the lease (`assertEdgeStillServes_`): it read its switches up to 15 s
earlier and may have waited behind a move back, after which it must write
nothing. Apps Script needs no such check; its own script lock queues it
behind the move, and `assertStoreUnchanged_` catches the switch.

While the settings are in the database, a request that cannot read them
falls back to the copy Apps Script keeps in Script Properties (in the Edge
runtime there is none) — except for `OMAD_USERS`, `OMAD_SESSION_SECRET` and
`TELEGRAM_WEBHOOK_SECRET` (`AUTH_PROPERTY_KEYS`, read through `authSetting_`),
which fail the request instead. The copy can be older than the database (a
password the Edge function changed is not in it), and an empty answer would
read as "not set yet": the first-run session would open, or a new session or
webhook secret would be made and everybody signed out. For the same reason
no setting is written while they cannot be read. `OMAD_ADMIN_KEY` keeps its
fallback: nothing in the application changes it, so the copy is current.

The settings move in and out through `move_properties_to_database` and
`move_properties_to_script` (`26_property_store.gs`, omad_admin, under the
script lock), the Supabase card's "Sozlamalarni bazaga" / "Sozlamalarni
qaytarish" buttons in Tizim; `get_storage_status` reports where they are
(`properties.store`: `script` or `database`). The move back, and the
rollback to the spreadsheet, delete `__PROPERTIES_READY` first and change
nothing at all if that fails: switching Apps Script while the marker stands
would leave the Edge function serving on other settings. So neither runs
while the database cannot be reached. With the database down the function
cannot read its switches either: once its cached copy expires
(`MBM_CONFIG_TTL_MS`, 15 s by default) it forwards every POST to Apps Script,
answers a job call `503` without running it, and still answers GET (the
banner) and OPTIONS itself.

Cache revisions became opaque tokens (`"<n>.<base36>"`): a counter both
runtimes bump through the same row, with a random tail so two writers that
read the same `n` can never mint the same key.

## The Edge function

`supabase/functions/api/index.ts`, deployed with `verify_jwt` off (the
backend authenticates every request itself) and called as
`/functions/v1/api?forceFunctionRegion=us-east-1`, so it runs next to the
database however far away the caller is.

### Who answers

`lib/routing.js`, from three `app_properties` rows read at most every 15 s:

1. no `__PROPERTIES_READY` → everything is forwarded to Apps Script (the
   settings, users and secrets are still only there);
2. an action in `APPS_SCRIPT_ONLY` (the store moves, the property moves, the
   ledger migration, `get_health`, `run_database_backup`) → forwarded, always;
3. an action named in `EDGE_NATIVE_ACTIONS` (or `*`, every web action), a
   Telegram update when the list has `telegram` → answered here; anything
   else → forwarded. `*` never covers `telegram` or `jobs`, so each of those
   is switched, and given back, by its own name.

Forwarding is the body, unchanged, POSTed to `EDGE_APPS_SCRIPT_URL` (or the
`APPS_SCRIPT_URL` secret) with the query string minus the region pin, and
Apps Script's answer returned unchanged with `X-MBM-Runtime: apps-script`.
No Apps Script address configured → `503` with `X-MBM-Runtime: unconfigured`,
which tells the browser nothing was done.

### How the backend runs here

`runtime.js` (generated by `npm run build` from `script.gs`, not committed) is
a factory: `script.gs` inside a strict-mode function whose parameters are the
Apps Script services, returning `doPost`, `doGet`, `processPendingTelegramJobs`,
`processTaskSchedules` and `runTimedJobs_`. Each request calls it afresh, so no
global survives from one request to the next.

The backend is synchronous; the platform's I/O is not. `lib/executor.js`
bridges them by replay: the request runs; at its first outside call the
executor stops it, performs the call for real, records the answer and runs
the request again from the beginning, this time answering that call from the
record — until a run finishes without asking for anything new. A call is
therefore made once. Each recorded call is matched by its full request (URL,
method, headers, body); a run that asks for something else at the same point
is a divergence and fails the request rather than guessing. The clock,
`Math.random` and generated UUIDs are recorded the same way. Calls that do
not affect the answer (`deferred`: the inline Telegram drain after a save)
are performed after the answer is built. A deferred cache write otherwise
travels beside the next real call, with one exception: a call that gives the
lease back (`mbm_unlock`, or an `mbm_apply` carrying the `unlock` op —
`releasesLease`) waits until the cache writes before it are stored, so what
was written under the lock is visible to the next holder. `performDeferred`
hands back an answer per write; if one made while the lease is held was not
stored (a failed status, a transport error, a sender that threw), the run
stops there, before the release and before anything after the lock, so no
code goes on from a claim the next holder cannot see. That holds whether the
write went out with the release or earlier with another call inside the lock
(a read): the lease is known to be held from the tape (`leasesLeftHeld`). The
test harness hands the executor its answers the same way, so a refused write
is seen there too. The error is marked
`lostUnderLock`, and `index.ts` answers such a Telegram update with 503 so
Telegram delivers it again (anything else is answered as a refusal, as any
executor failure is). The redelivery is heard only if the lost write was the
claim and it was really not stored; a stored claim whose answer was lost, or a
later lost write, leaves a claim the redelivery respects, so that message gets
no answer (App Brief §12). A lost write anywhere else costs a cache miss and is not
acted on. A lease a failed run still held is released (`leasesLeftHeld` →
`mbm_unlock`).

`lib/gas-shims.js` provides the services: `UrlFetchApp` (`fetch`, `fetchAll`
in parallel, `muteHttpExceptions`, Apps Script's exception texts),
`CacheService` over `app_cache` (display summaries always miss; a read the
database does not answer throws, as Apps Script's does when its service fails,
and a missing or expired row is a miss),
`PropertiesService` (only the four store keys, fixed; every other setting
the backend reads from `app_properties` itself), a `LockService` that is
always free (the lock that matters is the `app_lease` row the backend takes),
`Utilities` (Tashkent `formatDate`, synchronous HMAC/SHA from `lib/sha256.js`,
UUIDs, `base64Encode` / `base64Decode`), `Date` fixed to Tashkent (`lib/zoned-date.js`), and stand-ins for
`ContentService`, `HtmlService` and `ScriptApp`. `SpreadsheetApp` refuses:
the Edge runtime only ever runs on the Supabase store.

An answer is recorded as text, with one exception: a response whose content
type is `audio/*`, `video/*`, `image/*`, `application/ogg` or
`application/octet-stream` is a file, and `index.ts` records it as base64
(`isBinaryContent`). The shim's `getContent()` returns its bytes (and
`base64Encode` hands back the recorded base64 rather than rebuilding it on
every replay). The one caller is voice entry, downloading a Telegram voice
message.

### Endpoints

| Request | Answer |
|---|---|
| `POST` (any action, or a Telegram update with `?wh=<secret>`) | the backend's answer, from here or from Apps Script; `X-MBM-Runtime` says which |
| `POST ?job=telegram-jobs` + `x-mbm-cron` | one cycle of the timed jobs (`runTimedJobs_`) if `jobs` is switched over, else `skipped` |
| `POST ?job=db-backup` + `x-mbm-cron` | passed on to Apps Script as `run_database_backup` with the cron secret |
| either job while `app_properties` cannot be read | `503` `settings unreadable`; nothing runs, the next tick tries again (a wrong or missing secret is `403`) |
| `GET` | the inert banner (`doGet`); `?probe=1` reports region, the switches it sees and where it forwards |
| `OPTIONS` | CORS (`*`, `X-MBM-Runtime` exposed) |

A fault of the runtime itself (a divergence, too many replays) is answered
as a refusal (`200`, `status: "error"`, message starting `Edge:`), never a
5xx: part of the request may have been done here, so the browser must not
repeat it on Apps Script. Telegram gets `OK`, with one exception: a run
stopped because a cache write made under the script lock was not stored
(`lostUnderLock`) is answered `503`, so Telegram delivers the update again.

### The browser's side

`assets/backend.js` (`backendPost`) is the only way a page reaches the
backend. Edge first; Apps Script directly when the function could not be
reached or the platform answered instead of it (an error status without
`X-MBM-Runtime`, or `unconfigured`), and then for five minutes on that
device (`mbm_edge_down_until`). Repeated on Apps Script only when repeating
cannot do anything twice: `get_*`, `list_*`, `login`, `verify_access`,
`mini_home`/`mini_omad`/`mini_cafe`/`mini_tasks`, and any request with a
`requestId`. Another write is sent to the Edge function only when it has
answered on this tab in the last ten minutes (`mbm_edge_seen_at`), so the
first write after an outage goes straight to Apps Script; one that fails in
transit is not repeated, and the person's retry goes to Apps Script.

### Timed calls

`20261116130000_edge_cron.sql` enables `pg_cron` and `pg_net` and schedules
`mbm_call_edge('telegram-jobs')` every 5 minutes and
`mbm_call_edge('db-backup')` at 22:00 UTC. `mbm_call_edge` reads
`EDGE_FUNCTION_URL` and `EDGE_CRON_SECRET` from `app_properties` and does
nothing until both exist. Apps Script's own `processPendingTelegramJobs`
trigger asks `edgeServesGroup_("jobs")` and stands down once the jobs are
switched over — `jobs` named, and both of those rows present, so it never
stands down for a cron that would do nothing — and exactly one runtime runs
them.

### The nightly copy

`27_database_backup.gs` reads each business table through `appDoc_()` — the
same sheet-shaped values the import reads — under the script lock and the
lease, all tables in one round, so no write lands between two of them
(`claimDatabaseBackupRun_`). Under the same lock it refuses to start while
another run's `DB_BACKUP_RUNNING` mark is less than 15 minutes old, and marks
itself after a good read; the mark is cleared when the run ends. It then
writes each table to a tab of the same name in a Google spreadsheet it
created, one call per tab, every string cell formatted as plain text first
(`setNumberFormats`) so `2026-08` and `05/08/2026` stay text, and text that
starts with `=` or `'` given a leading `'` so Sheets keeps it as text rather
than a formula. Files: `MyBizManager zaxira — kun <n-weekday>` and,
on the 1st, `— oy <MM>`; ids in `DB_BACKUP_FILES`, outcome in
`DB_BACKUP_STATUS`. A tab not written this time (the new file's own first
tab, a table no longer copied) is deleted. A tab that fails is named in the
answer and turns the health check red.

The nightly call is let in by its cron secret (`isDatabaseBackupCron_`,
constant-time, at least 16 characters); anything else needs an omad_admin
session. `edgeCronSecret_` reads `EDGE_CRON_SECRET` like any setting once the
settings are in the database, and straight from `app_properties` before that,
so the copy does not wait for the settings move.

## Voice entry

`28_voice_entry.gs`, `assets/omad/14-voice.js`. The rules are in the App Brief
(§11.22); this is the mechanism.

```
web: MediaRecorder → base64 ─┐                              ┌─ web: card in the dialog → create_transaction_bulk
                             ├─ buildVoiceDraft_(doc, …) ───┤
bot: voice → getFile → bytes ┘   1. voiceTranscribe_         └─ bot: card + buttons → handleVoiceTelegramCallback_
     (or typed text: step 2)     2. voiceParseWithClaude_                              → createTransactionBulk_
                                 3. normalizeVoiceEntries_
```

1. **Speech → text.** `POST …/v1beta/interactions` (Gemini Interactions API)
   with `{ model, store: false, input: [{type:"text"}, {type:"audio", data,
   mime_type}], generation_config: { thinking_level: "low" } }`. The prompt
   asks for a verbatim transcript — Uzbek in Latin, Russian in Cyrillic — and
   lists the tenant names so they are spelt the app's way. The text is read
   from the `model_output` steps (older `outputs[]` shape accepted). A 400 is
   retried once without `generation_config`, because a model that does not
   take that setting refuses the whole call; `store: false` stays on both. A
   transcript longer than `VOICE_MAX_TEXT_LENGTH` (3 000) is refused whole. The browser's container type is
   mapped to what the service names (`audio/webm;codecs=opus` → `audio/webm`,
   `audio/mp4` → `audio/m4a`); anything not on `VOICE_AUDIO_TYPES` is refused.
2. **Text → entries.** `POST …/v1/messages` with `output_config.format`
   (`json_schema`: `entries[] {type, object, amount, currency, method, period,
   comment}`, `note`), `output_config.effort: "low"`, and `fallbacks:
   "default"` under the `server-side-fallback-2026-07-01` beta; a 400 is
   retried once without the fallback, since the model is a setting and not
   every model takes one. No `thinking`, no sampling parameters, no tools.
   `stop_reason` is checked before the content is read: `refusal` and
   `max_tokens` are errors, never entries. The user message carries today's
   date, the current period, the tenant list and the transcript inside
   `<transcript>` tags.
3. **Entries → draft.** `normalizeVoiceEntries_` rebuilds each entry from
   scratch (see the Brief) and attaches `problem` (`""` when it can be saved)
   and, for an unrecognised object, `heard`. A period more than
   `VOICE_MAX_PERIOD_DISTANCE` (12) months from the current one is a problem.
   An expense with no object, and a period that is neither empty nor
   canonical, are problems too. `canConfirm` is true only when there is at
   least one entry, none has a problem, and none was dropped: entries past the
   tenth are left off, the note says how many, and the card is blocked.

**The Telegram side.** `handleOmadTelegramUpdate_` hands a `message.voice` —
after the private-chat check and the authorization gate, which the handler
repeats — to `handleVoiceTelegramMessage_`. It marks the message seen
(`voice_seen_<chat>_<message>`, read and written under the script lock so
overlapping deliveries cannot both claim it; a mark that cannot be read or
written stops the message before anything paid and asks the owner to send it
again), refuses a recording over 180 s / ~3 MB before
downloading it, charges the `voice` rate limit, sends a placeholder, builds the
draft and edits the placeholder into the card. A confirmable draft is stored as
`vdraft_<fromId>_<draftId>` (`{ state, transcript, note, entries }`, entries
already in bulk shape) for six hours. `processOmadCallback_` routes
`bot_ov_ok:` / `bot_ov_no:` to `handleVoiceTelegramCallback_` before the
`/yangi` session is read. Confirm: `createTransactionBulk_` with request id
`tgv_<fromId>_<draftId>`, source `Telegram`, created by `telegram_voice`; the
draft is marked `saved` before anything else can fail, reports are queued, the
card is edited, and the queue is drained.

What a press does is decided by `voiceClaimDraft_` under the script lock, so
the two buttons cannot both act on a pending draft. The draft's `state` moves
`pending` → `saving` (with `savingAt` and `savingBy`, the claim's maker) →
`saved`; a refused save puts it back to `pending` (`voiceReleaseClaim_`, only
if the claim is still its own: a second confirm let through beside a running
one has none to give back) and leaves the card and both buttons, a save that
*threw* leaves the claim in place and says "Saqlangani noma'lum" (the next
confirm is the same submission). Before a refusal is shown, the ledger is
asked: the bulk validates entries before it looks for its own rows, so a retry
can be refused over rows an earlier attempt wrote, and those make the card
"Saqlandi" (`saved_earlier`, no report queued: whether the first attempt
queued one is unknown). Cancel removes a `pending` draft only, and voids its
request id in the same step (`voidBulkRequest_`, 14b_ledger_bulk.gs): a
second confirm let through earlier and still on its way is refused inside the
bulk's lock (`bulk_request_void`) and leaves the "Bekor qilindi" card alone.
During `saving` cancel answers
"hozir saqlanmoqda" and touches nothing, and a saved draft cannot be cancelled
from the card (that is a cancellation in Tarix, with its own record). A
`saving` claim older than `VOICE_SAVING_STALE_MS` (7 min, longer than either
runtime lets an execution live) belonged to a confirmation that died, and
`voiceDraftWasSaved_` — a scan of the ledger's `Request_ID` column for the
draft's base — says whether it wrote. The same lookup answers a press on a
card whose draft is gone (`voiceSettleExpired_`): it and a void of the
request id are one step under the lock, so its "no" can be said as "nothing
was saved, and nothing will be": a confirmation still on its way is refused
when it reaches the ledger. If the lookup itself fails, the card says it could
not tell, keeps its buttons, and asks for another press later rather than a
resend. A press on a card whose text already begins "✅"
sends nothing — Telegram refuses an edit that changes nothing, and
`telegramFetch_` records every refusal for the health page.

`voiceCardFits_` is asked before a draft is stored: every entry, whole, must
fit in `TELEGRAM_MAX_TEXT_LENGTH` less `VOICE_CARD_RESERVE`, or the draft is
refused. `buildVoiceCardText_` then shortens only the transcript on such a
card, and the line a later state adds (`extra`) is cut to
`VOICE_CARD_EXTRA_LIMIT` (300) *as escaped* (`voiceEscapedWithin_`), inside
the reserve; only a `blocked` card, which never had a button, may shorten
comments as well.
Either way the text is shortened before it is escaped and assembled — finished
HTML is never sliced.

**Fixing a card.** `buildVoiceDraft_` ends in `finishVoiceDraft_`, which every
change on a card goes through too: normalisation, the overflow rule,
`annotateVoiceEntries_` (one `listActiveTransactions_` pass: `debt` from
`calculateTenantBalance_` over `tenantPaidTotals_`, the payment valued with
`buildRateSnapshot_` as the save will freeze it and earlier payments of the
same note counted; `lookalike` from `voiceLookalike_`; a failure leaves the
entries bare) and `voiceObjectOffer_` (for the first entry whose object is
unresolved, `fix: "object"`: current tenants, and for an expense the bucket
its method names first, at most 30). A stored draft (`voiceStoredDraft_`)
keeps what it is rebuilt from: `raw` (the reader's entries), `modelNote`,
`corrections` and `fixes`, and `canConfirm`; a draft with a problem is stored
too and drawn as `fixable`, with `voiceDraftKeyboard_` (picks and "Bekor
qilish", no "Tasdiqlash"); `voiceClaimDraft_` ignores a confirm on it. A pick
(`handleVoicePick_`) sets that entry's raw object to the chosen name, adds
"N-yozuvning obyekti: …" to `corrections`, re-finishes and redraws in place. A
reply to a card (`isVoiceCorrection_`, checked in `handleOmadTelegramUpdate_`
before voice messages and `/yangi`; the card is found by `vcard_<chat>_<message>`)
goes to `handleVoiceCorrection_`: claimed once like any message, refused on a
saved, saving or five-times-corrected draft, rate limited, heard if spoken,
then `voiceParseWithClaude_(transcript, context, corrections)` — the prompt
carries each correction in a `<correction>` element and the instructions say
a correction overrides the note where they disagree and the full corrected
list is answered. Both end in `voiceSwapDraft_`: under the lock, the old draft
is replaced only if it is still byte for byte what was read when the work
began, under a new draft id; otherwise the change is dropped and said so. A
pick also points `vcard_` at the new id inside that step, because its card is
redrawn in place: a late confirm or cancel of the replaced draft finds the card
showing another draft and leaves it alone.

**The web side.** The dialog records with `MediaRecorder` (WebM/Opus in
Chromium and Firefox, MP4/AAC in Safari, 32 kbit/s, 120 s at most), or takes
typed text, and calls `voice_parse_entry`. It holds the draft itself — the
server stores nothing for the web — together with a request id minted when the
draft arrived, so every press of the confirm button is the same submission.
Each recording owns its chunks and its "discarded" flag, because a recorder
stops asynchronously and a thrown-away one can finish after the next has begun;
a recording still being read when the dialog is closed or restarted is dropped.
A save whose answer never arrived marks the draft `uncertain`: "Tahrirlash" and
"Qayta aytish" are disabled until it is settled, because the grid and a new
dictation would each submit the rows under a new id. A success settles it. A
refusal does not by itself — the retry can be refused over rows the lost
attempt wrote — so the page asks `check_voice_save`: saved closes the dialog
as "allaqachon saqlangan", not there clears `uncertain` and gives the draft a
new request id (the server voided the old one as it answered, so the lost
attempt cannot write if it arrives later), no answer keeps it.
The close button asks the same question before it forgets the draft's request
id; when nobody can answer, the first press says so (look in Tarix) and only
a second press closes. The dialog takes the focus when it opens, keeps
Tab inside itself, treats Escape as a tap beside it, and returns the focus to
the button that opened it.

**Keys.** `voiceFetch_` is the only place either key is used. It never throws
and never logs; a provider's error text reaches the user through
`voiceApiError_`, shortened and passed through `redactSecrets_`.

## Migration and cutover

`apps-script/13_migration.gs`, all admin-key protected:

| Action | Effect |
|---|---|
| `preview_omad_migration` | Writes nothing. Returns the per-year summary, the unresolved rows (with sheet row numbers), duplicate ids, per-period totals and the cash/bank/total balances |
| `apply_omad_migration` | Backs up, then writes `Omad_Transactions_V2`. **The original sheet is never touched**, which is what makes rollback cheap. Rebuilt from scratch each run, so an interrupted apply is recovered by running it again |
| `verify_omad_migration` | Row counts, unique ids, canonical periods, per-period totals and cash/bank/total balances |
| `cutover_omad_migration` | Refuses unless verification passes, then points `Omad_Active_Transactions_Sheet` at V2 |
| `rollback_omad_migration` | Points reads back at the original and restores the pre-migration rate map. **Never deletes migrated data** |

The migration ran and cut over on 2026-08-12. These actions stay live because
rollback has to stay one button, which also means the sequence can be needed
again.

> ### ⛔ `apply_omad_migration` destroys the live ledger if V2 is active
>
> It **rebuilds `Omad_Transactions_V2` from scratch** — `clearSheetRows_` on the
> target, then repopulate **exclusively from the legacy `Omad_Transactions`** —
> and there is **no backend guard** refusing to run while V2 is the active
> sheet. Every row written since the cutover exists only in V2 and is not on
> the legacy sheet, so running apply today would delete all of it.
>
> **Never run apply while the migration state is `cutover`.** The whole
> sequence below is a *re-run after a rollback*, never something to start from
> the live ledger.

If it is ever needed again, in this order:

1. **Roll back first.** `rollback_omad_migration` points reads and writes back
   at `Omad_Transactions` and restores the pre-migration rate map. It deletes
   nothing, so the V2 rows are still there to be recovered in step 2.
2. **Reconcile the V2-only rows.** Every transaction created after the last
   cutover lives only in `Omad_Transactions_V2`. Copy those rows into
   `Omad_Transactions` by hand now — apply reads the legacy sheet and nothing
   else, so anything left behind is gone at step 4.
3. **Back up three ways** — `create_backup` (in-sheet JSON snapshot, verify the
   row appears), Drive **File → Make a copy**, and an off-Drive `.xlsx` export.
   They fail in different ways.
4. **Preview.** Writes nothing. Duplicate ids must be empty; unresolved rows
   are better fixed in the sheet than covered by a fallback year, because then
   the year comes from the record itself.
5. **Apply.** Rebuilds the target from scratch, so an apply interrupted *within
   this same procedure* is recovered by running it again. It **never touches
   the legacy sheet**, which is what makes everything up to cutover cheap to
   undo.
6. **Verify.** Field-by-field, including each frozen `Amount_UZS` against the
   rate recorded on that same row. **Never cut over on matching totals alone**
   — an earlier version compared ten fields, none of them `Entry_Group_ID`,
   `Entry_Kind` or `Comment`, and would have let every tenant-paid pair arrive
   as two unrelated rows.
7. **Cut over.** Refuses unless verification passed.

**Never delete `Omad_Transactions`** — it costs nothing to keep and it is the
last line of defence.

## Append-only ledger (`Omad_Transactions_V2`, schema version 2)

Financial records are never rewritten in place and never deleted.

| Col | Header | Notes |
|---|---|---|
| 1 | `ID` | `"<epochMillis>_<n>"` |
| 2 | `Request_ID` | idempotency key |
| 3 | `Created_At` | ISO timestamp |
| 4 | `Updated_At` | set when the status changes |
| 5 | `Created_By` | who or what wrote it |
| 6 | `Source` | `Web` \| `Telegram` \| `Migration` |
| 7 | `Period` | canonical `YYYY-MM` |
| 8 | `Tenant` | tenant name, or the expense source |
| 9 | `Type` | `Income` \| `Expense` |
| 10 | `Amount` | original amount |
| 11 | `Currency` | `UZS` \| `USD` |
| 12 | `Rate_Buy` | buy rate available at write time |
| 13 | `Rate_Sell` | sell rate available at write time |
| 14 | `Rate_Used` | the rate actually applied |
| 15 | `Rate_Type` | `buy` \| `sell` \| `none` |
| 16 | `Amount_UZS` | converted value, **frozen** at write time |
| 17 | `Method` | `Naqd` \| `Bank` |
| 18 | `Comment` | free text |
| 19 | `Status` | `Active` \| `Corrected` \| `Cancelled` |
| 20 | `Related_ID` | the transaction this one corrects |
| 21 | `Telegram_Msg_ID` | group message id |
| 22 | `Schema_Version` | `2` |
| 23 | `Entry_Group_ID` | the business action this row belongs to |
| 24 | `Entry_Kind` | `""` or `tenant_paid_expense`; what kind of business action the group represents |

The grouping columns were added without changing the ledger's semantic schema
version, which remains 2. `ledgerSheet_` rewrites an older/truncated header in
place without touching row values; reads derive a missing `Entry_Group_ID`
deterministically and normalize a missing `Entry_Kind` to ordinary (`""`).

### Operations

| Action | Effect |
|---|---|
| `create_transaction_batch` | New multi-line business action: validates every line first, writes missing rows together under one lock, and is idempotent on a request id bound to the original line count |
| `create_transaction_bulk` | Many *independent* business actions in one submission: validates all of them first, mints one `Entry_Group_ID` per entry, freezes rates on each entry's own period, and appends every row of every entry in one call |
| `create_transaction` | Appends one `Active` row. Idempotent on `Request_ID` |
| `correct_transaction` | Appends the replacement, then marks the original `Corrected`. The original's values are untouched |
| `cancel_transaction` | Marks the row `Cancelled`. Nothing is removed |
| `list_transactions` | `Active` rows only, optionally filtered by period / tenant / type |
| `get_transaction` | One row, whatever its status |
| `get_transaction_history` | The whole correction chain, oldest first |

All writes take the script lock. Correcting an already-corrected or cancelled
record is refused rather than silently applied. Cancelling twice is the same
outcome as cancelling once.

A batch stores per-line request ids as `<requestBase>__n<count>_<index>`. The
count is part of the durable idempotency contract: reusing one request base with
a larger or smaller cart is refused. During a frontend/backend rollout, counted
line ids let a later batch safely complete only missing lines. Older uncounted
`<requestBase>_<index>` rows are accepted as a duplicate only when the full
requested set already exists; an ambiguous partial legacy set fails closed. If
the browser has fallen back to an **older backend** that treats those ids as
opaque strings, it persists the exact fallback submission in `sessionStorage`
and refuses a changed cart/business payload until that uncertain retry is
resolved; otherwise an old server could not distinguish a modified request.
The batch also freezes one buy/sell rate pair for the whole business action; a
partial resume inherits the first stored line's pair, and inconsistent existing
snapshots are refused rather than mixed.

#### Why a correction writes the replacement first

Marking the original `Corrected` first — which is what this used to do — meant
a failure between the two writes left the original hidden with no replacement:
money that silently disappeared from every figure the business acts on, in the
one operation the append-only design exists to make safe.

Writing the replacement first cannot lose money. For as long as the second
write takes it could double-count it, so a failure marks the replacement
**`Void`** and reports the correction as failed. The reachable outcomes are
therefore:

| | Result |
|---|---|
| both writes land | corrected, one `Active` row |
| the status write fails | replacement `Void`, original still `Active` — nothing changed |
| the rollback *also* fails | two `Active` rows and an audit row naming both ids |

Never a hidden original. `Void` rows are excluded from every read exactly as
`Cancelled` ones are, and are skipped when a retry looks its request id up — so
resubmitting a failed correction succeeds rather than replaying the discarded
attempt.

### Backward-compatible reads

`readOmadTransactions_` returns the same shape either way: before cutover it
reads the legacy sheet and resolves periods in memory, after cutover it reads
`Active` ledger rows. Ledger rows also expose `month` (mirroring `period`) so
existing readers keep working.

The whole-list `save_omad` rewrite is **refused for transactions** once the
ledger is live — it is exactly what the append-only design exists to prevent.
Tenants, rates and planned expenses still save through it.

The frontend picks its path from `get_migration_status`, so a half-finished
migration cannot break entry.

## Tenant rent schedules

A tenant's rent is **effective-dated**, not a single number.

| Field | Meaning |
|---|---|
| `defaultRent` | what the agreement says |
| `startPeriod` | when it begins (`""` = it always has) |
| `endPeriod` | when it ends (`""` = open-ended) |
| `rentChanges` | `[{ fromPeriod, amount }]` — a new default from a period onwards |
| `exceptions` | `[{ period, amount }]` — one month at a different amount |
| `noRentPeriods` | `["2026-12"]` — one month with no rent at all |
| `active` | an inactive tenant is owed nothing, and can be reactivated |

Resolution order, highest first:

1. outside `startPeriod`/`endPeriod`, or inactive → **0**
2. a legacy `disabledMonths` entry → **0**
3. a `noRentPeriods` entry → **0**
4. an `exceptions` entry → that amount
5. the latest `rentChanges` entry that has taken effect
6. `defaultRent`

`tenantRentSource_` returns which of those applied, and the schedule editor
shows it next to every month, so nothing is implicit.

`rent` is kept in step with `defaultRent` so older readers keep working, and
legacy `{ name, rent, currency, disabledMonths }` records need no migration —
`disabledMonths` still repeats yearly, which is precisely why schedules
replace it.

**Tenants are never deleted**, because their payment history has to keep
resolving. Deactivating, or giving the agreement an end period, is what
"removing" means.

`apps-script/06_tenants.gs` and `assets/omad/04-tenants.js` are mirrors, tested
against the same expectations.

## Planned expenses

A planned expense is a **plan**. It says money is expected to leave in given
periods; it is never money that moved.

| Frequency | Meaning |
|---|---|
| `once` | one period only |
| `monthly` | every month |
| `every_2_months` … `every_12_months` | fixed interval from the start period |
| `selected_months` | chosen months of the year, every year |
| `custom_interval` | every `intervalMonths` months |

| Ending rule | Meaning |
|---|---|
| `never` | runs indefinitely |
| `until_period` | stops after that period |
| `after_occurrences` | stops after exactly N occurrences |

Intervals count from `startPeriod`, so an expense starting in November falls
due in February, May, August… — it keeps its own rhythm rather than snapping to
the calendar quarter. `plannedExpenseOccurrence_` returns the 1-based
occurrence number, which is what the "after N occurrences" rule counts and what
the UI shows.

Legacy `{ id, month, name, amount, currency }` records are read as one-time
expenses in that month, and `month` is kept in step with `startPeriod`, so
nothing needs migrating.

### Never double-counted

`calculateProjection_` sums only what is **scheduled**; `calculateActuals_`
sums only what actually **left**. `comparePlanToActual_` reports both side by
side plus `outstandingExpense` (what is still expected, floored at zero) —
deliberately not a total, because a planned expense that has been paid appears
in both and adding them would count it twice.

## Exchange rates

`normalizeRateEntry_` accepts a bare number (legacy) or `{buy, sell}`.
`toUZS_(amount, currency, period, rates, rateType)` converts USD using the
period's rate; `rateType` defaults to `"sell"`.

Rates are keyed by canonical period, with the legacy month-name key still
honoured on read.

### The rate rule

Every UZS figure the business acts on — income, expenses, cash, bank, total
balance, tenant payments, tenant debt, Telegram balance reports — uses the
**sell** rate. **Projections use the sell rate too.**

Mixing buy for expected income with sell for actual income made debt figures
wrong by the spread: a tenant who paid exactly their rent still showed a
balance. The buy rate is recorded on every transaction for history and is not
used in any calculation. The header shows both, for information.

### Historical values

A ledger row carries `Rate_Buy`, `Rate_Sell`, `Rate_Used` and `Amount_UZS`
frozen at write time, and every consumer reads `Amount_UZS`. Changing a
current or future rate therefore **cannot** move a historical figure; it only
affects transactions written afterwards.

Legacy rows have no frozen value and are still converted live — which is
exactly the drift the ledger removes.

### One implementation

`apps-script/05a_calculations.gs` and `assets/omad/02b-calc.js` are mirrors:
`transactionUZS`, `calculateActuals`, `calculateTenantPaid`,
`tenantExpectedRentUZS`, `calculateTenantBalance`, `calculateProjection`. Both
are tested against the same expectations, so a figure on screen is the figure
the server reports.

Income, expense and net are scoped to the selected period. **Cash, bank and
total are always all-time** — money in the safe does not reset when you change
the reporting month. Cancelled and corrected records are excluded everywhere.

Projections are a plan, not money that moved: a planned expense is never
counted as paid, and projection and actual figures are never summed together.

## Historical repairs

Three operator-run repairs live in `15a_maintenance.gs`. None of them runs on
its own, all of them take the admin key, all of them back up before writing,
and all of them are safe to run twice.

### Transposed dates

Older rows show day and month swapped, because the app wrote `05/08/2026` as
text and the spreadsheet read it back through a MM/DD locale. Writes have since
been fixed and the `Month`/period column — not this one — drives every figure,
so the damage is cosmetic.

It is repairable **without guessing** because the transaction id is
`<epochMillis>_<n>` and the app has only ever written *today's* date: the id
records the instant the row was created, so the correct date is that instant in
the script timezone. A row is corrected only when swapping the stored day and
month reproduces the id's date exactly.

| Case | Action |
|---|---|
| stored date == the id's date | left alone |
| swapping day and month gives the id's date | corrected |
| any other disagreement | reported, never touched |
| id has no usable epoch prefix | reported, never touched |

`audit_transaction_dates` classifies and writes nothing;
`fix_transaction_dates` corrects only the second row of that table, after a
full backup, writing a real date value rather than text.

### Debug-log secrets

Request bodies are no longer logged, so the webhook secret cannot reach
`Telegram_Debug_Log` any more. Rows written *before* that change can still
contain it. `purge_telegram_debug_secrets` copies the sheet to
`Telegram_Debug_Log_Backup_<stamp>` and then re-redacts every `Details` cell
through `redactSecrets_` plus a blunt "32+ hex characters" rule — the webhook
secret is two UUIDs with the dashes removed, so a bare occurrence with no
`wh=` or `secret_token` context around it is caught too. Losing a long hex
identifier from a debug log costs nothing; keeping a secret costs everything.

### Webhook secret rotation

`rotate_telegram_webhook_secret` mints a new secret, points Telegram at it and
verifies with `getWebhookInfo`. The **previous secret stays accepted for the
length of the rotation** (`TELEGRAM_WEBHOOK_SECRET_PREVIOUS`), which removes
the race: between storing the new value and Telegram learning it, an update
signed with either verifies. It is cleared the moment the new webhook is
confirmed.

If `setWebhook` fails or Telegram will not confirm, the old secret is restored
*and the webhook is re-pointed at it*, so a failed rotation leaves the bot
exactly as it was rather than deaf. The secret is never returned to the browser
and never written to a log.

## Known limitations

Current limitations and intentional exceptions are listed in
[APP_BRIEF.md §12](APP_BRIEF.md#12-known-limitations-and-intentional-exceptions).
Two that bear on the data shapes above:

- **Legacy rows carry no frozen exchange rate** and are converted live. Ledger
  rows freeze the rates at write time and every consumer reads the frozen value.
- **The legacy pre-cutover write path is not idempotent.** It is dormant while
  V2 is live and exists for rollback.

One behaviour worth not "fixing" by accident: café cost of goods sold is costed
against `state.openingInventory` rather than the running balance, so a mid-day
restock does not skew it. `tests/cafe-regression.e2e.js` pins that.

## Sozlamalar

Five sections, one open at a time, navigated by a horizontally scrollable
button row:

| Section | Contents |
|---|---|
| 💱 Kurslar | Year + month selectors, buy/sell inputs, validation, yearly overview marking months with no rate, confirmation before changing an existing rate |
| 🏢 Ijarachilar | Tenant list with per-month switches, add/edit form |
| 🧾 Rejali Chiqim | Planned expenses (projection only) |
| 📨 Telegram | Status, credentials, connection/test/webhook actions |
| 🗄️ Tizim | Backup status and manual backup, migration status and the staged migration controls, pending and failed jobs with retry, audit history, schema version, last successful server operation |

The admin key is typed once in the Telegram section and reused by the System
and Data actions. It is never stored.

`buildSystemStatus_` returns counts, timestamps and event names only — never a
snapshot payload, a transaction amount or a message body.

The migration controls dim once the cutover succeeds, leaving the rollback
available.

### Mobile

`tests/omad-settings.e2e.js` asserts that no control in any section sticks out
past its own card at **320 / 375 / 414 / 768 / 1280 px**, that every control is
visible and enabled at 320px, that numeric fields keep `inputmode`, and that
secret fields stay `type="password"`.

When adding a control, remember that `flex-1` items default to
`min-width: auto`: a flex row of inputs plus a button refuses to shrink and
pushes the button off-screen on a narrow phone. Use a grid with `min-w-0`, as
the exchange-rate row now does.

## Monetary input

Amount fields format as you type: `15000` → `15 000`, `12500000` →
`12 500 000`. Values are stored as clean numbers with no spaces.

They stay `type="text"` with `inputmode="decimal"`. A `type="number"` field
rejects the grouping spaces outright, and `inputmode` is what actually raises
the numeric keypad on a phone — so this is the combination that gives both
formatting and a usable mobile keyboard.

`cleanMoneyString` handles the comma ambiguity — a comma groups thousands in
`12,500,000` and separates decimals in `1234,56` — with the rule that **the
last separator is the decimal point only when it is followed by one or two
digits**, or nothing at all (a decimal being typed). Everything else groups.

The caret is restored by digit position rather than by raw offset, so inserting
a separator does not shove the cursor left on every third digit.

Fields are listed once in `MONEY_FIELD_IDS`; adding a new amount field means
adding its id there.

## Testing

```
npm run build            # regenerate script.gs from apps-script/
npm run build:check      # fail if the bundle is stale
npm run lint             # syntax, duplicates, secrets, bundle freshness
npm test                 # unit, calculation, migration, ledger & security
npm run test:e2e         # Chromium browser flows
npm run scan:secrets     # working tree
npm run scan:secrets:history  # every committed blob
```

CI runs all of these on every branch and pull request. On `main`, and only
there, a green run is followed by an automatic deployment to the live Apps
Script project — see [DEPLOYMENT.md](DEPLOYMENT.md).

`tests/gas-harness.js` loads `script.gs` into a Node VM with
`SpreadsheetApp`, `PropertiesService`, `CacheService`, `LockService`,
`UrlFetchApp`, `Utilities`, `Session`, `ContentService` and `HtmlService`
mocked, so backend logic is unit-testable outside Apps Script.
