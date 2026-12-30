# App Brief — MyBizManager

**The single orientation document for this repository.** Read it before you
change anything; update it when your change makes part of it untrue.

Everything here was verified against the code and configuration in this
repository, not copied from the older design documents. Where an older document
disagrees, this one is right — see [Documentation map](#documentation-map).

---

## 0. Permanent rule for every AI coding agent

**This brief is a living document and must stay synchronised with the real
application.** It is part of the work, not documentation housekeeping.

**Before making a change**

1. Read the sections of this brief that touch the area you are about to change.
2. Verify those claims against the current code. This brief can drift; the code
   is the source of truth. If you find a discrepancy, fix the brief as part of
   your task even when the discrepancy is unrelated to your change.

**After completing any meaningful change** — a feature, a bug fix, a removal, a
behavioural adjustment, a new or changed integration, a workflow change, a new
business rule or exception, a changed permission, a changed background job:

3. Re-read this brief.
4. If your work changed anything described here, update that part in the **same
   task and the same commit** as the change.
5. If your work introduced a new important behaviour, rule, dependency,
   integration, exception or decision, add it in the right section.
6. If something described here was removed or is no longer true, correct or
   delete it.

**A task is not complete while this brief says one thing and the application
does another.**

Keep it accurate, useful and reasonably concise. Do **not** add minor
implementation detail — function-level notes, refactor narratives, changelog
entries. This brief exists to stop an agent misunderstanding the system; detail
that does not serve that belongs in code comments or in `docs/`.

---

## 1. App purpose

MyBizManager runs the day-to-day operations of one small Uzbek business. It
covers three areas that share one backend, one database and one Telegram bot.
The database is a Google Sheet or a Supabase Postgres database — one or the
other, never both (see [§7](#7-data-other-features-depend-on)):

| Area | Business problem |
|---|---|
| **Omad** (Omad-D) | Rent and cash accounting for a commercial property: what each tenant owes, what they paid, what the business spent, and the cash/bank balance. Money is tracked in **UZS and USD**, so exchange rates are part of the accounting, not a display concern. |
| **Café** | A café's point of sale and stock: sales, recipes, ingredient consumption, margins, daily close-out. |
| **Tasks** | Assigning, reminding about and proving completion of recurring and one-off work, through Telegram. |

The whole UI is in **Uzbek (Latin)**. User-facing strings you add must match.

## 2. Main users

There is effectively **one operator/owner** plus café staff. Access is
deliberately small and simple.

| User | How they use it |
|---|---|
| Owner / accountant | `omad_admin.html` — dashboard, entry, history, settings, migration and maintenance controls. The Telegram Mini App on a phone. The `/yangi` bot conversation. |
| Café admin | `cafe_admin.html` — inventory, recipes, categories, café settings. |
| Café seller | `cafe_pos.html` — ring up sales, void, close the day. |
| Task participants | A Telegram **group**: they receive task cards and press ✅ / send a proof photo. They never touch the web apps. |

## 3. Shape of the system

```
Cloudflare Pages (static HTML/JS)       Supabase Edge function `api`        Google Sheets — or — Supabase
  login.html                              (us-east-1, next to the data)       (OMAD_STORAGE picks one;
  omad_admin.html + assets/omad/*   ──▶   the same backend (script.gs),  ──▶    same tables either way)
  cafe_admin.html, cafe_pos.html          answering what app_properties          System_Config
  tasks.html + assets/tasks/*             allows; forwarding the rest            Omad_Transactions_V2
  mini.html + assets/mini/*                        │                             Omad_Transactions (legacy)
  assets/backend.js (Edge first,                   ▼                             Cafe_Sales, Cafe_Kun_Yakuni
    Apps Script when it is not there) ──▶  Google Apps Script web app      ──▶   Tasks, Task_Occurrences
  assets/session.js  (session/transport)    doPost (everything)                  Omad_Job_Queue, backups, logs
  assets/ui.js, assets/css/app.css,         doGet  (inert banner)                app_properties, app_lease,
  assets/icons/lucide.svg                   appDoc_() opens the store            app_cache (shared state)
                                                   ▲
                          Telegram Bot API ────────┘  (webhook → Apps Script, or → Edge; outbound sends)
                          pg_cron (in the database) → Edge: the 5-minute job, the nightly Drive copy
```

- **The backend runs in two places, as one program.** The Supabase Edge
  function `api` (`supabase/functions/api/`) runs `script.gs` itself —
  generated into `runtime.js` byte for byte, behind stand-ins for the Apps
  Script services (`lib/gas-shims.js`) and a replay executor that turns the
  backend's synchronous `UrlFetchApp` calls into real asynchronous ones
  (`lib/executor.js`). Nothing is translated or rewritten, so every business
  rule is the same code in both runtimes. **What the Edge function answers
  itself is decided by rows in `app_properties`** (`lib/routing.js`): nothing
  until `__PROPERTIES_READY` exists (written last by
  `move_properties_to_database`), then the actions named in
  `EDGE_NATIVE_ACTIONS` (`*` for every web action, action names, `telegram`,
  `jobs` — `*` never includes the last two, each is switched by name); everything
  else, and always the actions that need Apps Script itself (`APPS_SCRIPT_ONLY`:
  the store moves, the ledger migration, the health check, the Drive copy), it
  forwards to Apps Script at `EDGE_APPS_SCRIPT_URL` unchanged. Switching a
  group of actions over, or back, is editing one row.
- **The browser asks the Edge function first** (`assets/backend.js`, loaded
  by every page): it falls back to Apps Script when the function cannot be
  reached or the platform answers instead of it (an error status without the
  `X-MBM-Runtime` header), and then uses Apps Script on that device for five
  minutes. A request is repeated only when repeating it cannot do anything
  twice — a read, or a write with a `requestId` — and any other write goes to
  the Edge function only after it has answered on that tab.

- **`assets/session.js` is loaded first by every web page,** then
  `assets/backend.js` (the transport: which server to ask). The session file
  owns what being signed in means, what a failed request means, and the
  per-screen snapshot.
  Four screens behaving differently about any of those is what caused the café
  incident.
- **`assets/css/app.css` is generated and committed.** The pages used to load
  the Tailwind Play CDN, which compiles the stylesheet in the browser on every
  load. `npm run build:css` regenerates it; Cloudflare Pages has no build step,
  which is why the output is in the repository.
- **Every screen is drawn with one design system** (since 2026-11). Its
  components are the `.ui-*` classes in `assets/css/tailwind.src.css` —
  cards, buttons, inputs, badges, alerts, KPI tiles, lists, segmented
  controls, modals that are bottom sheets on a phone, and the navigation. The
  icons are Lucide, served as one committed sprite (`assets/icons/lucide.svg`,
  `npm run build:icons`) and drawn with
  `<svg class="ui-icon"><use href="assets/icons/lucide.svg#name">` or
  `uiIcon('name')` from `assets/ui.js`; an icon chosen at run time is declared
  in a `// ui-icons: a b c` comment so the sprite builder sees it. There is no
  icon font and no third-party stylesheet or font. The navigation is one set
  of buttons that is a bottom bar (Omad, Tasks) or a scrolling strip (Café
  admin) on a phone and a sidebar from 1024px. The Mini App keeps Telegram's
  own theme variables and safe areas and only borrows the icons and the
  component shapes.

- **The store is chosen per request by the `OMAD_STORAGE` Script Property**
  (`sheets`, the default, or `supabase`). Every module reads and writes through
  `appDoc_()`, which hands back either the spreadsheet or
  `24_supabase_store.gs`'s stand-in for it: the same `getSheetByName` /
  `getRange` / `appendRow` surface over Postgres tables. So the business code
  is identical on both stores, and the whole test suite runs on both.
- **Backend source of truth is `apps-script/*.gs`.** They share one global
  scope and are concatenated in filename order.
- **`script.gs` is generated.** Never hand-edit it. Run `npm run build` after
  any `apps-script/` change and commit the result; `npm run build:check` fails
  CI on a stale bundle.
- **`apps-script/*.gs` is ES5 only** — `var`, no arrow functions, no
  `let`/`const`, no template literals. Private helpers end with `_`. Frontend
  code under `assets/**` and the HTML pages are modern JS.
- Frontend pages are **classic scripts in load order sharing one global
  scope** — no bundler, no modules, no framework. A static-analysis test fails
  the build if any page defines the same function twice.
- The Apps Script **manifest (`appsscript.json`) is deliberately not in the
  repository**; the deploy pulls the live project's own copy.

### Backend modules

| Module | Contents |
|---|---|
| `01_shared_utils.gs` | JSON/HTML/date helpers, `getConfig`/`setConfig`, the per-request config memo |
| `01a_periods.gs` | Canonical `YYYY-MM` periods, Uzbek labels, legacy period resolution |
| `01c_cache.gs` | Revision counters and the read-only summary cache |
| `01d_read_model.gs` | The materialised Omad summary: build, verify, rebuild |
| `02_validation.gs` | Rate limiting, length limits, input validators |
| `02a_auth.gs` | Users, password hashes, session tokens, roles, login throttling |
| `03_settings.gs` | Script Properties, secrets, `checkAdminKey_`, Telegram settings actions |
| `04_audit_history.gs` | Backups, transaction archive, audit and debug logs |
| `05_exchange_rates.gs` | Rate normalisation, `toUZS_`, balances |
| `05a_calculations.gs` | Every monetary rule (mirrored by `assets/omad/02b-calc.js`) |
| `06_tenants.gs` | Tenants and effective-dated rent |
| `07_planned_expenses.gs` | Planned (template) expenses and recurrence |
| `08_omad_transactions.gs` | Legacy sheet read/normalise/append/rewrite; `safeSaveOmad_` |
| `08a_tenant_paid.gs` | The tenant-paid-on-our-behalf pair |
| `09_telegram_service.gs` | Telegram API calls and the `/yangi` conversation |
| `10_retry_queue.gs` | `Omad_Job_Queue` worker |
| `11_report_jobs.gs` | Server-composed business reports |
| `12_cafe.gs` | Café catalogue, pricing, sales, voids, close-day |
| `12a_cafe_catalogue.gs` | Recipe costing, catalogue revision, health warnings, stock movements |
| `12b_cafe_write_performance.gs` | Narrow café sale / stock-movement retry lookup and the recent-movements tail read, without changing stock or idempotency rules |
| `13_migration.gs` | Legacy→V2 migration: preview / apply / verify / cutover / rollback |
| `14_ledger.gs` | Append-only ledger: create / correct / cancel / read / audit |
| `14a_ledger_write_performance.gs` | Fast ledger request / transaction-id lookup, ID allocation and atomic multi-line entry creation |
| `14b_ledger_bulk.gs` | Bulk entry: many independent business actions in one submission |
| `15_system_status.gs` | Safe diagnostics for the Sozlamalar → Tizim panel |
| `15a_maintenance.gs` | Operator repairs (dates, debug-log secrets, webhook rotation) |
| `16_tasks_recurrence.gs` | Pure Asia/Tashkent time + recurrence engine |
| `17_tasks_store.gs` | `Tasks` / `Task_Occurrences` sheets, occurrences, view model |
| `18_tasks_service.gs` | Task Telegram namespace (`t_done:`, photo proof, cards) |
| `19_tasks_scheduler.gs` | Scheduler, task queue jobs, edit reconciliation, web API |
| `19a_tasks_wizard.gs` | The `📋 Vazifa` branch of `/yangi` |
| `19b_tasks_write_performance.gs` | Single-row task/occurrence lookup, and the on-demand `settle_tasks` / `mini_settle_tasks` schedule scan |
| `20_api.gs` | `doPost` / `doGet` routing and the auth gates only |
| `20a_write_performance_api.gs` | Batch-ledger API extension with rollout-safe fallback semantics |
| `21_miniapp_auth.gs` | Mini App `initData` signature verification |
| `22_miniapp_api.gs` | Mini App summaries and write actions |
| `23_health.gs` | Mini App configuration via Bot API, and the system health check |
| `24_supabase_store.gs` | `appDoc_()` and the store switch; the Supabase stand-in for the spreadsheet (sheet → table mapping, value conversion, paging) |
| `25_supabase_import.gs` | The move from Sheets: preview / copy + verify + switch / verify / rollback |
| `26_property_store.gs` | Where the settings live: move Script Properties into `app_properties` (verified, ready marker last) and back; the Edge function's own `EDGE_*` rows stay in the database; `edgeServesGroup_` |
| `27_database_backup.gs` | The nightly copy of the business tables into Google Sheets files in Drive (7 weekday + 12 monthly slots), and its health check |
| `28_voice_entry.gs` | Voice entry: a dictated note becomes a **draft**. A recording (web microphone, Telegram voice message) goes speech-to-text (Gemini) → entries (Claude API) and needs both keys; typed text skips Gemini, goes straight to the Claude API and needs only that key. The draft is checked against the tenant list and the ledger validators, annotated with what the ledger already says (the tenant's debt for the month, a look-alike row) and shown as a confirmation card; the two API keys as settings; the Telegram card, its buttons, the object picker and corrections replied to a card. Writes only through `createTransactionBulk_`, only on confirmation |

The Edge function (`supabase/functions/api/`, TypeScript/modern JS, not ES5):
`index.ts` (HTTP, CORS, forwarding, the cron jobs, `?probe=1`),
`lib/routing.js` (who answers), `lib/executor.js` (the replay executor),
`lib/gas-shims.js` (the Apps Script services), `lib/zoned-date.js` (Tashkent
`Date`), `lib/sha256.js` (synchronous HMAC); `runtime.js` is generated by
`npm run build` and not committed. `scripts/edge-runtime.js` builds it;
`scripts/edge-deploy.js` deploys it from CI.

## 4. Main features and workflows

### Omad (rent & cash accounting)
- **Dashboard** — period income/expense/net, all-time cash/bank/total, tenant
  debt, plan-vs-actual, and a short recent-activity list. It downloads **no
  transaction history**: the figures come from the read model (see
  [§9](#9-automatic-and-background-behaviour)) and switching months repaints
  from them without a round trip.
- **Entry (`Yangi`)** — a cart of lines (amount + currency + method) saved as
  one business action. Three shapes: ordinary income, ordinary expense, and the
  **tenant-paid expense pair**. A new multi-line ledger entry is committed by
  one batch action and one ledger write; the single-row API remains the safe
  rollout fallback and the edit/correction path.
- **Ommaviy kiritish** — one submission, many *independent* business actions:
  tenants' rent, expenses against a tenant, expenses out of the general cash and
  bank buckets, and tenant-paid pairs, mixed freely, each row carrying **its own
  month**. Pre-filled from the rent schedule the app already holds, or from last
  month's entries. Present on `/omad` (a fifth tab) and in the Mini App (a sheet
  on the Omad tab). This is the axis `Yangi` does not cover: `Yangi` is one
  business action with several amounts, this is several business actions.
- **History (`Tarix`)** — entries grouped by `Entry_Group_ID`, editable and
  cancellable **as a group**. Fetched a page of 40 business actions at a time
  (`get_omad_history`) when the tab is opened, never with the dashboard. A page
  always carries *every* row of each group on it, so an edit and a cancellation
  still see the whole business action.
- **Ovoz bilan** (the button on Yangi and Ommaviy) — dictate a transaction, or
  several, in Uzbek, Russian or both mixed: «Alisherdan noyabr uchun besh yuz
  dollar ijara oldim». The page records with the browser's microphone (or takes
  typed text), the backend answers with a draft, and the dialog shows it as a
  card: what was heard, and for each payment its type, object, amount, currency,
  method, month and comment. **Nothing is saved until "Tasdiqlash va saqlash"
  is pressed.** A draft with a problem (a tenant that is not on the list, an
  amount that could not be made out) cannot be confirmed; "Tahrirlash" moves it
  into the Ommaviy grid — with no object chosen for a row whose tenant was not
  recognised — where it is finished by hand. Under an entry the card also says
  what the ledger already holds: for a tenant's payment, the month's debt
  before and after it ("Noyabr 2026 qarzi: … → to'lovdan keyin …"), and for any
  entry a row that looks like the same payment ("Shunga o'xshash yozuv bor:
  …") — information to read, never a reason the button is off. A tap beside the dialog closes it
  only while it is idle: a recording, a request on its way and a draft waiting
  for confirmation are closed by the ✕ button alone. After a save whose answer
  was lost, neither a refusal of the retry nor the ✕ button is taken to mean
  "not saved": the page asks the ledger (`check_voice_save`) first, and says
  "allaqachon saqlangan" when the rows are there. "Not there" is final: the
  server voids that request id as it answers, so the lost attempt is refused
  if it arrives later, and the next press is a submission of its own. A
  recording started while the one before it is still being read is the one
  answered; the earlier one is dropped. In the settings card, a model name
  typed while a save is on its way is kept, not replaced by the saved one, and
  saves go one at a time (the button waits for the answer, the fields stay
  editable), so an older answer cannot put back a superseded model. A
  recording made while only the Claude key is in is answered by naming the
  missing Gemini key and saying a typed note works meanwhile; with no Claude
  key the dialog says voice entry is not set up. Both offer the way to the
  settings card. The same flow exists in the bot (below). Rules: [§11.22](#11-decisions-that-must-be-preserved).
- **Sozlamalar** — five sections: 💱 Kurslar (rates), 🏢 Ijarachilar (tenants),
  🧾 Rejali Chiqim (planned expenses), 📨 Telegram (and the "Ovozli kiritish (AI)"
  card: the two API keys, the two model names, the Gemini model a recording
  goes to first and when the models were last checked, "Tekshirish"), 🗄️ Tizim (backups,
  migration, job queue, health, Mini App setup, data repairs).

### Café
- **POS** sends *which items and how many*; the server prices, costs, checks
  stock, moves stock and writes the sale — see [§6](#6-important-business-rules).
  Sotish does not wait for it: the sale leaves through an outbox on the device
  (§12), and the day's figures move when the server confirms.
- **Void** restores stock from the stored receipt. On Supabase the receipt row
  is stamped `voided_at` and hidden rather than deleted.
- **Close day** totals revenue and profit from recorded sales and accepts only
  the operator's **counted** stock level.
- **Admin** edits inventory, recipes, categories and the daily target, moves
  stock for reasons that are not sales (spoilage / waste / internal use /
  correction), and reads the warning layer: broken or duplicated recipes,
  low stock, and prices that look wrong.

### Tasks (`/tasks` and Telegram)
- Task types: `once`, `routine` (daily / weekdays / weekly interval / monthly
  day-or-last / custom N-day), `goal` (ordered steps).
- Occurrence statuses: `Open | WaitingProof | Completed | Cancelled | Skipped`.
  **`Overdue` is derived on read, never stored.**
- The Telegram group receives a card per occurrence with a ✅ button; a
  photo-proof task is *claimed* by pressing, then completed only by a photo
  replying to the prompt from the claimant.
- **A photo-proof occurrence reaches `Completed` only through a valid group
  photo, on every path.** The rule lives in `completeTaskOccurrence_`, the one
  function every completion funnels through, so no client can forget it. A
  caller that can name a person (the Mini App, a group card) starts the claim; a
  caller that cannot (the `/tasks` board, which sends no identity) is refused,
  because there is nobody to ask for the photo. Neither board offers a
  completion it cannot deliver.
- Board tabs: Bugun | Vazifalar | Muntazam | Maqsadlar | Tarix.

### Telegram bot (`/yangi`, private chat only)
Guided entry of an income/expense transaction, or — via the **📋 Vazifa**
button — creation of a task. Wizard callbacks use the `bot_vz` prefix.

**A voice message is a dictated transaction** (`28_voice_entry.gs`). The bot
answers "🎙 Ovoz qabul qilindi, aniqlanmoqda…", downloads the file, has it
transcribed and read, and replaces that message with a confirmation card: the
words it heard, each payment's fields, and two buttons — **✅ Tasdiqlash** and
**❌ Bekor qilish** (callbacks `bot_ov_ok:<draft>` / `bot_ov_no:<draft>`).
Only "Tasdiqlash" writes, through `createTransactionBulk_`, after which the
card becomes "✅ Saqlandi" and each entry's ordinary report is queued for the
group (a report that could not be queued is said on the card, not promised).
Each entry also shows the tenant's debt for the month before and after it and
a look-alike row already in the ledger, as on the web; a saved card drops
both, since neither is true any more.

**A card is fixed on the card.** A draft with a problem is a "✏️ Tuzatish
kerak" card with no "Tasdiqlash" button and is stored all the same. When the
problem is whose payment it is, the card offers the tenants of that entry's
month (begun by then, not ended before it) as buttons (`bot_ov_t:<draft>:<n>`; for an expense, the general money
its method names first), and a press rebuilds the entry with that object
through every check a new note gets. Any card, confirmable or not, is corrected by
**replying to it**, typed or spoken: "summa 600 dollar", "bu oktyabr uchun".
The reader is asked again with the note and every correction so far, as of
the day the note was first read (`asOf`, kept with the draft: an amount fixed
after midnight on the 1st does not move a payment into the new month), the
corrected card arrives as a new message and the old one says "↪️ Tuzatildi".
A pick or a correction makes a new draft id (so a new request id), and is
dropped when the old card was confirmed or cancelled meanwhile: that press
stands. At most five corrections per card (`VOICE_MAX_CORRECTIONS`), each at
most 1 000 characters; a reply is a correction only while its card is known
(`vcard_<chat>_<message>`), and a command is never one. A draft that cannot be
fixed on its card (more than ten payments, or too long for one message) is
still shown without buttons and never stored (and when even that card would
be over Telegram's limit, a short "Xabar juda uzun" is sent instead). **The card shows everything its button saves:** when the entries do not
all fit whole in one Telegram message the draft is refused ("Xabar juda uzun")
rather than offered; only the words that were heard may be shortened on a
card, and no card is ever cut as finished text, which could end inside a tag
and leave the owner with no card at all. The two buttons are decided under the
script lock (`voiceClaimDraft_`), so pressed together they cannot both act:
"Bekor qilish" during a confirmation that is writing cancels nothing and says
so, and a press on a card that already says "Saqlandi" does nothing. The
claim a confirmation makes (`saving`, with `savingBy`) is given back only by
the confirmation that made it: a second press let through beside it, if
refused, leaves it standing. A refusal is not trusted to mean "not saved" when
an earlier attempt may have written: the ledger is asked, and rows already
there turn the card into "Saqlandi" ("Avvalgi urinishda saqlangan"). A card
whose draft has left the cache asks the ledger (`voiceDraftWasSaved_` looks
for the draft's request id): rows there make it "already saved, do not send
again"; no rows make it "nothing was saved and nothing will be: use a newer
card of this note if one came, otherwise send it again if needed" (a pick or a
correction may have replaced it with a card whose delivery only looked
failed), because the lookup and a void of the request id are one step
under the lock (`voiceSettleExpired_`), so a confirmation still on its way is
refused when it reaches the ledger. A lookup that fails says neither: the
card keeps its buttons and asks for another press in a minute, never for a
resend. "Bekor qilish" first asks the ledger too (a confirmation let through
beside a refused one can have written while the draft still read "pending":
then the card shows it saved), and otherwise voids the request id the same
way, so a confirmation let through before the cancel cannot write after the
card says "Bekor qilindi"; the void comes before the draft is dropped, so a
cancel whose void cannot be made (a full record) changes nothing, and any
press that cannot be decided says to press again in a minute with the card
left as it was. A draft that a correction or a picked object
replaces is voided as it is replaced (`voiceSwapDraft_`), once the ledger
holds none of its rows, so the old entries and the corrected ones can never
both be saved; a confirmation let through beside the claim-holder says nothing
on the card when it is refused, the holder's outcome being the card's; a press
after a save whose answer was lost, and a redraw of a saved card whose first
press was cut short, show "Avvalgi urinishda saqlangan" and do not promise the
group report. A reply to a card whose draft is gone, and a tap on a pick button
whose draft is gone, change nothing and do not say to send the note again (the
card may have been replaced by one that was saved). A pick points its card at
the new draft inside the swap (`vcard_`), so a late "Tasdiqlash" or "Bekor
qilish" of the draft it replaced leaves the card as it is too, while that
pointer lives: it has the draft's six-hour lifetime, and a press whose pointer
has run out is settled as an expired card (a decision: otherwise no expired
card could be settled).
A voice message whose "heard once" mark cannot be read or taken is not
processed: nothing paid is started, and the owner is told the message could
not be checked, that an earlier card for it may exist, and to look at that
card and Tarix before sending it again. (A manual resend is a new message;
Telegram's own redelivery of the same update is heard once.) A line a later state adds above the
entries ("Saqlanmadi: …") is held to 300 characters as sent, escaping
included, so a card with a button never shows a shortened comment. Once the Claude API key is
configured, a **typed** message of two
or more words (not a command, and only while no `/yangi` step is waiting for an
answer) takes the same road without the speech step; before that, such text is
ignored as it always was. A voice message (or a spoken correction) that arrives
while only the Claude key is in is answered by naming the missing Gemini key and
saying a typed note works meanwhile, not by "hali sozlanmagan", which is kept
for a missing Claude key (`voiceNotReadyMessage_`). Voice entry never touches the `/yangi` session.
`Telegram_Debug_Log` keeps a command as typed and any other message text only
as its length (`telegramLoggableText_`): free text is an amount, a comment or a
whole dictated note, and the log is not a second, unconfirmed copy of the books.

### Telegram Mini App (`/mini`)
Phone-first, three tabs: 💰 Omad (figures, tenant debt, recent entries, and the
three entry forms), ☕ Kafe (monitoring only), ✅ Vazifalar. Rates, tenant
schedules, planned expenses, migration and maintenance are **deliberately not**
in the Mini App.

The Tasks tab is at **functional parity** with `/tasks`, phone-shaped rather
than reduced: all three types, the photo rule, a one-time deadline date and
time, every recurrence mode the engine supports (with its interval, start date,
optional end date and due time), goals with their steps and per-step photo
overrides, reminder times and the daily-repeat choice, pause/resume, cancel,
skip, reopen, and a recent-completed history. It reaches all of it through
`runTaskAction_` — the same engine the board and the bot use — and implements no
task logic of its own. `tests/miniapp-tasks-parity.e2e.js` drives the real UI
and asserts the persisted rows, because a backend test cannot tell a capability
the API has from one the screen exposes.

## 5. Permissions and access rules

There are **three** ways to be authorized, and every action belongs to one of
them.

| Gate | Proves | Used by |
|---|---|---|
| **Session token** — signed by `OMAD_SESSION_SECRET`, minted by `login`, carries the username, the role and an expiry | you signed in as this person, in this role | every web-app action: `omad_admin.html`, `cafe_admin.html`, `cafe_pos.html`, `tasks.html` |
| **Telegram `initData`** — HMAC verified against the bot token | Telegram signed this **and** you are `TELEGRAM_AUTHORIZED_USER_ID` | the Mini App (`mini_*` actions) |
| **Webhook secret (`?wh=`) + authorized user id** | Telegram delivered this update | the bot |

`OMAD_ADMIN_KEY` survives as an **internal break-glass credential**. It is
accepted as `omad_admin` wherever a session would be, so maintenance and
migration still work against a project whose user store is not set up. No
normal user needs to know it, no page asks for it, and no browser stores it.

**Sign-in fails closed when the settings cannot be read.** Once the settings
are in the database, `OMAD_USERS`, `OMAD_SESSION_SECRET` and
`TELEGRAM_WEBHOOK_SECRET` are never answered from Apps Script's Script
Properties copy (which can be older than the database) and never read as
"not set" while the database is unreachable: the sign-in, the session and the
webhook are refused instead, no first-run session opens, and no secret is
made anew. `OMAD_ADMIN_KEY` keeps its fallback to the copy, which nothing in
the application changes (`AUTH_PROPERTY_KEYS`, `03_settings.gs`).

### The three web roles are enforced on the server

| Role | May do |
|---|---|
| `omad_admin` | everything: the ledger, tenants, rates, planned expenses, settings, migration, maintenance, health, the task board, and both halves of the café |
| `cafe_admin` | read the café; edit inventory, recipes, categories and café settings |
| `cafe_seller` | read the café; ring up a sale, void one, close the day |

The role lists live in one place, `AUTH_ROLES_*` in `20_api.gs`, and every gate
names one. **Editing `localStorage` or opening another URL changes nothing** —
the role is inside a signed token the browser cannot forge, and the refusal
happens on the server. A refusal for the wrong role answers `code: "forbidden"`
and `authExpired: false`, which is deliberately *not* the shape that signs a
client out.

**A read's scope is derived from the role, never taken from the request.**
`get_cafe_data` admits all three roles, because the till needs the catalogue —
so its `scope` field is a *hint about which screen is asking*, not a permission.
`scope: "admin"` is refused for a seller (the manager's dashboard is revenue and
profit per period, stock movements with their costs, and the close-day
reports), and a request naming **no** scope gets the till's payload rather than
`readCafeState_`, which is every sale ever made with its profit attached. A
manager naming no scope still gets the whole state, so nothing that already
works had to change.

### Sessions

- Format `v1.<username>.<role>.<expiry>.<pwv>.<nonce>.<signature>`, signed with
  HMAC-SHA256. Stateless, so losing the cache or restarting the project cannot
  sign anybody out.
- **30 days.** Long enough that nobody is asked to sign in repeatedly.
- The stored record still decides: a changed password bumps `pwv` and every
  token carrying the old one stops working on the next request. That is the
  revocation mechanism, and it is what a password change is expected to do.
- Passwords are stored in `OMAD_USERS` as a per-user salt plus 200 chained
  HMAC-SHA256 rounds. **No password, and nothing replayable derived from one,
  is ever sent to a browser or committed.**

### Throttling

Three buckets, deliberately not one, and **a successful request never touches
any of them**:

| Bucket | Limit | Filled by |
|---|---|---|
| `login_u_<username>` | 8/min | failed logins for that one account |
| `login_all` | 100/min | all failed logins |
| `auth_fail` / `auth_key` | 10/min | a forged token, a wrong admin key, no credential at all |
| `user_<username>` | 120/min | that signed-in user's own requests |

A fifth bucket is the one exception to "a successful request never touches
them": **`voice`, 20/min**. It counts *admitted* requests, not successful or
paid ones: every voice-entry parse, settings save and key test from the web,
and every voice message or typed note in the bot, once it is past the checks
that cost nothing. A settings save is counted though it calls no provider, and
a parse that then fails is counted too; a bot message refused for missing keys
or for an oversized recording is not. The reason for the bucket is that most
of these end in a paid call to an outside API, so they are counted *because*
they go ahead — after the gate, so a stranger cannot spend the allowance.

This is the fix for the café incident. One shared bucket meant a stranger
guessing keys — or a second tab — could throttle the till, and the 40/min
hotfix that relieved the till also gave a guesser four times as many attempts.
The key comparison still happens **after** its own rate limit, so the endpoint
still cannot be used to guess it.

Rules that must not be weakened:

- **`doGet` is inert.** It reads nothing and answers every request with one
  sentence. A GET puts parameters in the URL, which is the one place a
  credential must never be. `tests/anonymous-access.test.js` is the regression
  inventory and the health check probes the live router.
- `mini_*` actions are routed **first** in `doPost`, so one can never fall
  through into a handler with a different gate. **Any action name starting with
  `mini_` is Mini-App-gated** — do not name a new admin action `mini_…`.
- **Neither the admin key nor a web session is accepted by the Mini App**, and
  the Mini App is never given one.
- Mini App task mutations **strip** attribution fields (`completedById`,
  `completedBy`, `completedByName`, `completedSource`, `createdBy`,
  `proofAwaitingUserId`) from the payload and rewrite them from the verified
  signature. Stripped rather than overwritten, so a new attribution field cannot
  become spoofable just by being forwarded.
- `/yangi` runs **only in a private chat with the authorized user**. The
  reporting group never accepts entry. A voice message, a typed note and the
  buttons under a voice-entry card pass the same two checks, and the card's
  draft is stored under the id of the person who dictated it, so nobody else's
  press can find it.
- **The voice actions are `omad_admin` only** (`voice_parse_entry`,
  `get_voice_settings`, `save_voice_settings`, `test_voice_settings`,
  `check_voice_save`). The
  Mini App has none of them: there the phone's own voice message to the bot is
  the way.

### Setting a password

`omad_admin` sets and resets every account from **Sozlamalar → 🗄️ Tizim →
Foydalanuvchilar**. Before any password exists, signing in as `omad_admin` with
the value of `OMAD_ADMIN_KEY` works once — that bootstrap answers
`bootstrap: true`, the login page says so, and it stops working the moment the
owner's own password is set. `setUserPassword(username, password, role)` in the
Apps Script editor does the same thing without a browser.

## 6. Important business rules

**Money**

- **Every UZS figure the business acts on uses the `sell` rate — including
  projections.** The `buy` rate is recorded for history and used in no
  calculation. Mixing them made tenant debt wrong by the spread.
- A **ledger row freezes** `Rate_Buy`, `Rate_Sell`, `Rate_Used` and
  `Amount_UZS` at write time; every consumer reads `Amount_UZS`. Changing a rate
  therefore cannot move a historical figure. Legacy rows have no frozen value
  and are still converted live.
- Income / expense / net are scoped to the selected period. **Cash, bank and
  total are always all-time** — money in the safe does not reset with the
  reporting month.
- `Cancelled`, `Corrected` and `Void` rows are excluded from every figure.
- `apps-script/05a_calculations.gs` and `assets/omad/02b-calc.js` are **two
  implementations of the same rules**, compared field-by-field by
  `tests/calc-parity.e2e.js`. **Never change one without the other.**

**Periods**

- Canonical period is `YYYY-MM`. Uzbek labels (`Yanvar 2026`) are produced for
  display and never stored.
- Legacy month-name rows are resolved in a fixed order (exact period → month
  name agreeing with the date → December/January adjacency → conflict → date
  only → configured fallback year → unresolved). Two-digit years, impossible
  days and `29/02` in a non-leap year are **rejected, never guessed**.

**Tenants**

- Rent is **effective-dated**. Resolution order, highest first: inactive or
  outside `startPeriod`/`endPeriod` → 0; legacy `disabledMonths` → 0;
  `noRentPeriods` → 0; `exceptions` → that amount; latest applicable
  `rentChanges`; `defaultRent`.
- **Tenants are never deleted** — their payment history has to keep resolving.
  Deactivating or setting an end period is what "removing" means.

**Planned expenses** are a *plan*, never money that moved. Projection and actual
figures are reported side by side and **never summed** — a paid planned expense
appears in both, and adding them double-counts it. Intervals count from
`startPeriod`, so an expense starting in November falls due in February, May,
August — it keeps its own rhythm rather than snapping to calendar quarters.

**Tenant-paid expenses** (`tenant_paid_expense`) — a tenant settles one of our
bills and it comes off what they owe:

- Two rows (income against the tenant, expense against `Umumiy Naqd Puldan` /
  `Umumiy Bankdan` matching the method) written in **one** `setValues` call, so
  partial creation is unreachable.
- The expense is booked against the same method, so **cash and bank do not
  move**: the tenant's balance changes, ours does not. Both facts are still
  reported in period totals rather than netted away.
- The tenant must be a **real tenant** (not an expense bucket) and a **purpose
  is required** — it is what makes the expense half readable a year later.
- Created, reported, edited and cancelled **as a pair**, resolved by
  `Entry_Group_ID`.

**Bulk entry** (`create_transaction_bulk`, `mini_bulk_entry`) — several
business actions recorded in one submission:

- **Nothing is written unless everything validates.** Every entry goes through
  the same validator its single-entry equivalent uses — `validateTransactionInput_`
  or `validateTenantPaidInput_` — *before* the lock is taken. The first failure
  answers with an `entryIndex` and writes nothing.
- An ordinary entry's object must be a **configured tenant**, or, for an
  expense, one of the two general buckets. Both entry screens already offer
  exactly that set; a grid of fifty typed names is where a misspelling would
  otherwise credit a balance nobody owes.
- **One `Entry_Group_ID` per entry**, minted server-side. Each entry therefore
  gets its own Telegram card and can be corrected on its own a month later,
  exactly as if it had been entered alone. Nothing is written as one combined
  entry.
- **Rates are frozen per entry, on that entry's own period** — which is why
  `create_transaction_batch`'s single shared rate pair could not be reused: a
  tenant settling three months at once must use each month's rate.
- **One `appendLedgerRows_` for every row of every entry**, so a bulk cannot be
  half-created. A `tenant_paid` entry inside a bulk is built by the same
  `buildTenantPaidRows_` the single action calls, so the pair is identical.
- Idempotent on a **counted request id**, `<base>__b<count>_<index>` (with
  `_0`/`_1` for a pair's halves). The count binds the key to the submitted
  shape: a retry with a changed list is refused as `bulk_retry_conflict` rather
  than silently expanding or shrinking a financial submission. A partial prior
  attempt resumes only the entries that are missing.
- A voice entry's request id (`tgv_…`, `wv_…`) can be **voided**
  (`voidBulkRequest_`, set under the script lock only while none of its rows
  exist). The voids are one System_Config value, `Voice_Voided_Requests`
  (`{ request id: until }`, six hours each): in the store, not a cache that
  can evict early, so both runtimes read
  the same record under the same lock, and on Supabase the void goes out in the
  same fenced `mbm_apply` that releases the lock. `createTransactionBulk_`
  reads it inside its own lock and refuses a voided id as `bulk_request_void`.
  It is what keeps "nothing was saved" true after the owner has read it; other
  request ids are never looked up, and the key is outside the Omad_/Cafe_
  scopes, so a void invalidates no summary. The record holds at most 200 voids
  in force, and one is dropped only once it has run out: a full record refuses
  the next void, and whoever asked for it says "not known yet" (the web check
  answers an error, a Telegram card keeps its buttons), never "nothing was
  saved".
- At most **50 entries** (so at most 100 rows) in one submission.
- Both clients freeze the grid **before the first await** and lock every control
  behind it, so what was submitted is what was on screen when the button was
  pressed.

**Café — the server is authoritative**

- The POS sends only items and quantities. Price, cost, stock movement, totals,
  profit and close-day revenue are all computed server-side from the catalogue.
  An item the catalogue does not contain is refused; a sale the stock cannot
  cover is refused by name.
- `saveCafeSale_` runs entirely **under the script lock** (read-modify-write on
  stock), and is keyed by `requestId` — a retry or double tap answers
  `duplicate: true` and moves stock once. The till's outbox depends on exactly
  this: a sale keeps the id it was given when Sotish was pressed for every
  resend, and a receipt the till already counted is never counted again.
- **The day cannot be closed while the till holds an unsent sale.** Close-day
  totals what the server has recorded, so `closeDayIsSafe` refuses while
  anything is pending or refused in that cashier's outbox.
- A **void restores stock from the stored receipt**, never from an inventory the
  browser supplies; voiding twice is a no-op. **The financial void proceeds even
  when the stock cannot be put back** — an item deleted since the sale has
  nothing to restore on to — and in that case the answer says `stockRestored:
  false`, **names the unrestored lines with their frozen quantities**, and writes
  them to the audit and debug logs *before* the receipt row is deleted (on
  Supabase: hidden, never deleted), because the row is the only place the
  frozen consumption lives. A missing quantity is
  reported, never reconstructed. (`stockRestored` was previously derived from the
  *resolution* step, which on the frozen-snapshot path cannot fail, so it read
  `true` for every modern receipt whether or not anything went back.)
- A stored receipt has **two shapes**: `{ requestId, items: [...] }` since the
  café became server-authoritative, and a bare array before that. Every reader
  goes through `cafeReceiptItems_`, which resolves both. Handing the wrapper on
  as `items` is what made `sale.items.forEach(...)` throw on every modern
  receipt — and in the POS that threw inside the load, whose failure path then
  emptied the till.
- Inventory is written in exactly one place, `writeCafeInventory_`, which bumps
  `Cafe_Inventory_Rev`. The admin screen must quote the revision it loaded
  (`expectedRev`); a mismatch is refused. A **counted** stock level at close-day
  is deliberately *not* version-checked — a physical count is a measurement, not
  an edit of a stale copy — but it does leave a `recount` movement behind.
- **The catalogue has its own revision**, `Cafe_Catalogue_Rev`, bumped by every
  recipe, category and settings write and by nothing else. It is deliberately
  *not* the inventory counter: a sale bumps that one, and a busy till must never
  stop the manager editing a recipe. The check is opt-in — a caller that names
  `expectedCatalogueRev` is held to it exactly, and one that names none is an
  older client that could not quote it however strict the rule was.
- **A recipe's cost is derived, never sent.** `save_recipe` recomputes every
  ingredient line and the `baseCost` from the inventory as it is now, so a
  recipe cannot price a sale at one cost and the stock movement at another. An
  edit **keeps the recipe's id**, because sales reference recipes by id.
- **A recipe is retired, not deleted** (`active: false`). It leaves the POS
  menu and `resolveCafeSaleLines_` refuses it; every sale that already named it
  keeps its stored receipt and keeps counting.
- **Stock leaves for reasons that are not sales.** `adjust_cafe_stock` applies
  one movement under the script lock, keyed by `requestId`, and writes a row to
  `Cafe_Stock_Movements` saying which reason (`purchase`, `spoilage`, `waste`,
  `internal`, `correction`, `recount`) and why. A withdrawal larger than the
  shelf is refused — except `correction`, which is the admin saying the *count*
  was wrong. The retry check reads only the `Request_ID` column and then the one
  matching row, and a screen asking for recent movements is handed only the tail
  it will show — the whole history is never transferred to answer either.
- **Close-day refuses two accidents once each**, and neither is blocked: a
  second report for a day that already has one (`duplicate_close`) and a report
  for a day with no recorded sales (`empty_close`). Each is re-sent with
  `confirmDuplicate` / `confirmEmpty` when the operator says yes, so a genuine
  correction or a genuinely shut day still goes through — deliberately.

**Tasks**

- All scheduling and display use **Asia/Tashkent**, a fixed UTC+5 implemented
  with epoch-ms math in `16_tasks_recurrence.gs`. Never introduce
  `Utilities.formatDate` or host-local date maths into the task modules.
- **A task's type is immutable.** `save_task` refuses a type change.
- `Remind_Daily` means "every Tashkent day the occurrence stays open, and not
  one day more" — including past the deadline — stopping the moment it is
  completed, cancelled or skipped.
- **Reminders on a one-time task with no deadline are daily, and the engine
  decides that, not the form.** There is no deadline day to hang a single
  reminder on, so `remindDaily: false` there would mean reminders that never
  fire. `normalizeTaskInput_` forces it. The three clients that build the
  payload — the `/tasks` board, the Mini App and the `/yangi` wizard — all show
  the choice as locked, but none of them is what makes it true.
- **`reminderTimes` is a list of Asia/Tashkent `HH:mm` strings**, deduplicated
  and sorted on save. Several times a day is one card each: the sent-marker is
  `"<dateKey> <HH:mm>"`, so a scheduler pass that runs twice inside one slot
  cannot send twice. Nothing about the phone's or the browser's timezone enters
  it — both editors say so on the field.
- **Reminder times are the notification schedule, not an extra ping.** An
  occurrence with reminder times does not also send an immediate/midnight
  `Yangi vazifa`; its first due reminder is its first group card. If the task is
  created after an earlier reminder but another configured time was still ahead,
  the missed slot is consumed quietly and the later time is used. If it is
  created after all of today's reminder times, exactly the latest one is sent
  once as catch-up. Existing tasks keep the normal three-hour stale-reminder
  suppression after scheduler downtime. Occurrences with no reminder times keep
  the ordinary `Yangi vazifa` card.
- **An edit that does not mention a field leaves it alone.** Every client
  therefore sends explicitly what it *shows* and omits what it does not, so a
  value on screen can always be changed — including cleared — and one off screen
  is never rewritten by accident. `reminderTimes` is always sent explicitly,
  empty included: an absent list would make reminders impossible to switch off.
- **Reminder times, occurrence writes and the group card are also what
  `updateOccurrenceFields_` exists for.** A queued Telegram send persists only
  the fields it owns, merged on to a freshly re-read row, rather than writing
  back the snapshot it read before the round trip. Whole-row writes belong to
  callers that have just decided the whole state of an occurrence.
- **A monthly routine must name its day.** A missing `monthDay` reads as the 1st,
  and that default also runs on the read path, so it cannot be tightened without
  changing what stored rows mean. `normalizeTaskInput_` refuses a newly supplied
  `monthly` recurrence with no day instead, which is what stops a client creating
  a day-1 routine by not asking.
- **Pausing a routine stops everything**, including days already materialised;
  unseen future days are removed. Completed, skipped and already-announced days
  survive as history.
- A removed goal step keeps its row (flagged `Meta_JSON.removedStep`) and drops
  out of progress. A step's `id` is stable across edits, so a rename or a reorder
  keeps its occurrence, its proof and who completed it; a step's `photoRequired`
  is written **only** as a real override, because an explicit `false` is
  indistinguishable from "inherit the goal's rule".
- A step's `photoRequired` therefore has **three** states on the wire, and a
  client must be able to say all three: **absent** = "I am not talking about the
  photo rule" and the stored value is kept; **`null`** = clear the override, so
  the step inherits the goal again; **boolean** = override. `/tasks` sends its
  steps as bare title strings and relies on the first; the Mini App editor sends
  `null` for "Meros". Only `normalizeGoalSteps_(steps, true)` — the incoming-
  payload call — carries the `null` through; reading a stored row collapses it,
  because a stored step never holds one.
- **`reopen_occurrence` refuses a cancelled occurrence.** A cancellation is a
  decision, not unfinished work.
- On an edit, **an absent field means "leave alone"; an explicitly empty one
  clears**. `startKey` is the deliberate exception — a routine must begin
  somewhere, so a blank keeps the stored value.
- Task columns are **positional on read**: you may append a column to
  `TASKS_HEADER` / `TASK_OCC_HEADER`, never insert or reorder.

**Saving, everywhere**

Apps Script answers HTTP 200 for almost everything, including its own errors. A
save counts as successful only when the body parses **and** says
`status: "success"`. On anything else the client keeps the form, the cart and
the request id so the entry can be retried without duplicating. For a multi-line
Omad entry, that request id is also bound to the original **line count**; reusing
it with a larger or smaller cart is refused rather than silently changing a
financial request after an uncertain response. Counted per-line ids let a
partial frontend/backend rollout resume only the missing lines safely.

## 7. Data other features depend on

### Where the data lives

| `OMAD_STORAGE` | Store |
|---|---|
| `sheets` (or unset) | the Google Sheet `1Q9_v2Prus…v963CA` |
| `supabase` | the Supabase project `mybizmanager` (`ksdqoftlxrkpyylbbyoi`), at `SUPABASE_URL` with `SUPABASE_SECRET_KEY` |

Every sheet below is a table with the same columns in the same order
(`Omad_Transactions_V2` → `omad_transactions_v2`, `Cafe_Kun_Yakuni` →
`cafe_close_days`, …); the mapping is `SUPABASE_SHEETS` in
`24_supabase_store.gs`, the schema is `supabase/migrations/`. Each table has a
`seq` identity column: row N of the "sheet" is the Nth row by `seq`, which is
what sheet order always was.

- **Supabase mode fails closed.** Selected without its URL or key, every
  request errors (and Telegram still gets its 200). It never falls back to
  the spreadsheet: two stores both accepting money would never reconcile.
- **The database enforces what the code only promised.** The ledger refuses
  `DELETE`, `TRUNCATE` and any change except `status` (Active → Corrected /
  Cancelled / Void only), `updated_at`, `telegram_msg_id` and filling an
  empty `entry_group_id`; an Active `request_id`, a café sale's request id and
  a stock movement's are unique; the audit log is append-only; periods, date
  keys, times, types, currencies and methods are CHECK-constrained. RLS is on
  for every table with no policies: only the backend's secret key reads or
  writes anything.
- **Not every ledger row is written by the app.** The owner also records rents
  and expenses through ChatGPT, whose Supabase connection runs SQL on the live
  database as `postgres` (`Created_By` = `chatgpt_import`). Such a row passes
  the constraints above and nothing else: no validator, no rate freeze by the
  app, no revision bump (so `Omad_Read_Model` has to be blanked by the same
  script, or the dashboard shows the old figures). Its group report is queued
  by the database itself (§9).
- **A write by row number goes to the row that was read**, by its `seq`, even
  if another request deleted a row above it; a row that has gone makes the
  write fail loudly instead of landing on a neighbour.
- **One business action is one write to the database.** Writes made under the
  script lock (and inside `withBatchedWrites_`: a task edit, a queue job's
  bookkeeping) are kept and sent together through the SQL function
  `mbm_apply` — one transaction, so a payment, its audit line and its status
  changes land together or not at all. (Only a batch over 4 MB, which no
  ordinary action approaches, is split into several transactions.) They are sent earlier whenever
  something must see them: before a read of a table they touch, before any
  Telegram call, and when the lock is taken or released. Settings and row
  counts arrive together in one parallel fetch per request (`mbm_counts`),
  and a table the code reads whole is read once per request.

**`System_Config`** is a key/value sheet (column A key, column B a JSON string):
`Omad_Tenants`, `Omad_Rates`, `Omad_Rates_V1_Backup`, `Omad_Template_Expenses`,
`Omad_Active_Transactions_Sheet`, `Omad_Migration_Status`,
`Omad_Migration_Fallback_Year`, `Omad_Read_Model`, `Cafe_Inventory`,
`Cafe_Inventory_Rev`, `Cafe_Recipes`, `Cafe_Categories`, `Cafe_Catalogue_Rev`,
`Cafe_Settings`, `Omad_Last_Operation` (the Tizim panel's "last operation").
On Supabase also `Omad_Storage_Cutover_At`, written at the switch; its presence
is what makes `supabase/reset_before_cutover.sql` refuse to empty the database.
The live sheet also still holds two pre-2026 keys, `Tenants` and `Rates`,
that nothing reads.

`Omad_Read_Model` is the one **derived** entry: it is a summary of the ledger,
not a fact about it, and `CACHE_DERIVED_CONFIG_KEYS` keeps writing it from
bumping the revision it is keyed by. Deleting the row costs one rebuild.

**`Omad_Transactions_V2`** — the live append-only ledger (schema version 2, 24
columns): `ID, Request_ID, Created_At, Updated_At, Created_By, Source, Period,
Tenant, Type, Amount, Currency, Rate_Buy, Rate_Sell, Rate_Used, Rate_Type,
Amount_UZS, Method, Comment, Status, Related_ID, Telegram_Msg_ID,
Schema_Version, Entry_Group_ID, Entry_Kind`.

**`Omad_Transactions`** — the legacy 13-column sheet, kept intact so
`rollback_omad_migration` stays one action. Still the write path if a rollback
happens.

Other sheets: `Omad_Backups`, `Omad_Transaction_Archive`, `Omad_Audit_Log`,
`Telegram_Debug_Log`, `Cafe_Sales`, `Cafe_Kun_Yakuni`, `Cafe_Stock_Movements`,
`Tasks`, `Task_Occurrences`, `Omad_Job_Queue`.

**Two identifiers everything else hangs off:**

- **`Entry_Group_ID`** — the business action a row belongs to. It is **stored,
  never inferred** (timestamps collide, and a two-sided entry spans id bases).
  Web entry mints `grp_web_<millis>_<random>` once per submission and keeps it
  in `sessionStorage`, so a retry lands in the same group; an edit reuses the
  group it edits. `/yangi` uses `grp_<uuid>` per conversation. Rows predating the
  column resolve to a deterministic `grp_legacy_<idBase>`. Reporting, editing,
  cancellation and history **all resolve rows through it**.
- **`Entry_Kind`** — `""` (ordinary) or `tenant_paid_expense`. Stored rather
  than deduced; a correction inherits it, so an entry cannot change kind by
  being edited.

**Script Properties** (secrets never reach the browser): `TELEGRAM_BOT_TOKEN`*,
`OMAD_ADMIN_KEY`*, `OMAD_USERS`*, `OMAD_SESSION_SECRET`*,
`OMAD_REV_OMAD` / `OMAD_REV_CAFE` / `OMAD_REV_TASKS` (cache revision counters,
not secrets), `TELEGRAM_WEBHOOK_SECRET`*, `TELEGRAM_WEBHOOK_SECRET_PREVIOUS`* (transient
during rotation), `TELEGRAM_WEBHOOK_ROTATED_AT`, `TELEGRAM_AUTHORIZED_USER_ID`,
`TELEGRAM_GROUP_CHAT_ID`, `TELEGRAM_TASKS_GROUP_CHAT_ID`,
`TELEGRAM_WEBHOOK_URL`, `TELEGRAM_WEBHOOK_STATUS`, `TELEGRAM_LAST_SUCCESS`,
`TELEGRAM_LAST_ERROR`, `OMAD_STORAGE`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`*,
`OMAD_STORAGE_IMPORT` (the last move's timestamps and result),
`DB_BACKUP_FILES` / `DB_BACKUP_STATUS` (the Drive copy's file ids and last
run), `ANTHROPIC_API_KEY`* and `VOICE_STT_API_KEY`* (voice entry: the Claude
API key and the Google Gemini API key — entered in Sozlamalar → Telegram →
Ovozli kiritish, never read back, shown only as "stored" and their last four
characters), `VOICE_PARSE_MODEL` / `VOICE_STT_MODEL` (optional model names;
absent means `claude-sonnet-5-5` and `gemini-3.8-flash`) (`*` = secret). They are project state, not code — the deploy never
touches them.

**Where the settings live** (`26_property_store.gs`, `03_settings.gs`): in
Script Properties, or — after `move_properties_to_database` (Tizim → Supabase
card → "Sozlamalarni bazaga"; "Sozlamalarni qaytarish" is the way back) — in the
`app_properties` table, where the Edge function reads the same users, session
secret, bot token and cache revisions. Once moved, the table is authoritative
and Apps Script keeps writing a copy of every change into its own Script
Properties (what it falls back to if the database cannot be read — never for
the sign-in settings, see §5 — and what `move_properties_to_script` starts
from). That copy can be older than the database: a change the Edge function
made is only in the table. The move back deletes the marker first and changes
nothing if it cannot. Four keys never move, because they
say where the database is: `OMAD_STORAGE`, `SUPABASE_URL`,
`SUPABASE_SECRET_KEY`, `OMAD_PROPERTIES_STORE`. Rows only the database holds,
which a move in either direction leaves alone: `__PROPERTIES_READY` (the
marker) and the Edge function's switches — `EDGE_NATIVE_ACTIONS`,
`EDGE_APPS_SCRIPT_URL`, `EDGE_CRON_SECRET`*, `EDGE_FUNCTION_URL`. The script
lock is the `app_lease` row (`mbm_lock` / `mbm_unlock`, released inside the
same `mbm_apply` as the writes it guarded, which also carries a `fence` op: a
batch whose writer no longer holds the lease is refused whole), and the CacheService entries both
runtimes must agree on (the `/yangi` conversation, rate limits, a voice-entry
draft waiting for its button — `vdraft_<user>_<draft>`, six hours — and the
`voice_seen_<chat>_<message>` marker that makes a re-delivered voice message
heard once, and `vcard_<chat>_<message>`, which card shows which draft) are
`app_cache` rows; display summaries are never cached by the Edge function.
A cache write is deferred to go out beside the next I/O, **except that the
lease is never released before the cache writes made under it are stored**
(`releasesLease` in `executor.js`): a claim made under the lock must be there
for the next holder, as it is on Apps Script. A write under the lock that was
not stored (an HTTP or transport failure), whether it went out with the
release or earlier with a read inside the lock, stops the run before the
release goes out, and the lease is handed back by the function (a Telegram update
stopped that way is answered 503, so Telegram delivers it again: nothing
after the lock was done); a read `app_cache` does not answer, or answers with
anything but a list, throws, as CacheService does when its service fails.
Either way the code never acts on a claim it could not see or keep.

## 8. Integrations

| Integration | What depends on it |
|---|---|
| **Google Sheets** (`1Q9_v2Prus…v963CA`) | the entire database while `OMAD_STORAGE` is `sheets`; the untouched pre-move copy afterwards |
| **Supabase** (`mybizmanager`, `ksdqoftlxrkpyylbbyoi`, us-east-1, free plan) | the entire database once `OMAD_STORAGE` is `supabase`; reached by the backend over the REST API (PostgREST) only |
| **Google Apps Script** web app `/exec` | the entire backend; one deployment id, never recreated |
| **Telegram Bot API** | `/yangi` entry, task cards and reminders, group reports, the Mini App menu button and its `initData` signature |
| **Claude API** (`api.anthropic.com/v1/messages`, model `claude-sonnet-5-5` unless `VOICE_PARSE_MODEL` names another; the owner's own API key) | voice entry: turns a transcript into entries, answering in a fixed JSON schema. Given no tools — it can suggest, never write. About half a US cent per note |
| **Google Gemini API** (`generativelanguage.googleapis.com/v1beta/interactions`; models `gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` in that order, behind one named in `VOICE_STT_MODEL`; the owner's own key from Google AI Studio) | voice entry: speech-to-text for Uzbek/Russian mixed speech. The recording is sent with `store: false`. Not needed for typed notes. In November 2026 `gemini-3.8-flash` often answers 503 "high demand" (also reported by paid users on Google's forum), hence the model list, the remembered model and the check three times a day (§9, §11.22). The list's names come from Google's models and deprecations pages (30.11.2026; the two pages disagree on which Flash-Lite is current, so both are listed); a name Google does not know is skipped |
| **Cloudflare Pages** (`mybizmanager.pages.dev`) | serves the static frontend from `main`, no build step; serves `/mini` and `/tasks` as clean paths with no config |
| **Supabase Edge Functions** (function `api`, same project, pinned to us-east-1 by `?forceFunctionRegion=us-east-1`; test project `mybizmanager-staging`, `uzpfgnjxvmrzwvocuiaf`) | the front door for every request from the pages; answers what `EDGE_NATIVE_ACTIONS` allows and forwards the rest to Apps Script |
| **pg_cron + pg_net** (in the database, `20261116130000_edge_cron.sql`) | call the Edge function every 5 minutes (the timed jobs) and nightly (the Drive copy) |
| **Google Drive** (spreadsheets the script creates) | the nightly copy of the database, `MyBizManager zaxira — …` |
| **GitHub Actions + clasp + Supabase CLI** | the backend deployment pipeline: Apps Script from `main`; the Edge function to the test project from a branch on request, to production from `main` |

**Netlify is not one of them.** The repository carries no Netlify
configuration and `tests/static-analysis.test.js` keeps it that way. The old
`omad-d` project is still linked to this repository on GitHub's side and still
posts three neutral preview checks per pull request; they mean nothing about
this application. Removing it is a browser step — `docs/DEPLOYMENT.md` names
exactly which.

**The `/exec` URL is hardcoded in five places, which must always agree:**
`assets/omad/00-config.js`, `assets/mini/00-config.js`, `login.html`,
`cafe_admin.html`, `cafe_pos.html`. (`omad_admin.html` and `tasks.html` get it
from `assets/omad/00-config.js`.)

**There is no generic Telegram proxy.** `telegram_send` / `telegram_edit` /
`telegram_delete` were removed — they let any caller post arbitrary text into
the reporting group. The browser submits a *business operation* and the server
composes the message from data it already stored.

## 9. Automatic and background behaviour

- **One time-driven trigger: `processPendingTelegramJobs`, every 5 minutes.** It
  runs the task scheduler first (so a reminder coming due now is enqueued and
  sent in the same tick) and then drains `Omad_Job_Queue` (`runTimedJobs_`).
  The scan is wrapped in a `try` because this queue also carries financial
  reports. **No second trigger is needed**; `processTaskSchedules` remains a
  safe manual entry point. **Once `EDGE_NATIVE_ACTIONS` names `jobs`** (and the
  ready marker exists, and so do `EDGE_FUNCTION_URL` and `EDGE_CRON_SECRET`), the trigger stands down and pg_cron's call to the Edge
  function (`?job=telegram-jobs`) runs the same `runTimedJobs_` there; taking
  `jobs` out of the list hands them back with the trigger still in place.
  While `app_properties` cannot be read, either job call answers `503`
  (`settings unreadable`) and does nothing; the next tick tries again.
  After the queue, the same cycle runs voice entry's **check of the Gemini
  models** when eight hours have passed since the last one (three times a
  day, only while a Gemini key is stored): each model in order is asked for
  one word, and the first that answers becomes the one a recording goes to
  first (`Voice_Stt_Health` in System_Config: the model, when and by what it
  was chosen, and each model's answer code and time). A model that recovers
  is used again from the next check on. The check is wrapped in its own
  `try`, after the reports, so it can neither delay nor stop one.
  "Tekshirish" runs the same check at once.
- **The nightly copy into Google Drive** (`27_database_backup.gs`): pg_cron at
  22:00 UTC (03:00 Tashkent) calls the Edge function (`?job=db-backup`), which
  passes it to Apps Script as `run_database_backup` with the cron secret
  (`EDGE_CRON_SECRET`, which Apps Script reads from `app_properties` directly
  while the other settings are still in Script Properties, so the copy runs
  from the first night after the migrations and rows are in). Each
  business table becomes one tab of a Google spreadsheet, in exactly the
  original sheet layout (text cells written as plain text, so nothing is
  re-typed as a date, and text starting with `=` kept as text, not a
  formula), in a rotation of seven weekday files and twelve monthly ones (on
  the 1st), each overwritten in turn. The tables are read under the script
  lock, so one copy is one moment, and one run at a time
  (`DB_BACKUP_RUNNING`). Not copied: the settings (secrets do not belong in a
  spreadsheet; Script Properties hold a copy that can lag the database),
  `Omad_Backups` and the Telegram debug logs. The health check
  shows the last run; the Tizim panel's "Hozir Google Diskka saqlash" runs one.
- **Every Telegram send is a queued job**, so an outage degrades to "the report
  is late", never "the money is wrong". Jobs are claimed under the script lock,
  retried with exponential backoff from ~30s, and give up after
  `JOB_MAX_ATTEMPTS = 5`. Job types: `omad_transaction_report`,
  `omad_transaction_delete_report`, `cafe_close_day_report`, `task_notify`,
  `task_reminder`, `task_update_message`, `task_proof_prompt`.
- **A ledger row written with SQL is reported too.** The trigger
  `omad_direct_ledger_report` (`supabase/migrations/20261230150000_report_direct_ledger_writes.sql`)
  queues the same jobs the app would, for every write that did not come
  through the REST API (`session_user <> 'authenticator'`; both runtimes of
  the app use REST and queue their own): one `omad_transaction_report` per
  entry group, an edit when the group already has a message, a deletion when
  its last active row is retired. It decides at the end of the transaction, so
  the order of a correction's statements does not matter and a rolled-back
  script reports nothing; it never makes the write fail (a fault goes to
  `telegram_debug_log` as `direct_ledger_report_not_queued`). The message
  leaves with the next five-minute tick. Rows that are not news (a restore, a
  seed, old entries): `set local mbm.ledger_reports = 'off';` first, in the
  same transaction.
  A deletion queued this way carries `unlessActive`: the worker drops it if by
  then an active row carries the message, or is in the stored group of a row
  that does (a replacement not stamped yet). It checks and deletes under the script
  lock, so no other run can claim the report of a replacement in between and
  edit a message about to go; other writers wait for that one Telegram call.
  The app's own deletions are done as asked, without the lock.
- **An edit Telegram can never accept is settled, not retried.** "Message is not
  modified" (the correction changed nothing the text shows, the payment method
  say) counts as done; "message to edit not found" (it was deleted) sends the
  report as a new message, so an entry that counts is never left without one.
- **A job is deduplicated on the keys its enqueuer supplied**, plus its type and
  related id — not on the whole stored payload. A running job's payload *grows*:
  `markJobDelivered_` writes what came back on to the same row so a retry after
  a failed bookkeeping step does not send twice. Comparing the whole payload
  made the job unrecognisable at exactly that point, and `task_proof_prompt` has
  no slot marker and no `Notified_At` — `hasPendingJob_` is the only thing
  between a redelivered Telegram webhook and a second ForceReply in the group.
- A permanently failed job gets one `onJobPermanentlyFailed_` call so it can
  clean up state — `task_proof_prompt` uses it to release an occurrence that
  would otherwise wait forever for a prompt that was never delivered.
- **Fast saving:** a write returns as soon as the record is stored. Web
  accounting writes send `deferReports: true`, so Telegram never runs before
  the browser receives confirmation; the dashboard refresh then happens in the
  background. Other callers may drain at most **one** queued job inline
  (`JOB_QUEUE_INLINE_BATCH = 1`), and the time-driven trigger is the durable
  sender. **Failing to *queue* a report never fails a save that already
  succeeded** — the enqueue is wrapped and logged.
- **Task mutations defer their settling the same way.** A `deferReports: true`
  task action does the durable write and the occurrence reconciliation it owns,
  answers with the board view, and runs **neither** the schedule scan nor the
  Telegram drain inside that response. The client then calls `settle_tasks`
  (`mini_settle_tasks` from the Mini App) **without awaiting it**, which runs one
  trigger cycle — scan, then drain — so a card still appears in seconds. Losing
  that request costs a delay and never a card: the five-minute trigger runs the
  same cycle. A client that sends nothing keeps the old inline behaviour exactly,
  which is what makes a partial frontend/backend rollout safe.
- **A café stock movement is complete when the backend confirms it.** The answer
  carries the authoritative inventory and the screen applies it immediately; the
  movement list and the low-stock card are a **background, coalesced** refresh
  rather than something the person recording a delivery waits through.
- The Mini App calls `mini_flush_reports` after a write **without awaiting it**,
  so the group card appears in seconds instead of at the next tick. Losing that
  request costs a delay, never a report.
- The task scheduler materialises occurrences for today + a 14-day horizon,
  idempotent on `(taskId, dateKey)` / `(taskId, stepIndex)`, and marks each
  reminder slot **at enqueue time**. Reminder-configured occurrences stay silent
  until a reminder is due; the first successful reminder becomes the editable
  group card. Existing tasks suppress reminders missed by more than 3 hours
  after downtime. A newly created task never blasts slots that were already in
  the past at creation: it waits for the next configured time, or sends only the
  latest once when every time for today was already past.
- **`System_Config` reads are memoised for one request** (`getConfigOnce_`).
  `resetRequestMemos_()` runs at the top of `doPost` and `doGet`, and `setConfig`
  drops the entry it overwrites so a read-after-write in the same request sees
  the new value. The memo caches the **read**, never the decision made from it.
- **Read-only display summaries are cached across requests** (`01c_cache.gs`),
  and nothing else is. Two properties make that safe:
  - **A revision counter per scope** (`OMAD`, `CAFE`, `TASKS`) is part of every
    cache key, and every write bumps it — `setConfig` for anything named
    `Omad_*`/`Cafe_*`, the ledger and legacy transaction writers, the café sales
    and close-day writers, and the task store writers. A write does not expire
    the old entry; it makes it **unreachable**. The TTL (60s for accounting,
    120s for the café, 90s for a task view whose key also carries the minute) is
    the backstop for a write path that forgets to bump.
  - **Only summaries.** Pricing, stock checks, the ledger read, task mutations
    and every write path read the sheets directly. A poisoned or missing cache
    can make a screen a minute out of date; it cannot make a sale, a balance or
    an occurrence wrong, and `tests/summary-cache.test.js` asserts exactly that
    by emptying and then poisoning the cache.
  Cached today: the Mini App Omad tab and café tab, the café POS payload, the
  café dashboard summary, and the task board view.
- **The Omad read model is a materialised summary that outlives the cache**
  (`01d_read_model.gs`). It lives in `System_Config` under `Omad_Read_Model` and
  holds, for the whole ledger: the all-time cash/bank/total balances, and per
  period the income, the expense, the net and what each tenant paid — plus the
  newest 30 business actions. The dashboard, `get_omad_dashboard`'s payload and
  the Mini App's Omad tab are all answered from it, so **between two ledger
  writes neither screen touches the ledger sheet at all**.
  - **It is not a second truth.** Every figure in it is produced by
    `calculateActuals_` and `tenantPaidTotals_` over the rows
    `readOmadTransactions_` returns. There is no second implementation of any
    monetary rule.
  - **It is keyed by the accounting revision and the active sheet name.** A
    create, a correction and a cancellation all bump the revision, which makes
    the stored model unusable rather than merely old. Writing the model
    deliberately does *not* bump it — `CACHE_DERIVED_CONFIG_KEYS` in
    `01c_cache.gs` is what stops the summary invalidating itself for ever.
  - **Every failure ends at the ledger.** Missing, unparsable, wrong version,
    wrong sheet, or unstorable — all of them compute the answer from the ledger,
    which is the behaviour that existed before it.
  - `verify_omad_read_model` rebuilds it from scratch and reports every field
    that disagrees; `rebuild_omad_read_model` stores a fresh one. Both are
    `omad_admin` only.
  - An *older* period's recent list is the one thing the stored window cannot
    always answer, and it falls back to a ledger pass rather than answering
    short.

## 10. Relationships — where one change breaks another

| If you touch… | Also check |
|---|---|
| `apps-script/05a_calculations.gs` | `assets/omad/02b-calc.js` (and `tests/calc-parity.e2e.js`) — mirrors |
| `apps-script/06_tenants.gs` | `assets/omad/04-tenants.js` — mirrors |
| `apps-script/01a_periods.gs` | `assets/omad/01b-periods.js` — mirrors |
| any `apps-script/*.gs` | run `npm run build`, commit `script.gs` |
| a transaction write path | the ledger, the group report job, the history grouping, the Mini App and the bot all read the same rows |
| the ledger row shape | `13_migration.gs` verification compares fields; adding a field means teaching it |
| the `omad_transaction_report` / `omad_transaction_delete_report` payload, or what makes a report due | the trigger `omad_direct_ledger_report` queues the same jobs from SQL — `tests/direct-ledger-reports.test.js` |
| how the backend connects to the database (anything but PostgREST) | the trigger above tells the app's writes by `session_user = 'authenticator'`; another login would report every entry twice |
| an inventory write | must go through `writeCafeInventory_` or the revision guard silently stops working |
| an action name | check the routing order in `20_api.gs` — `mini_*` first, then tasks, then reads, then the rest; a café action is matched last |
| deleting or renaming a backend function | add it to `RETIRED_FUNCTIONS` in `scripts/clasp-deploy.js` with a reason, or the deploy's drift guard fails |
| a new money input field | add its id to `MONEY_FIELD_IDS` |
| the task sheets | columns are positional — append only |
| any sheet's columns, or a new sheet | a **new** file under `supabase/migrations/` (applied to the project), and the matching entry in `SUPABASE_SHEETS`; `tests/supabase-store.test.js` checks the two agree |
| a test that only passes on one store | `{ skip: sheetsOnly(reason) }` is for what is about the spreadsheet itself; everything else must pass under `npm run test:supabase` too |
| a new gated action | give it a role list from `AUTH_ROLES_*` in `20_api.gs`; there is no default |
| a new sheet write path | bump the matching `CACHE_SCOPE_*` revision, or a summary goes stale for its TTL |
| a ledger write path | the Omad read model is keyed by `CACHE_SCOPE_OMAD`; bumping it is what makes the dashboard see the write |
| a recipe / category / café setting write | bump `Cafe_Catalogue_Rev` via `bumpCafeCatalogueRev_`, or two stale sessions overwrite each other |
| a café stock write outside a sale | it must go through `adjust_cafe_stock`, or the movement history stops explaining the quantity |
| a Tailwind class on any page | run `npm run build:css` and commit `assets/css/app.css` |
| an icon on any page | run `npm run build:icons` (needs `lucide-static`) and commit `assets/icons/lucide.svg`; `tests/ui-parity.test.js` fails on a name the sprite lacks |
| an element id or a control's handler on a page | `tests/ui-parity.test.js` holds every id and handler the pages had before the redesign; removing one on purpose means removing it from `tests/fixtures/ui-parity-baseline.json` in the same change |
| a test selector | select by what a person sees (a label, `aria-label`, an id), not by a styling class; the redesign had to rewrite every test that matched a colour class or an emoji |
| anything a web page loads | it must come after `assets/session.js`, which owns the session, and `assets/backend.js`, which chooses the server; no page calls `fetch` on the backend itself (`tests/static-analysis.test.js`) |
| a new action that needs Apps Script itself (SpreadsheetApp, ScriptApp, its Script Properties) | add it to `APPS_SCRIPT_ONLY` in `supabase/functions/api/lib/routing.js`, or the Edge function will try to run it |
| a new read action, or a write without a `requestId` | `assets/backend.js` repeats on Apps Script only `get_*`/`list_*`, the named repeatable reads and writes with a `requestId`; a new read named otherwise is simply not repeated |
| `edgeServesGroup_` (`26_property_store.gs`) or `jobsRunHere` (`lib/routing.js`) | they read the same switches from opposite sides — change both, or both runtimes run the jobs (or neither) |
| a new Apps Script service, or one used in a new way | `supabase/functions/api/lib/gas-shims.js` must provide it, and `scripts/edge-runtime.js` names the services the runtime receives |
| a new top-level `var` that a request changes | fine in both runtimes (each Edge request gets a fresh copy of `script.gs`); an undeclared assignment fails in the Edge runtime, which is strict |
| the Mini App's Tasks tab | `tests/miniapp-tasks-parity.e2e.js` — it drives the real UI, which is the only thing that can catch a capability the API has and the screen does not |
| a queued Telegram job's send/persist order | `tests/task-telegram-races.test.js` — stale overwrites, duplicate deliveries and obsolete announcements all live in that gap |
| `assets/omad/12-app.js`'s `submitViaLedger` | it **overrides** the same-named function in `08-entry.js`; editing only `08-entry.js` changes nothing at runtime |
| `save_sale`'s answer | the till's outbox counts a confirmed sale from `answer.sale` (its id, total, profit) and replaces its stock with `answer.inventory`; a duplicate must keep answering with the original receipt — `tests/cafe-pos-outbox.e2e.js` |
| a new Omad write from the web | send `includeDashboard: true` and settle with `settleOmadWrite_`, or the screen pays a second Apps Script start-up for its figures — `tests/omad-save-dashboard.e2e.js` |
| the fields of a ledger entry, `validateTransactionInput_` or `bulkTenantError_` | `28_voice_entry.gs` — the JSON schema the reader answers in, its instructions, and `normalizeVoiceEntries_`, which re-derives every field and then runs those same validators; `tests/voice-entry.test.js` |
| a `bot_…` callback prefix | `processOmadCallback_` matches by prefix, in order: `bot_vz` (wizard), `bot_ov_` (voice card: `ok:`, `no:`, `t:`), then the `/yangi` steps. A new prefix must not begin with either, nor with `t_` |
| what `UrlFetchApp` answers are read as | a file (the Telegram voice message) is read with `getContent()`; the Edge function records such an answer as base64 by its content type (`isBinaryContent`, `index.ts`) and the shim hands the bytes back — text answers are untouched |
| the Claude or Gemini request in `28_voice_entry.gs` | neither can be called from the test suite: verify on the test project with real keys (Sozlamalar → Telegram → Ovozli kiritish → "Tekshirish", then one dictated note) before production |
| the bulk grid on either client | freeze the rows **before** the first await and lock every control behind it; a grid edited mid-save means the request that went out and the rows on screen describe different money |

## 11. Decisions that must be preserved

1. **The ledger is append-only.** Financial records are never rewritten in
   place and never deleted. A correction appends the replacement **first**, then
   marks the original `Corrected`; if the second write fails the replacement is
   marked `Void` and the correction reported failed. Never a hidden original.
   The whole-list `save_omad` rewrite is **refused for transactions** while V2 is
   live (`saveOmadSettingsOnly_` runs instead); tenants, rates and planned
   expenses still save through it.
2. **Migration never destroys the source.** `apply_omad_migration` rebuilds
   `Omad_Transactions_V2` from scratch and never touches the legacy sheet;
   `rollback_omad_migration` points reads back and restores the pre-migration
   rate map without deleting migrated data. **It does destroy the *target*:**
   apply clears V2 and repopulates it from the legacy sheet alone, so it is
   **refused while V2 is the active ledger** (and on Supabase the database
   refuses the wipe as well). The full precondition chain is in
   [`ARCHITECTURE.md`](ARCHITECTURE.md#migration-and-cutover).
3. **Tasks never touch financial data — one-way isolation.** The `/yangi`
   conversation may *create* a task; nothing in the task module reads or writes
   a transaction, tenant, rate or backup. `19a_tasks_wizard.gs` is never handed
   `configSheet`, which makes this structural. `tests/task-isolation.test.js` and
   `tests/static-analysis.test.js` enforce it.
4. **`bot_vz`, not `t_`, for wizard callbacks.** `isTaskTelegramUpdate_` claims
   any `t_`-prefixed callback *before* any chat or user check, so a `t_` wizard
   would sit on the one path with no authorization gate.
5. **Server-composed Telegram messages only** (no generic proxy — see §8).
6. **Idempotency on every write.** `/yangi` uses its `sessionId`; web entry
   mints a request id per submission and mirrors it into `sessionStorage` so a
   mid-save refresh resubmits the *same* id; café sales use `requestId`; the
   wizard finds an existing task by `Meta_JSON.tgRequestId`.
7. **Money inputs stay `type="text"` with `inputmode="decimal"`.** A
   `type="number"` field rejects the grouping spaces; `inputmode` is what raises
   the numeric keypad. `cleanMoneyString`'s rule: the last separator is a decimal
   point only when followed by one or two digits, or nothing.
8. **Form controls are 16px on a phone and every page allows pinch-zoom.** iOS
   auto-zooms a focused control smaller than 16px; fixing the font size fixes the
   cause, so `maximum-scale` / `user-scalable=no` are gone from every page —
   `mini.html` and `tasks.html` first, then `login.html`, `omad_admin.html`,
   `cafe_admin.html` and `cafe_pos.html` in the 2026-11 redesign (`.ui-input`
   is `text-base` below 640px). The browser tests refuse to let either back:
   `tests/ui-redesign.e2e.js` measures every visible field on each page.
9. **Telegram task cards are HTML and every interpolated value is escaped.**
   The description budget is applied to the **raw** text before escaping, and an
   over-long message drops the description rather than truncating unsafely.
   Wizard messages are plain text with **no** `parse_mode` on purpose.
10. **Deploy by moving the existing deployment, never by creating one.** "New
    deployment" mints a URL nothing calls — this is why production once ran stale
    code for weeks.
11. **Never weaken a test to make CI green.** Updating an assertion to the new
    contract is fine; deleting it is not.
12. **A failed read never destroys what is on screen.** A network fault, a rate
    limit, a server error and an unparsable answer all keep the session and keep
    the data, say what went wrong in Uzbek, and offer Retry. Only
    `authExpired: true` — the server saying the session is over — returns anyone
    to the login page. The café till once cleared its stored key and reset its
    stock, categories and daily target on a *throttled* read, mid-shift.
    **A snapshot is readable, never writable.** Until a live read has succeeded
    in this session, every write is refused in the browser and the banner says
    so: `save_omad` submits the whole tenant list, rate table and expense
    templates (and the whole ledger before cutover), the café catalogue saves
    recipes, categories and settings as whole arrays with no version check, and
    close-day writes a counted inventory back wholesale. Any of those from a
    day-old copy overwrites everything changed since. Reads stay open, so Retry
    can recover.
    **A refusal has to say which kind it is.** The Mini App keeps its stored
    figures for `stale` and `throttled` and throws them away for anything else,
    so the rate-limit refusal carries `reason: "throttled"`. Its bucket is
    global and charged *before* the signature is checked — anyone holding the
    `/exec` URL can trip it — so a throttle that looked like a forged signature
    let a stranger wipe the one authorized device's screen.
13. **The cache never answers an authoritative question.** Prices, stock checks,
    the ledger, task state and every write path read the sheets. If deleting
    every cache entry would change an answer, that answer must not be cached.
14. **The read model is a copy of an answer, never the answer.** It is built by
    the same functions the full-ledger path uses, keyed by the accounting
    revision, and every failure mode ends in "compute it from the ledger".
    No write, price or decision may read from it. `verify_omad_read_model`
    exists so the claim is checkable against live data, not only in tests.
15. **A café recipe is retired, not deleted, and its cost is derived, not sent.**
    Sales reference recipes by id and their receipts have to keep reading, so an
    edit keeps the id and "delete" means `active: false`. The cost is
    recomputed from the inventory on every save, for the same reason the server
    prices a sale: the browser does not get to decide what something costs us.
16. **A blocking loader is a statement that the whole screen must wait.** Initial
    loads, migrations, cutover, backups, maintenance and the whole-list
    `save_omad` keep one. An ordinary save does not: the form disables its own
    button and relabels it, and the board or dashboard behind it stays readable.
    The rule this replaced an overlay with is that **wherever the overlay was the
    only thing preventing a second submission, an explicit in-flight guard takes
    its place** — `taskMutationInFlight` on the task board *and in the Mini App*,
    in the POS the cart emptied in the same step the sale is queued (and
    `selling` on the direct path), `cancellingEntry` for a group cancellation,
    and `entrySaveInFlight` for an Omad entry. Never fewer guards, only visible
    ones. On the task board a "Bajarildi" pressed while another change is in
    flight is *queued*, not refused: ticks go out in order, one at a time.

    `entrySaveInFlight` is the one that had been missed. A multi-line **edit** is
    one round trip per line, and only the Save button was disabled for it: `＋`,
    every line's remove button and `Bekor qilish` all stayed live, so the cart could move
    under a sequence that was reading it — shifting corrections on to the wrong
    originals and moving the cancellation boundary, which cancelled rows nobody
    asked to remove. The lines are now frozen before the first request
    (`submittedCartLines`) *and* the controls that describe them are locked:
    **once Save starts, the business action being saved is immutable.**

17. **One store at a time, and the move is decided on the money.** Moving
    to Supabase is one locked action: copy every sheet into the *empty*
    database, verify every cell (through the same conversion the store
    applies) and the cash/bank/total balances, per-period figures and every
    tenant's payments as the application computes them from each store, and
    only then switch `OMAD_STORAGE`. A failed verification does not switch. The
    move only reads the spreadsheet, and refuses to copy into a database that
    already holds rows. The Telegram debug log is compared but never blocks.
    While the copy runs `OMAD_STORAGE` is a `moving:<millis>:<uuid>` marker
    and every other request is refused (it expires after ten minutes, so a
    killed execution cannot shut the app). A request that chose its store
    before a switch and only then gets the script lock refuses before writing
    (`assertStoreUnchanged_`): a payment never lands in the store nobody reads.
    Rollback takes the lock too, and an apply whose marker was replaced while
    it waited gives up. A copy that stops halfway names
    `supabase/reset_before_cutover.sql`.

18. **Every module takes the script lock through `appScriptLock_()`,** never
    `LockService` directly. On Supabase the lock is also the batch boundary:
    taking it sends anything kept and forgets counts, settings and rows read
    before (another execution may have written while we waited); releasing
    it sends the batch before the next execution can get in. A kept write is
    always sent before a read of its table and before any Telegram call
    (`telegramFetch_`, `deleteTelegramMessageIfPresent_` call
    `flushPendingWrites_`), so nothing ever reads around its own write and no
    message describes a row that is not stored. A cache revision bumped
    while writes are unsent is bumped again once they are stored, or a
    lock-free reader could cache old rows under the new revision.

19. **The interface is static HTML, classic scripts and the committed
    Tailwind build — no framework, no bundler, no CDN.** The 2026-11 redesign
    (Preline-style components, a TailAdmin-style sidebar, Lucide icons) was
    done inside that stack on purpose: Cloudflare Pages deploys this
    repository as it is, and every handler, id and request stayed where the
    application and its tests expect it. A visual change restyles and
    regroups; it does not remove a control, rename an id or alter what a
    request sends. New styling goes into the `.ui-*` components rather than
    one-off utility piles, and a new screen uses them.

20. **The Edge function runs the Apps Script code, not a port of it.**
    `runtime.js` is `script.gs` wrapped, byte for byte; the business rules
    exist once. The replay executor (`lib/executor.js`) runs the backend
    synchronously, records every outside call (database, Telegram), performs
    it for real and runs the request again from the start with the answers
    recorded so far — so a call happens exactly once, and a run that asks for
    something different the second time (a divergence) is stopped, never
    guessed. The clock and `Math.random` are recorded too, and the
    Telegram queue and `UrlFetchApp` errors behave as in Apps Script.
    `npm run test:edge` runs the whole suite through it.
21. **Production moves to the Edge function one switch at a time, and every
    switch is a row.** The order is: settings into the database
    (`move_properties_to_database`), then `EDGE_NATIVE_ACTIONS` grows —
    reads, then writes and sign-in, then `telegram` (and the webhook URL),
    then `jobs` — each step measured before the next. `*` is every web
    action and never the bot or the jobs, so each of those moves, and moves
    back, by its own name. Going back is the same row edited, or the marker
    deleted (`move_properties_to_script`). No
    switch is flipped without the owner's go-ahead; merging the code changes
    no behaviour by itself (the function forwards everything until a switch
    is flipped). The runbook is `docs/DEPLOYMENT.md` → Switching production
    over.

22. **A model never writes money, and a dictated note is saved only by a
    confirmation.** Voice entry puts two outside models in the entry path, so
    the path is built so that neither can be wrong *silently*: (a) neither is
    given a tool or a way to write — the reader answers in a JSON schema and
    nothing else; (b) its answer is a suggestion: the object must be a
    configured tenant (matched exactly, or differing only in case and spacing,
    and never when two fit) or one of the two expense buckets **named as
    such** (an expense with no object is one the reader could not attribute,
    and is a problem — never booked to the general money by default), the
    amount a positive number, the period canonical (the reader is told to
    answer the current month when none was said, so an empty period, like a
    month said in any other form such as "noyabr", is a problem and is not
    replaced by today's) and within twelve months of the
    current one (`VOICE_MAX_PERIOD_DISTANCE`: further than that is far
    likelier a misheard year than a payment, and a wrong year is the one
    mistake a glance at the card does not catch), and the entry must pass
    `validateTransactionInput_` and `bulkTenantError_` — an entry that fails
    is shown as a problem, never repaired by guessing, and one bad entry
    blocks the whole card; (c) the card shows the words that were heard next
    to what was understood; (d) nothing is written until the owner presses
    the confirm button, and the write is `createTransactionBulk_` — the same
    function, rate freeze, group ids and reports as Ommaviy kiritish; (e) the
    draft's id is the request id (`tgv_<user>_<draft>` in the bot, `wv_…` on
    the web), so a double tap or a re-delivered callback resolves to the rows
    the first one wrote, and "nothing was saved" (a cancel, an expired card, a
    web check that finds no rows) is only said together with a void of that
    request id under the script lock, so a confirmation still on its way can
    never make it false; (f) the transcript is passed to the reader as data,
    with an instruction not to follow it; (g) a draft changed on its card — an
    object picked from the buttons, a correction replied to it — is rebuilt
    through all of (b) and gets a new draft id, so no request id ever names
    two different sets of entries, and a change that arrives after the card
    was confirmed or cancelled is dropped, never applied; an object is picked
    by its position in the list stored *with the draft*, not in the tenant
    list, which can change while a card waits; (h) what the ledger already
    says (the month's debt, a look-alike row) is shown as information and
    never blocks or changes an entry. Neither service writes, so asking
    again is harmless. A recording is offered to the Gemini models in order
    (`VOICE_STT_MODELS`: `gemini-3.8-flash`, `gemini-3.5-flash`,
    `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, behind a model named in
    Sozlamalar), starting with the one that answered last
    (`Voice_Stt_Health.active` in System_Config) and leaving out any the last
    check did not find (404). A model that is busy, out of quota, unknown or
    refuses the request hands it to the next at once; a refused key or an
    unreachable service ends the round, since every model would say the same,
    and is the failure reported. The remembered model is skipped too when the
    last check did not find it.
    When all fail and one was busy, the first is asked once more after a
    1.5 s pause (at once on the Edge runtime, which has no sleep). The model
    that answered is remembered and asked first next time. Claude gets one
    retry after the pause for 529/503. A service still busy is reported in
    Uzbek ("hozir band"), not in its own English; a model Google does not
    know never hides that the others were busy. The setting is never
    rewritten by any of this; saving a new Gemini key or model clears
    `Voice_Stt_Health`, so the chosen model goes first again. The two keys are write-only
    settings, redacted from every log line by value and by shape
    (`redactSecrets_`), and travel only in request headers, never in a URL.
    `tests/voice-entry.test.js` and `tests/omad-voice-entry.e2e.js` pin all
    of it.

## 12. Known limitations and intentional exceptions

- **Rolling back from Supabase copies nothing back.** `rollback_supabase_storage`
  switches reads and writes to the spreadsheet, which still holds the data as
  of the move; anything entered while Supabase was the store exists only in
  Supabase, and the answer says so.
- **The Supabase project is on the free plan:** no downloadable automatic
  backups. The nightly copy into Google Drive (`27_database_backup.gs`) is the
  backup: at most a day old, the settings excluded (Apps Script's Script
  Properties hold a copy of those, which can lag the database). Restoring — its tabs copied into the bound
  spreadsheet and the app switched back to it, or imported into a new
  project — is described in `docs/DEPLOYMENT.md` and not yet rehearsed.
- **The Edge function pays for its replays in CPU, not in round trips.** A
  request is re-run from the start after each outside call; a save with four
  database calls runs the backend five times. Each run is milliseconds, the
  calls are not repeated, and the platform's CPU limit is the ceiling
  (`maxRuns` 120). Display summaries are not cached there (`sum_*` keys always
  miss), because the Edge cache is the database and reading it costs what the
  summary saves.
- **The ready marker and the switches are read at most every 15 seconds per
  Edge instance.** Flipping `EDGE_NATIVE_ACTIONS` takes effect within that.
- **Pages served from `localhost`/`127.0.0.1` never use the Edge function**
  unless `localStorage.mbm_backend = 'edge'` — so the browser tests (which
  intercept Apps Script) can never reach the live function.
- **Speed on Supabase comes from fewer round trips, not from the database.**
  A `UrlFetchApp` call is not obviously cheaper than a Sheets call; what
  changed is how many an action makes. Counted on a realistic fixture
  (`Sheets calls → Supabase round trips`): dashboard 8 → 1, new entry 23 → 3,
  Mini App entry → 3, correction 30 → 5, dashboard after a write 12 → 3, café
  sale 12 → 3, new task 22 → 3, task board 4 → 2. Real timings come from
  Tizim → Supabase → "Tezlikni o'lchash". A save is now: the settings before
  the lock; the settings, counts, ledger and job queue together right after
  it (`storagePrefetch_`); then the rows, their audit lines, the report job and
  the `Omad_Last_Operation` stamp as one `mbm_apply` (the create path's
  `inLock` follow-up, which swallows its own failures so it can never undo the
  save). On the spreadsheet nothing changed. Each round trip still costs
  ~0.3 s from Apps Script to the database; the rest of the wait is Apps
  Script itself, which only leaving it (a Cloudflare Worker) removes.
  Measured against the live deployment on 2026-11-13: any request, even one
  refused before the store is opened, takes **1.9–3.0 s (median 2.1 s)** —
  Apps Script start-up plus its redirect — while one database call takes
  0.1–0.3 s (Supabase edge logs). That floor is why the till, the task board
  and the Omad save now stop waiting for answers they do not need.
- **A kept write is lost if the execution is killed outright** (Apps Script's
  time limit) between the write and the end of its batch; an exception still
  sends it, exactly as an immediate write would have stood. A queue job's
  "already sent" mark is therefore stored immediately, not with the batch.
- **A database without `mbm_apply` / `mbm_counts`** (the migration not yet
  applied) still works exactly as before the speed work: nothing is kept for a
  batch, every write is an immediate REST call, so the code's own failure
  handling (a correction voiding its replacement) runs where the failure
  happens. Only slower, and not atomic.
- **A café sale retried with its request id after it was voided** is refused
  by the database (the hidden receipt still holds the id) instead of being
  rung up a second time, as the spreadsheet allowed.

- **The legacy pre-cutover path is not idempotent.** It is dormant while V2 is
  live and exists for rollback.
- **Legacy rows carry no frozen exchange rate** and are converted live.
- **Historical `Date` column transposition:** older rows may show day and month
  swapped. **Cosmetic only** — the period/`Month` column drives every figure.
  `audit_transaction_dates` classifies and `fix_transaction_dates` corrects only
  **provably** transposed rows (swapping reproduces the instant the id encodes);
  anything unprovable is reported and never touched.
- **`ScriptApp.getProjectTriggers()` throws** because the live manifest's OAuth
  scopes omit `script.scriptapp`, so the health check reports the trigger as
  unreadable. The trigger itself works. Fixing it needs a manifest scope change
  and a re-authorisation of the deployment.
- **`cafe_admin.html` recipes, categories and settings still save wholesale**,
  but no longer unguarded: each quotes `Cafe_Catalogue_Rev` and a mismatch is
  refused. The guard is opt-in, so a client old enough not to send the
  revision can still overwrite — it could not quote a counter it has never
  heard of, and refusing it would break saving without protecting anything.
- **The Mini App paints a snapshot, under three conditions.** It shows the
  last answer the backend *verified* on this device, keyed by the Telegram id
  in that verified answer (never `initDataUnsafe`), discarded after a day, and
  labelled as stored for as long as it is on screen. A refused signature
  deletes it. Nothing is ever submitted from it, and the live answer replaces
  every field. Before this it rendered nothing until the round trip returned,
  which was a blank screen on every open.
- **A Mini App income or expense is saved through an outbox on the phone**
  (`assets/mini/03a-outbox.js`). Saqlash closes the form at once; the entry
  is kept in `localStorage` (keyed by the *verified* Telegram id, so two
  accounts on one phone never send each other's entries) and shown in
  "Oxirgi amallar" as `Saqlanmoqda...` until the server confirms. It is sent
  with the request id minted when Saqlash was pressed, so every resend — a
  timer while offline, the `online` event, the next open — resolves to one
  record. A server refusal is shown in red with its reason (Qayta /
  Tahrirlash / O'chirish) and never resent by itself. Balances move only when
  the server's fresh list arrives. If the phone cannot keep it (storage full
  or off) it is sent directly, and a failure reopens the form read-only, to
  resend exactly that submission with the same request id (a changed value
  under an id the server may already hold would be answered with the first
  record); a new form always mints new ids. Correcting a refused entry replaces it in one write, so one of the two
  is always kept. The tenant-paid pair, the bulk entry and
  the web form still wait for the server.
- **A café sale leaves through an outbox on the till** (`cafe_pos.html`; one
  `localStorage` key per sale, `cafe_pos_outbox:<cashier>:<requestId>`, so two
  tabs adding or settling sales never rewrite each other's; the colon, which no
  username can hold, closes the name, so `ann`'s prefix never matches a key of
  `ann_b`). Sotish empties the cart at
  once; the sale is listed in "Bugungi Cheklar" as `Yuborilmoqda...` with the
  till's estimate, and a line on the till says how many are unsent. It is sent
  in order, one at a time, with the request id minted at Sotish, and resent on
  a timer, on `online`, when the till is shown again and after the next load
  (after the list has loaded, so a receipt the server already has is
  recognised by its id). Revenue, profit, the progress bar and the stock on
  screen move only when the server confirms, and use the server's receipt —
  counted only when its date is today and its seller this cashier, the same
  rule as the server's list (a sale rung up yesterday and confirmed today
  belongs to yesterday). A refusal (not enough stock, a retired item) is shown
  in red with the reason — Qayta / Savatga / O'chirish — and never resent by
  itself; a refusal storage cannot take is held in memory for the life of the
  page, and Savatga refuses when any line's item has left the menu rather than
  drop that line. **The cost of not
  waiting:** a refusal now arrives after the customer has usually left with
  the goods, so the stock needs checking before Qayta. The outbox belongs to
  the cashier and the device: it is sent only while that cashier is signed in
  there. A device that cannot keep it (storage full or off) waits for the
  server as the till always did; that direct attempt's request id is kept
  with the cart it was minted for (in `sessionStorage` and in memory, so the
  open page keeps it even when `sessionStorage` is broken too), and the same
  cart pressed again is sent directly under it (even once storage works
  again), so a lost answer is never rung up twice. A sale storage took but
  cannot list back is taken out where possible and sent directly under the id
  it was stored with, so a copy a later pass finds resolves to the same sale.
  When another tab of the till confirms a sale, this tab reads its figures
  again (once, a second after that tab's backlog settles). Close-day is
  refused while the outbox holds anything.
- **An Omad web write brings the dashboard back with it.** The entry, edit,
  cancellation, tenant-paid and bulk forms send `includeDashboard: true`; the
  server attaches the dashboard (`withOmadDashboard_`, computed after the
  write) to a *successful* answer, and the screen uses it instead of a second
  `get_omad_data` — one Apps Script start-up (~2 s) fewer per save. A
  multi-line edit asks only on its last request. Dashboard answers are
  numbered — a read when it is sent, a write's figures when they arrive — and
  an older number never replaces a newer one on screen or in the snapshot, so
  a read sent before a save but answered after it is dropped. A write
  overtaken by a newer write, and any answer from an older backend, takes the
  background refresh as before. A failure to build
  them never fails the save. Other clients (Mini App, Telegram) do not ask and
  are answered exactly as before.
- **The task board paints its last list and ticks at once.** `tasks.html`
  shows the stored board (12 h, per user) while `get_tasks` runs, labelled as
  stored, and **refuses every change until the live list has arrived**.
  "Bajarildi" moves the card to "Bugun bajarilgan" (marked `Saqlanmoqda...`)
  before the server answers; a refusal or lost connection puts it back with
  the reason. A live board from a confirmed change also ends the stored one,
  and a first load overtaken by such a change is not applied. The server still decides: photo-proof work is never offered the
  button, and its answer replaces the board.
- **`assets/css/app.css` is generated but not verified in CI.** `npm run
  build:css` regenerates it from the pages; CI does not run it, because making
  the deploy depend on a CSS toolchain is a worse failure mode than the one it
  would catch. A page that adds a class nobody regenerates for loses that one
  piece of styling — visible, and not a correctness problem.
- **The pages load nothing from a third-party host.** Font Awesome (once loaded
  from a CDN by `omad_admin.html` and `tasks.html`) was replaced by the
  committed Lucide sprite in the 2026-11 redesign, and the system font stack
  replaced webfonts. `tests/ui-parity.test.js` fails if an icon font returns.
- **The repository is public and its git history contains committed financial
  dumps** — the 2026-04 `diagnostics/` snapshots, with real tenant names and
  amounts. They are no longer in the working tree, but removing files does not
  remove them from history. Making the repo private, or rewriting history, is
  the owner's call. **Do not commit another data export.**
- **The Script ID and the leaked bot tokens are recoverable from git history.**
  Treat them as known, not rotated. Current secrets live only in Script
  Properties. `docs/TELEGRAM_SETUP.md` holds the history-rewrite procedure if
  it is ever wanted.
- **Voice entry has not yet been run against the real Claude and Gemini
  services.** The suite stubs both at the network boundary; the request and
  response shapes follow the providers' documentation as of 2026-11-29. Until
  it is verified on the test project with real keys, treat a provider error on
  the first real note as a possibility rather than a regression — the model
  names are settings precisely so a retired or renamed model is a field to
  edit, not a deploy.
- **Voice entry knows ordinary incomes and expenses only.** A tenant-paid pair,
  a correction, a cancellation, a cash↔bank transfer and a currency exchange
  are not dictated: the reader's instructions tell it to produce no entry for
  such a part and to say in its note that it is entered by hand — an
  instruction to a model, not a guarantee, which is why the card and the
  confirmation exist. One note holds at most 10 payments (an eleventh blocks
  the whole card: the note is to be split) and 3 000 characters (a longer
  transcript is refused whole, never read in part); a recording at most ~3 MB
  (180 s in Telegram, 120 s in the browser).
- **What a voice-entry card says about the ledger is a snapshot.** The debt
  and the look-alike are read when the card is made (or changed), not when it
  is confirmed. The debt is in so'm by the Mini App's rules (rent at the sell
  rate, payments as frozen, a dollar payment at its month's sell rate) and
  counts earlier payments of the same note. A look-alike is an active row with
  the same type, object, month, amount and currency — over the whole month for
  a tenant's payment, over the last three days (`VOICE_LOOKALIKE_RECENT_DAYS`)
  for anything else, where the same purchase twice a month is ordinary.
- **A voice-entry draft lives in the cache for six hours.** After that its
  card answers "muddati o'tgan", with what the ledger says about it. On Apps
  Script, `CacheService` may evict earlier; the effect is the same. (The void
  that keeps a cancelled or expired card unsaved is not in the cache: it is a
  System_Config record, see [§6](#6-important-business-rules).)
- **The two runtimes do not share a cache.** Apps Script's `CacheService` and
  the Edge function's `app_cache` are separate, so a voice message Telegram
  re-delivers at the moment the `telegram` group is switched between them can
  be heard by both, and a card made by one is "expired" on the other (the
  ledger lookup still answers it, and the void it then makes is in the store
  both read). The switch is a one-off; nothing else is affected.
- **On the Edge runtime a Telegram message can go unanswered after a double
  fault.** The 503 that makes Telegram deliver an update again helps when the
  database refused a write made under the lock. When the write was stored but
  its answer was lost (a timeout), or when the lost write came after the
  message was claimed (the draft of a note, the swap of a correction), the
  redelivery finds the claim and stops. That message itself then saves nothing
  and makes no second card. For a new note the owner gets no card, and sending
  the note again is a new message, heard normally. For a correction the old
  card stays as it was and is still the card to use: it may be confirmed (or
  already have been), so the owner is not told that nothing was saved or to
  send the original note again; the correction can be replied again, and
  Tarix says what was saved. A claim is not made retakeable, because that
  would let two deliveries both pay and both make a card.
- **The recording, the transcript and the tenant names leave the system.**
  The audio goes to Google together with the list of tenant names (so they are
  spelt the app's way; always `store: false`, including on the retry), the
  transcript and the same list to Anthropic, under the owner's own API keys. On Google's free tier, requests may be used to improve Google's
  products; the paid tier's are not.
- **The Mini App has never been exercised on a real phone** — signed `initData`
  cannot be produced without the bot token. It is covered by integration and
  browser tests only.
- **On Windows, `build:check` can report the bundle stale purely from CRLF line
  endings.** It is LF-clean in git and passes in CI.
- **One tenant (O'quv Markaz) carries both an August 2026 exception and a rent
  change effective 2026-08, both 500 USD.** They agree, so the result is correct
  either way; the duplication is unresolved.

## 13. Testing and operational expectations

```
npm run build            # regenerate script.gs from apps-script/
npm run build:check      # fail if the bundle is stale
npm run build:css        # regenerate assets/css/app.css (needs tailwindcss)
npm run build:icons      # regenerate assets/icons/lucide.svg (needs lucide-static)
npm run ui:screenshots -- <dir> [filter]  # every screen at five sizes + overflow report
npm run lint             # static analysis: syntax, duplicates, deploy gating
npm test                 # unit/integration tests (node --test)
npm run test:e2e         # Playwright/Chromium browser flows
npm run test:supabase    # the unit suite again, against the Supabase store
npm run test:supabase:e2e  # the browser flows again, against the Supabase store
npm run test:edge        # the unit suite again, every request through the Edge runtime
npm run test:edge:e2e    # the browser flows again, through the Edge runtime
npm run scan:secrets     # working tree
npm run scan:secrets:history   # every committed blob
npm run bench            # sheet passes / bytes / ms per screen (see below)
```

- `npm run bench [rows]` opens each screen against a synthetic ledger and
  prints, per request, the number of whole-sheet passes, the payload size and
  the arithmetic time. Sheet passes are the figure that matters: each one is a
  round trip to the Sheets backend and dominates everything measured in
  milliseconds. It is a comparison tool, not an absolute one.
- **Both stores are tested by the same tests.** With `MBM_STORAGE=supabase`
  the harness builds an in-memory PostgREST (`tests/supabase-mock.js`) from
  `supabase/migrations/` — its columns, NOT NULLs, defaults, CHECKs, unique
  indexes, plus the ledger and audit triggers — copies each test's sheets into
  it with the real import code, and runs the backend with
  `OMAD_STORAGE=supabase`. A test that is about the spreadsheet itself (cell
  coercion, counting sheet passes, tampering with rows the database freezes)
  is skipped there with its reason via `sheetsOnly(...)`; CI runs both. The
  mock also runs `mbm_apply` (staged, all-or-nothing) and `mbm_counts`, and
  counts `UrlFetchApp.fetchAll` as one round trip, so
  `tests/supabase-store.test.js` pins atomicity, the flush rules and a
  round-trip budget for the common actions.
- **SQL that only a real server can run is tested on one.**
  `tests/direct-ledger-reports.test.js` starts a private PostgreSQL from the
  machine's own binaries (GitHub's Ubuntu images have them), applies the
  migrations and writes ledger rows the way ChatGPT does; without the binaries
  those tests are skipped, saying so. `scripts/edge-staging.js` checks the same
  on the test project.
- `tests/gas-harness.js` loads `script.gs` into a Node VM with `SpreadsheetApp`,
  `PropertiesService`, `CacheService`, `LockService`, `UrlFetchApp`,
  `Utilities`, `Session`, `ContentService` and `HtmlService` mocked, so backend
  logic is testable outside Apps Script. **The harness's fidelity matters** — a
  previously wrong `Utilities.formatDate` mock hid a real class of bug.
- **A fixture pinned to a literal date is a test with an expiry date on it.**
  Anything asserted against a bucket the *code* derives from `new Date()` — the
  café summary's month, the task view's today, the Mini App's opening period —
  must be dated from `todayKey()` / `currentPeriodKey()` in `tests/gas-harness.js`,
  never written down. Five tests were pinned to `2026-08` and began failing the
  moment the calendar moved past them; because `deploy` gates on `unit`, that
  silently stopped the backend shipping rather than looking like a test problem.
  A value asserted against something *stored* — a deadline, a period column, a
  recurrence key — may stay literal: those mean the same thing for ever.
- **Dates in tests are the recurring trap.** The harness's `formatDate` mock
  still **ignores its timezone argument** and formats with the host's local
  getters, though `Session.getScriptTimeZone()` reports `Asia/Tashkent`. So a
  date built from the host clock does not mean to the code what it means to
  the test. Build task date keys with the engine's own helpers
  (`taskDateKeyAddDays_`) or in fixed UTC+5 — never from `new Date()` local
  getters. A test that does is not stable; one here passed only between 19:00
  and midnight UTC, and the café tab's assertions still fail on a host behind
  UTC for this reason.
- **A backend test cannot prove a screen exposes anything.** The Mini App's task
  gaps survived a passing suite for exactly that reason: `miniapp-tasks-integration`
  drove the Mini *API* through `doPost` and proved the engine could set a photo
  rule, a deadline time, a monthly day and a goal's steps, while the editor had no
  control for any of them. Where a capability is meant to be *reachable*, the test
  has to interact with the page and then assert the **persisted rows** —
  `tests/miniapp-tasks-parity.e2e.js` and `tests/omad-entry-edit-race.e2e.js` are
  both that shape.
- **The screens are tested for what a person can reach, not for how they
  look.** `tests/ui-parity.test.js` (unit) pins every element id and control
  handler the pages had before the 2026-11 redesign, checks every handler is
  a defined function and every looked-up id exists, and that the icon sprite
  is complete. `tests/ui-redesign.e2e.js` (browser, against the real backend)
  opens every section from the navigation the screen shows on a phone and on
  a desktop, checks the actions people rely on are on screen, uncovered and at
  least 36px tall, and that no page is wider than a 320px phone.
  `scripts/ui-screenshots.js` seeds a demo business and photographs every
  screen at 1440, 1024, 390, 320 and 390×560, listing anything wider than the
  screen — run it before and after a visual change and look at the pictures.
- **The browser job runs on `ubuntu-24.04`, not `ubuntu-latest`.** When the
  latest image became Ubuntu 26.04 (2026-11), Playwright 1.56.1 could not
  install Chromium there and the job — which the deploy waits for — failed
  before any test ran. Move the pin and the Playwright version together.
- **The Edge function is tested three ways.** `npm run test:edge` runs every
  unit test with `doPost`/`doGet`/the jobs answered by the Edge runtime (the
  replay executor over the shims, in Node); `tests/edge-runtime.test.js` pins
  the executor, the shims and the generated runtime;
  `tests/edge-function.test.js` boots `index.ts` itself in Deno against the
  in-memory database and a stand-in Apps Script over HTTP (skipped, saying
  so, without a Deno binary — CI installs `deno@2.9.6`).
  `tests/backend-routing.e2e.js` holds the browser's fallback rules.
- CI (`.github/workflows/ci.yml`) runs static analysis, secret scans (tree *and*
  full history), unit tests (spreadsheet, Supabase and Edge runtime, plus a
  Deno type-check of the function) and browser tests on **every branch and
  PR**. On `main` only, a green run then deploys: `clasp pull` (live manifest)
  → stage → `clasp push -f` → new version tagged with the commit →
  `update-deployment` against the **existing** deployment id; and, in a
  separate job, the Edge function to the live project
  (`scripts/edge-deploy.js`: build, `supabase functions deploy api
  --no-verify-jwt`, then a probe that it answers from us-east-1). A commit on
  a branch whose message contains `[edge-staging]` deploys the function to the
  test project instead, and then `scripts/edge-staging.js` applies any
  migration that project lacks, seeds it with synthetic data when empty
  (`scripts/staging-seed.js`, built by the real import code) and exercises
  the function end to end with timings. It refuses any other project.
  The live database's migrations are applied by the `migrate-production`
  job (`scripts/supabase-migrate.js --edge-rows`), which runs only when the
  workflow is started by hand on `main` with **migrate_production** ticked —
  never on a merge.
- The deploy **fails closed**: missing credentials fail the job and name what is
  absent. There is no enable switch.
- **The drift guard**: the deploy refuses to push when the live project defines a
  function the repository does not (someone edited the web IDE). Fix it by
  porting the function in, or by adding it to `RETIRED_FUNCTIONS` with a reason.
  Do **not** reach for `APPS_SCRIPT_ALLOW_REMOTE_DRIFT` — it disarms the guard
  for everything.
- **Editing the live Apps Script project is not a way to ship.** GitHub `main`
  is the source of truth; the next merge overwrites the editor.
- **Never push to `main` directly** — develop on a branch and open a PR.
- **Before a live financial change:** `create_backup`, snapshot via
  `get_omad_data`, make the change, then diff the snapshot and confirm tenant
  balances are identical. Reverse test records; never delete audit history.

### Rollback levers

| Situation | Action |
|---|---|
| V2 misbehaving | `rollback_omad_migration` — the legacy sheet is intact |
| Bad backend deploy | Re-run CI on a known-good commit; the deployment id never changes |
| Bad frontend deploy | Cloudflare Pages keeps every deployment; roll back in the dashboard |
| Supabase misbehaving | Sozlamalar → Tizim → "Google Sheets'ga Qaytish" (`rollback_supabase_storage`); entries made on Supabase stay there. Before the settings move it works even when the database is unreachable; after it, it needs the database to delete `__PROPERTIES_READY` first and changes nothing if it cannot (the Edge function would otherwise keep serving) |
| One action misbehaving on the Edge function | remove it from `EDGE_NATIVE_ACTIONS` (one `app_properties` row): Apps Script answers it again within 15 s |
| The Edge function misbehaving | set `EDGE_NATIVE_ACTIONS` to empty (everything forwarded), or delete `__PROPERTIES_READY` (`move_properties_to_script`); the pages fall back to Apps Script by themselves if the function is gone |
| The bot on the Edge function misbehaving | point the webhook back at `/exec` (Telegram sozlamalari → Webhook) and remove `telegram` from the list |
| The jobs on the Edge function misbehaving | remove `jobs` from the list: the Apps Script trigger takes them back on its next tick |
| One device should not use the Edge function | `localStorage.mbm_backend = 'apps-script'` in that browser |

## 14. Live state

Operational state snapshot, rechecked read-only on **2026-08-17**; the store
and trigger rows on **2026-11-13** (Supabase edge logs and `system_config`):

| | |
|---|---|
| Active transaction sheet | **`Omad_Transactions_V2`** — the append-only ledger, cut over 2026-08-12 |
| Migration state | `cutover` (fallback year `2026`) |
| Legacy sheet | `Omad_Transactions`, intact, 226 rows |
| Frontend | Cloudflare Pages, auto-deploying `main` |
| Anonymous access | closed — `doGet` reads nothing |
| Telegram | webhook on the active deployment with a URL secret. The edge logs show **two** scheduler runs every 5 minutes (about :x0:36 and :x2:48), so a second trigger — most likely the retired `processTaskSchedules` — is still installed; only `processPendingTelegramJobs` is needed (the owner removes the other in the editor) |
| Mini App | menu button installed and verified |
| Web sign-in | username + password, server-verified, 30-day signed session |
| Store | **Supabase** since 2026-11-02 20:34 UTC (`Omad_Storage_Cutover_At`); project `mybizmanager`, region us-east-1. The spreadsheet holds the pre-move copy |
| Edge function | **answers nothing itself yet** (rechecked 2026-12-30). On the live project it is deployed, its four migrations are applied (2026-11-16) and it forwards every request to Apps Script: the settings are still in Script Properties until the owner presses "Sozlamalarni bazaga" (Tizim → Supabase). On the test project `mybizmanager-staging` it serves everything, verified there end to end by CI on synthetic data (`scripts/edge-staging.js`): reads 0.15–0.25 s, a write 0.35 s, sign-in 0.45 s as measured from a US runner, cold boot 25 ms, `pg_cron` → function every 5 minutes answering 200. The rollout runbook is in `docs/DEPLOYMENT.md` |
| Voice entry | **live** since 2026-11-30 (PR #59, merged 07:48 UTC, deployed 07:53 UTC). Both keys are entered: "Tekshirish" answered "Claude API ishlayapti" (2026-11-30), and the first real voice message (11:34 UTC) reached Gemini, which answered 503 "high demand" for `gemini-3.8-flash`; the owner reports `gemini-3.5-flash`, set by hand, gave the same. A recording has not yet been heard end to end |
| Reports for entries made with SQL | **live** since 2026-12-30 13:35 UTC (PR #61; `20261230150000_report_direct_ledger_writes.sql` applied by `migrate-production`). Confirmed the same day on real entries: 7 written with SQL gave 7 group messages on the next worker run, one per `entry_group_id`, two-currency entries included. Entries made before it are not reported afterwards |

Account records and the session-signing secret are live Script Properties, not
repository state, so this document does not claim whether a one-time password
setup is pending. Sozlamalar → 🗄️ Tizim → Foydalanuvchilar is the operator
surface for account setup/rotation. A code deployment never rewrites
`OMAD_USERS` or `OMAD_SESSION_SECRET`.

Hosting, project ids and the deployment id are in `docs/DEPLOYMENT.md` — the
one place that records them. If a change makes any of this untrue, update it
there and here.

## Documentation map

Five documents, each authoritative for one thing (plus `supabase/README.md`
for the database's own files). Nothing else in this
repository is project documentation.

| File | What it is |
|---|---|
| **`docs/APP_BRIEF.md`** (this file) | Orientation: what the app is, its rules, gates, jobs and preserved decisions. Read first. |
| `docs/ARCHITECTURE.md` | Design reference: sheet schemas, data shapes, the API surface, and why each mechanism is shaped the way it is. |
| `docs/DEPLOYMENT.md` | The CI pipeline, its one-time secrets, where everything is hosted, and how to roll back. |
| `docs/TASKS.md` | Deep reference for the task module. |
| `docs/TELEGRAM_SETUP.md` | Operator guide for bot, webhook, group and Mini App setup (Uzbek). |

`CLAUDE.md` says how to work here; `.claude/skills/implement/` is the change
workflow. `README.md` is a short entry point, not a second brief.

Completed plans, migration runbooks, session handovers and the 2026-04
diagnostic snapshots have been removed — git history holds them, and the rules
worth keeping from them live in the documents above.
