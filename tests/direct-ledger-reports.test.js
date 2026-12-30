'use strict';

/**
 * Entries written straight into the database (SQL, not the app's API) reach the
 * Telegram group: the owner records rents through ChatGPT, which is connected
 * to the Supabase project and inserts ledger rows itself.
 *
 *   1. the trigger of supabase/migrations/*_report_direct_ledger_writes.sql, on a
 *      real
 *      PostgreSQL server started for this file. The in-memory database of the
 *      other tests stands for the REST API, where the trigger never fires;
 *   2. what the worker makes of the jobs that trigger queues.
 *
 * (1) needs the server binaries. GitHub's Ubuntu runners have them; where they
 * are missing those tests are reported as skipped, never as passed. The test
 * project checks the same thing on Supabase itself (scripts/edge-staging.js).
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadScript } = require('./gas-harness');

const MIGRATIONS = path.join(__dirname, '..', 'supabase', 'migrations');

// ------------------------------------------------------ a PostgreSQL server

function serverBinaries() {
  const root = '/usr/lib/postgresql';
  const found = (fs.existsSync(root) ? fs.readdirSync(root) : [])
    .filter(version => Number(version) >= 14 && fs.existsSync(path.join(root, version, 'bin', 'initdb')))
    .sort((a, b) => Number(b) - Number(a));
  return found.length ? path.join(root, found[0], 'bin') : null;
}

/** Starts a private server with the live schema; `null` where there is none to start. */
function startDatabase() {
  const bin = serverBinaries();
  if (!bin) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbm-pg-'));
  // PostgreSQL refuses to run as root, which is what a container is.
  const as = {};
  if (process.getuid && process.getuid() === 0) {
    as.uid = Number(execFileSync('id', ['-u', 'postgres']));
    as.gid = Number(execFileSync('id', ['-g', 'postgres']));
    fs.chownSync(dir, as.uid, as.gid);
  }
  const run = (name, args, extra) => execFileSync(path.join(bin, name), args,
    Object.assign({ cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }, as, extra));
  const data = path.join(dir, 'data');
  run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync']);
  run('pg_ctl', ['-D', data, '-w', '-l', path.join(dir, 'log'),
    '-o', "-k '" + dir + "' -c listen_addresses='' -c fsync=off", 'start'], { stdio: 'ignore' });

  const db = {
    /** One script in one session, as the given login; the last lines it prints. */
    sql(text, user = 'postgres') {
      return run('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-U', user, '-d', 'postgres', '-f', '-'],
        { input: text }).trim();
    },
    rows(query) {
      return JSON.parse(db.sql('select coalesce(json_agg(q), \'[]\'::json) from (' + query + ') q'));
    },
    stop() {
      try { run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); } catch (error) { /* gone already */ }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  try {
    // The roles a Supabase project has: PostgREST logs in as `authenticator`
    // and acts as `service_role`.
    db.sql('create role anon; create role authenticated; create role service_role bypassrls; ' +
      'create role authenticator login noinherit; grant service_role to authenticator;');
    fs.readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql')).sort().forEach(name => {
      const body = fs.readFileSync(path.join(MIGRATIONS, name), 'utf8');
      // pg_cron and pg_net are Supabase's, not a stock server's.
      if (!/create extension/i.test(body)) db.sql('begin;\n' + body + '\n;commit;');
    });
    db.sql('grant usage on schema public to service_role; ' +
      'grant all on all tables in schema public to service_role; grant all on all sequences in schema public to service_role;');
  } catch (error) {
    db.stop();
    throw error;
  }
  return db;
}

const db = startDatabase();
test.after(() => { if (db) db.stop(); });
const withDatabase = { skip: db ? false : 'no PostgreSQL server binaries on this machine' };

const quote = value => "'" + String(value).replace(/'/g, "''") + "'";

/** An INSERT the way ChatGPT writes one: every column spelled out. */
function insertRow(id, overrides = {}) {
  const row = Object.assign({
    id, request_id: id + '_req', created_at: '2026-12-01 11:24:00+05', created_by: 'chatgpt_import', source: 'Web',
    period: '2026-12', tenant: 'Ofis B', type: 'Income', amount: 3000000, currency: 'UZS', rate_buy: 12000,
    rate_sell: 12100, rate_used: 1, rate_type: 'none', amount_uzs: 3000000, method: 'Naqd', comment: 'ijara',
    status: 'Active', related_id: '', telegram_msg_id: '', schema_version: 2, entry_group_id: 'grp_' + id, entry_kind: ''
  }, overrides);
  const names = Object.keys(row);
  return 'insert into public.omad_transactions_v2 (' + names.join(', ') + ') values (' +
    names.map(name => quote(row[name])).join(', ') + ');';
}

const retire = (id, status) =>
  'update public.omad_transactions_v2 set status = ' + quote(status) + ', updated_at = now() where id = ' + quote(id) + ';';

/** The jobs queued for a related id, oldest first, payload parsed. */
function jobsFor(relatedId) {
  return db.rows('select type, status, payload_json, attempts, last_error, next_attempt_at <= now() as due from public.omad_job_queue ' +
    'where related_id = ' + quote(relatedId) + ' order by seq')
    .map(job => Object.assign(job, { payload: JSON.parse(job.payload_json) }));
}

const jobCount = () => Number(db.sql('select count(*) from public.omad_job_queue'));

/** Sends what is queued, as the worker would: the message id goes on the group's rows. */
function deliver(relatedId, messageId) {
  db.sql('update public.omad_job_queue set status = \'Completed\' where related_id = ' + quote(relatedId) + ';' +
    'update public.omad_transactions_v2 set telegram_msg_id = ' + quote(messageId) + " where status = 'Active' and entry_group_id = " + quote(relatedId) + ';');
}

// ----------------------------------------------------------- 1. the trigger

test('an entry inserted with SQL queues one report, due at once', withDatabase, () => {
  db.sql('do $$ begin ' + insertRow('one') + ' end $$;');
  const jobs = jobsFor('grp_one');
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].type, 'omad_transaction_report');
  assert.strictEqual(jobs[0].status, 'Pending');
  assert.strictEqual(jobs[0].attempts, 0);
  assert.strictEqual(jobs[0].last_error, '');
  assert.strictEqual(jobs[0].due, true);
  assert.deepStrictEqual(jobs[0].payload, { groupId: 'grp_one', baseId: 'one', messageId: '' });
});

test('several rents in one script are one report each; the rows of a group share one', withDatabase, () => {
  db.sql('do $$ begin ' +
    insertRow('rent_a') + insertRow('rent_b') +
    insertRow('pair_in', { entry_group_id: 'grp_pair', entry_kind: 'tenant_paid_expense' }) +
    insertRow('pair_out', { entry_group_id: 'grp_pair', entry_kind: 'tenant_paid_expense', type: 'Expense', tenant: 'Umumiy Naqd Puldan' }) +
    ' end $$;');
  assert.strictEqual(jobsFor('grp_rent_a').length, 1);
  assert.strictEqual(jobsFor('grp_rent_b').length, 1);
  assert.strictEqual(jobsFor('grp_pair').length, 1);
});

test('a row without a group id is reported by its own id', withDatabase, () => {
  db.sql(insertRow('ungrouped', { entry_group_id: '' }));
  assert.deepStrictEqual(jobsFor('ungrouped').map(job => job.payload), [{ groupId: '', baseId: 'ungrouped', messageId: '' }]);
});

test('a correction edits the message the group already has, whichever statement comes first', withDatabase, () => {
  db.sql(insertRow('fix_1'));
  deliver('grp_fix_1', '901');
  // The replacement first, carrying the message id; then the old row retired.
  db.sql('begin;' + insertRow('fix_2', { entry_group_id: 'grp_fix_1', related_id: 'fix_1', telegram_msg_id: '901', amount: 3500000, amount_uzs: 3500000 }) +
    retire('fix_1', 'Corrected') + 'commit;');
  // The old row first, and the message id forgotten.
  deliver('grp_fix_1', '901');
  db.sql('begin;' + retire('fix_2', 'Corrected') + insertRow('fix_3', { entry_group_id: 'grp_fix_1', related_id: 'fix_2' }) + 'commit;');

  const jobs = jobsFor('grp_fix_1');
  assert.deepStrictEqual(jobs.map(job => job.type), ['omad_transaction_report', 'omad_transaction_report', 'omad_transaction_report']);
  assert.deepStrictEqual(jobs.map(job => job.payload.messageId), ['', '901', '901']);
});

test('an entry moved to a new group takes the old message away and sends its own', withDatabase, () => {
  db.sql(insertRow('move_old'));
  deliver('grp_move_old', '902');
  db.sql('begin;' + retire('move_old', 'Corrected') + insertRow('move_new', { related_id: 'move_old' }) + 'commit;');
  assert.deepStrictEqual(jobsFor('grp_move_old').slice(1).map(job => [job.type, job.payload]),
    [['omad_transaction_delete_report', { messageId: '902', unlessActive: true }]]);
  assert.deepStrictEqual(jobsFor('grp_move_new').map(job => job.payload.messageId), ['']);
});

test('a message carried over to the new group is edited there, not deleted', withDatabase, () => {
  db.sql(insertRow('carry_old'));
  deliver('grp_carry_old', '903');
  db.sql('begin;' + retire('carry_old', 'Corrected') + insertRow('carry_new', { related_id: 'carry_old', telegram_msg_id: '903' }) + 'commit;');
  assert.strictEqual(jobsFor('grp_carry_old').length, 1, 'only its first report');
  assert.deepStrictEqual(jobsFor('grp_carry_new').map(job => job.payload.messageId), ['903']);
});

test('a cancelled entry has its message deleted; one never reported has nothing to delete', withDatabase, () => {
  db.sql(insertRow('gone'));
  deliver('grp_gone', '904');
  db.sql(retire('gone', 'Cancelled'));
  assert.deepStrictEqual(jobsFor('grp_gone').slice(1).map(job => [job.type, job.payload]),
    [['omad_transaction_delete_report', { messageId: '904', unlessActive: true }]]);

  db.sql('set mbm.ledger_reports = \'off\';' + insertRow('silent'));
  const before = jobCount();
  db.sql(retire('silent', 'Void'));
  assert.strictEqual(jobCount(), before);
});

test('cancelling a row and adding its replacement in one script edits the message', withDatabase, () => {
  db.sql(insertRow('swap_1', { entry_group_id: 'grp_swap' }));
  deliver('grp_swap', '905');
  db.sql('begin;' + retire('swap_1', 'Cancelled') + insertRow('swap_2', { entry_group_id: 'grp_swap' }) + 'commit;');
  assert.deepStrictEqual(jobsFor('grp_swap').map(job => [job.type, job.payload.messageId]),
    [['omad_transaction_report', ''], ['omad_transaction_report', '905']]);
});

test('a group id filled in later in the same script is the one the report goes by', withDatabase, () => {
  db.sql('begin;' + insertRow('late_b', { entry_group_id: 'grp_late' }) + insertRow('late_a', { entry_group_id: '' }) +
    "update public.omad_transactions_v2 set entry_group_id = 'grp_late' where id = 'late_a'; commit;");
  assert.strictEqual(jobsFor('grp_late').length, 1);
  assert.strictEqual(jobsFor('grp_late')[0].payload.groupId, 'grp_late');
  assert.deepStrictEqual(jobsFor('late_a'), []);
});

test("the app's own writes queue nothing here: it reports them itself", withDatabase, () => {
  const before = jobCount();
  const row = JSON.parse(db.sql("select to_jsonb(t) - 'seq' from public.omad_transactions_v2 t where id = 'one'"));
  Object.assign(row, { id: 'app_1', request_id: 'app_1_req', entry_group_id: 'grp_app_1' });
  const ops = JSON.stringify([{ op: 'insert', table: 'omad_transactions_v2', rows: [row] }]);
  // PostgREST: logged in as authenticator, acting as service_role; one insert
  // through mbm_apply and one plain, then a cancellation.
  db.sql('begin; set local role service_role;' +
    'select public.mbm_apply(' + quote(ops) + '::jsonb);' + insertRow('app_2') + retire('app_1', 'Cancelled') + 'commit;', 'authenticator');
  assert.strictEqual(db.sql("select count(*) from public.omad_transactions_v2 where id in ('app_1', 'app_2')"), '2');
  assert.strictEqual(jobCount(), before);
});

test('what the worker itself writes on a row -- the message id -- queues nothing', withDatabase, () => {
  const before = jobCount();
  db.sql("update public.omad_transactions_v2 set telegram_msg_id = '906' where id = 'rent_a'");
  assert.strictEqual(jobCount(), before);
});

test('rows can be written without a report, for that transaction only', withDatabase, () => {
  const before = jobCount();
  db.sql("begin; set local mbm.ledger_reports = 'off';" + insertRow('restored') + 'commit;');
  assert.strictEqual(jobCount(), before);
  db.sql("begin; set local mbm.ledger_reports = 'off'; commit;" + insertRow('not_restored'));
  assert.strictEqual(jobCount(), before + 1);
});

test('an entry that is rolled back is never reported', withDatabase, () => {
  const before = jobCount();
  assert.throws(() => db.sql('do $$ begin ' + insertRow('undone') + " raise exception 'changed my mind'; end $$;"), /changed my mind/);
  assert.strictEqual(jobCount(), before);
});

test('a report that cannot be queued never stops the entry, and is on the debug log', withDatabase, () => {
  db.sql('alter table public.omad_job_queue rename to omad_job_queue_away;');
  try {
    db.sql(insertRow('still_saved'));
  } finally {
    db.sql('alter table public.omad_job_queue_away rename to omad_job_queue;');
  }
  assert.strictEqual(db.sql("select count(*) from public.omad_transactions_v2 where id = 'still_saved'"), '1');
  const [entry] = db.rows("select details from public.telegram_debug_log where event = 'direct_ledger_report_not_queued'");
  assert.strictEqual(JSON.parse(entry.details).id, 'still_saved');
});

test('not even when the debug log cannot be written either', withDatabase, () => {
  db.sql('alter table public.omad_job_queue rename to omad_job_queue_away; alter table public.telegram_debug_log rename to telegram_debug_log_away;');
  try {
    db.sql(insertRow('saved_anyway'));
  } finally {
    db.sql('alter table public.omad_job_queue_away rename to omad_job_queue; alter table public.telegram_debug_log_away rename to telegram_debug_log;');
  }
  assert.strictEqual(db.sql("select count(*) from public.omad_transactions_v2 where id = 'saved_anyway'"), '1');
});

// ------------------------------------------------------------ 2. the worker

const GROUP_ID = '-1001234567890';
const LEDGER_HEADER = [
  'ID', 'Request_ID', 'Created_At', 'Updated_At', 'Created_By', 'Source', 'Period',
  'Tenant', 'Type', 'Amount', 'Currency', 'Rate_Buy', 'Rate_Sell', 'Rate_Used',
  'Rate_Type', 'Amount_UZS', 'Method', 'Comment', 'Status', 'Related_ID',
  'Telegram_Msg_ID', 'Schema_Version', 'Entry_Group_ID', 'Entry_Kind'
];
const JOB_HEADER = [
  'Job_ID', 'Related_ID', 'Type', 'Payload_JSON', 'Status',
  'Attempts', 'Next_Attempt_At', 'Last_Error', 'Created_At', 'Completed_At'
];

function ledgerRow(id, tenant, amount, group, messageId = '') {
  return [id, id + '_req', '2026-12-01T06:24:00.000Z', '', 'chatgpt_import', 'Web', '2026-12', tenant, 'Income',
    amount, 'UZS', 12000, 12100, 1, 'none', amount, 'Naqd', 'ijara', 'Active', '', messageId, 2, group, ''];
}

/** The backend with these ledger rows and one job as the trigger writes it. */
function worker(ledger, payload, fetch, type = 'omad_transaction_report', storage) {
  const past = new Date(Date.now() - 60000).toISOString();
  return loadScript({
    fetch,
    storage,
    properties: { TELEGRAM_BOT_TOKEN: '123456789:AAFakeTokenForTestsOnly_0123456789abcd', TELEGRAM_GROUP_CHAT_ID: GROUP_ID },
    sheets: {
      System_Config: [
        ['Type', 'Data JSON'],
        ['Omad_Rates', JSON.stringify({ '2026-12': { buy: 12000, sell: 12100 } })],
        ['Omad_Tenants', JSON.stringify([
          { name: "Do'kon A", defaultRent: 6000000, currency: 'UZS', active: true },
          { name: 'Ofis B', defaultRent: 4000000, currency: 'UZS', active: true }])],
        ['Omad_Active_Transactions_Sheet', 'Omad_Transactions_V2']
      ],
      Omad_Transactions_V2: [LEDGER_HEADER].concat(ledger),
      Omad_Job_Queue: [JOB_HEADER,
        ['job_sql_1', payload.groupId || 'grp_x', type, JSON.stringify(payload), 'Pending', 0, past, '', past, '']]
    }
  });
}

const onlyJob = gas => gas.__spreadsheet.getSheetByName('Omad_Job_Queue').getDataRange().getValues()[1];
const messageIds = gas => gas.__spreadsheet.getSheetByName('Omad_Transactions_V2').getDataRange().getValues().slice(1).map(row => String(row[20]));

test('the queued job sends the usual report and stamps the message on the rows', () => {
  const gas = worker([ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_sql')], { groupId: 'grp_sql', baseId: 'sql_1', messageId: '' });
  gas.runTimedJobs_();
  assert.strictEqual(gas.__sentMessages.length, 1);
  assert.strictEqual(String(gas.__sentMessages[0].chat_id), GROUP_ID);
  assert.match(gas.__sentMessages[0].text, /YANGI KIRIM/);
  assert.match(gas.__sentMessages[0].text, /Obyekt: Do'kon A\n/);
  assert.strictEqual(onlyJob(gas)[4], 'Completed');
  assert.deepStrictEqual(messageIds(gas), ['555']);
});

test('one transfer that paid two rents names both tenants over their common total', () => {
  const gas = worker([
    ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_both'),
    ledgerRow('sql_2', 'Ofis B', 4000000, 'grp_both')
  ], { groupId: 'grp_both', baseId: 'sql_1', messageId: '' });
  gas.runTimedJobs_();
  assert.strictEqual(gas.__sentMessages.length, 1);
  assert.match(gas.__sentMessages[0].text, /Obyekt: Do'kon A, Ofis B\n/);
  assert.match(gas.__sentMessages[0].text, /Jami: 10\D?000\D?000 UZS/);
  assert.deepStrictEqual(messageIds(gas), ['555', '555']);
});

test('one tenant paying in two parts is still named once', () => {
  const gas = worker([
    ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_parts'),
    ledgerRow('sql_2', "Do'kon A", 1000000, 'grp_parts')
  ], { groupId: 'grp_parts', baseId: 'sql_1', messageId: '' });
  gas.runTimedJobs_();
  assert.match(gas.__sentMessages[0].text, /Obyekt: Do'kon A\n/);
});

function telegramRefusing(description) {
  return () => ({
    getResponseCode: () => 400,
    getContentText: () => JSON.stringify({ ok: false, error_code: 400, description })
  });
}

test('an edit that would change nothing is done, not failed', () => {
  const gas = worker([ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_same')],
    { groupId: 'grp_same', baseId: 'sql_1', messageId: '777' },
    telegramRefusing('Bad Request: message is not modified: specified new message content is exactly the same'));
  gas.runTimedJobs_();
  assert.strictEqual(onlyJob(gas)[4], 'Completed');
  assert.deepStrictEqual(messageIds(gas), ['777'], 'and the message is on the new row');
});

test('any other refusal of an edit is still retried', () => {
  const gas = worker([ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_err')],
    { groupId: 'grp_err', baseId: 'sql_1', messageId: '777' }, telegramRefusing('Bad Request: chat not found'));
  gas.runTimedJobs_();
  assert.strictEqual(onlyJob(gas)[4], 'Pending');
  assert.strictEqual(Number(onlyJob(gas)[5]), 1);
});

/** Telegram where every edit finds its message gone and everything else works. */
function telegramWithoutTheMessage(calls) {
  return url => {
    const method = String(url).split('/').pop();
    calls.push(method);
    return method === 'editMessageText'
      ? { getResponseCode: () => 400, getContentText: () => JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: message to edit not found' }) }
      : { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, result: { message_id: 556 } }) };
  };
}

test('an entry whose message was deleted gets a new one', () => {
  const calls = [];
  const gas = worker([ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_lost', '777')],
    { groupId: 'grp_lost', baseId: 'sql_1', messageId: '777' }, telegramWithoutTheMessage(calls));
  gas.runTimedJobs_();
  assert.deepStrictEqual(calls, ['editMessageText', 'sendMessage']);
  assert.strictEqual(onlyJob(gas)[4], 'Completed');
  assert.deepStrictEqual(messageIds(gas), ['556']);
});

/** Runs one deletion job against one active row; what was asked of Telegram. */
function callsForDeletion(rowMessageId, payload) {
  const calls = [];
  const gas = worker([ledgerRow('sql_2', "Do'kon A", 6000000, 'grp_live', rowMessageId)], payload,
    telegramWithoutTheMessage(calls), 'omad_transaction_delete_report');
  gas.runTimedJobs_();
  assert.strictEqual(onlyJob(gas)[4], 'Completed');
  return calls;
}

test('a deletion the database queued is dropped once an active row carries the message', () => {
  assert.deepStrictEqual(callsForDeletion('777', { messageId: '777', unlessActive: true }), []);
});

test('and carried out when none does; one the app asked for is never second-guessed', () => {
  assert.deepStrictEqual(callsForDeletion('778', { messageId: '777', unlessActive: true }), ['deleteMessage']);
  assert.deepStrictEqual(callsForDeletion('777', { messageId: '777' }), ['deleteMessage']);
});

/** A deletion of message 777 with a cancelled row that carried it and an active one that does not. */
function callsForReplacement(group) {
  const calls = [];
  const retired = ledgerRow('sql_1', "Do'kon A", 6000000, group, '777');
  retired[18] = 'Cancelled';
  const gas = worker([retired, ledgerRow('sql_2', "Do'kon A", 6000000, group)], { messageId: '777', unlessActive: true },
    telegramWithoutTheMessage(calls), 'omad_transaction_delete_report');
  gas.runTimedJobs_();
  assert.strictEqual(onlyJob(gas)[4], 'Completed');
  return calls;
}

test('a replacement whose report is still running elsewhere keeps the message', () => {
  // Claimed before this run took the lock: it may be editing 777 right now, and
  // has not stamped it on its row yet.
  assert.deepStrictEqual(callsForReplacement('grp_swap'), []);
});

test('rows without a group id are not taken for one group because their ids look alike', () => {
  assert.deepStrictEqual(callsForReplacement(''), ['deleteMessage']);
});

test('nor when the row took the message over while the same run was busy with an earlier report', () => {
  // The run keeps each table it has read. The first job reads the ledger; the
  // replacement is committed, and reported by another run, while that job's
  // message is on its way; only then does this run reach the deletion.
  const calls = [];
  let database = null;
  const gas = worker([ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_first')],
    { groupId: 'grp_first', baseId: 'sql_1', messageId: '' }, url => {
      const method = String(url).split('/').pop();
      calls.push(method);
      if (method === 'sendMessage') {
        const ledger = database.rows.omad_transactions_v2;
        ledger.push(Object.assign({}, ledger[0], {
          seq: ledger[0].seq + 1, id: 'sql_2', request_id: 'sql_2_req', entry_group_id: 'grp_replaced', telegram_msg_id: '777'
        }));
      }
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, result: { message_id: 556 } }) };
    }, 'omad_transaction_report', 'supabase');
  database = gas.__supabase;
  const jobs = database.rows.omad_job_queue;
  jobs.push(Object.assign({}, jobs[0], {
    seq: jobs[0].seq + 1, job_id: 'job_sql_2', related_id: 'grp_replaced',
    type: 'omad_transaction_delete_report', payload_json: JSON.stringify({ messageId: '777', unlessActive: true })
  }));

  gas.runTimedJobs_();
  assert.deepStrictEqual(calls, ['sendMessage'], 'the message of the active entry stays');
  assert.deepStrictEqual(database.rows.omad_job_queue.map(job => job.status), ['Completed', 'Completed']);
  assert.deepStrictEqual(database.rows.omad_transactions_v2.map(row => row.telegram_msg_id), ['556', '777']);
});

/** A group chat that knows which messages it has; `beforeDelete` runs while a deletion is on its way. */
function groupChat(messages, beforeDelete) {
  const chat = new Set(messages);
  const answer = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
  const fetch = (url, params) => {
    const method = String(url).split('/').pop();
    const id = String(JSON.parse(params.payload).message_id);
    if (method === 'deleteMessage') {
      beforeDelete(chat);
      chat.delete(id);
      return answer(200, { ok: true, result: true });
    }
    if (method === 'editMessageText') {
      return chat.has(id) ? answer(200, { ok: true, result: { message_id: Number(id) } })
        : answer(400, { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' });
    }
    chat.add('778');
    return answer(200, { ok: true, result: { message_id: 778 } });
  };
  return { chat, fetch };
}

/** The database with a cancelled row that carried message 777 and the deletion queued for it. */
function deletionOf777(fetch) {
  const retired = ledgerRow('sql_1', "Do'kon A", 6000000, 'grp_gone', '777');
  retired[18] = 'Cancelled';
  const gas = worker([retired], { messageId: '777', unlessActive: true }, fetch, 'omad_transaction_delete_report', 'supabase');
  return { gas, database: gas.__supabase };
}

/** Commits a replacement in the group together with its report job, as the trigger does. */
function commitReplacement(database, jobStatus) {
  const [retired] = database.rows.omad_transactions_v2;
  const [deletion] = database.rows.omad_job_queue;
  const row = Object.assign({}, retired, { seq: retired.seq + 1, id: 'sql_2', request_id: 'sql_2_req', status: 'Active', telegram_msg_id: '' });
  const report = Object.assign({}, deletion, {
    seq: deletion.seq + 1, job_id: 'job_sql_2', type: 'omad_transaction_report', status: jobStatus, next_attempt_at: new Date().toISOString(),
    payload_json: JSON.stringify({ groupId: 'grp_gone', baseId: 'sql_2', messageId: '777' })
  });
  database.rows.omad_transactions_v2.push(row);
  database.rows.omad_job_queue.push(report);
  return { row, report };
}

test('a report another run claimed before the deletion took the lock keeps its message', () => {
  // The other run edits at the worst moment there is: while the deletion is on
  // its way, or, when nothing is deleted, once this run is over.
  let replacement = null;
  const otherRunFinishes = chat => {
    if (replacement.report.status === 'Completed') return;
    assert.ok(chat.has('777'), 'the message is there to be edited');
    replacement.row.telegram_msg_id = '777';
    replacement.report.status = 'Completed';
  };
  const { chat, fetch } = groupChat(['777'], otherRunFinishes);
  const { gas, database } = deletionOf777(fetch);
  replacement = commitReplacement(database, 'Processing');

  gas.runTimedJobs_();
  otherRunFinishes(chat);
  gas.runTimedJobs_();
  assert.deepStrictEqual(database.rows.omad_job_queue.map(job => job.status), ['Completed', 'Completed']);
  assert.deepStrictEqual(Array.from(chat), ['777']);
  assert.strictEqual(database.rows.omad_transactions_v2[1].telegram_msg_id, '777', 'the active entry has the message that is in the chat');
});

test('no other run can report the replacement between the check and the deletion', () => {
  let database = null;
  let otherRunGotIn = null;
  const rpc = (name, args) => JSON.parse(database.handle(database.url + '/rest/v1/rpc/' + name, {
    method: 'post', headers: { apikey: database.key, 'Content-Type': 'application/json' }, payload: JSON.stringify(args)
  }).getContentText() || 'null');

  // The replacement is committed while the deletion is on its way, and another
  // run tries to work its report off.
  const { chat, fetch } = groupChat(['777'], () => {
    if (otherRunGotIn !== null) return;
    const { row, report } = commitReplacement(database, 'Pending');
    // What a claim starts with (claimDueJobs_).
    otherRunGotIn = rpc('mbm_lock', { p_owner: 'x_other_run', p_ttl_ms: 90000, p_wait_ms: 0 }).acquired === true;
    if (!otherRunGotIn) return;
    row.telegram_msg_id = '777';
    report.status = 'Completed';
    rpc('mbm_unlock', { p_owner: 'x_other_run' });
  });
  const started = deletionOf777(fetch);
  database = started.database;

  started.gas.runTimedJobs_();
  started.gas.runTimedJobs_();
  assert.strictEqual(otherRunGotIn, false, 'the other run has to wait');
  assert.deepStrictEqual(database.rows.omad_job_queue.map(job => job.status), ['Completed', 'Completed']);
  assert.deepStrictEqual(Array.from(chat), ['778']);
  assert.strictEqual(database.rows.omad_transactions_v2[1].telegram_msg_id, '778', 'the active entry has the message that is in the chat');
  assert.deepStrictEqual(database.rows.app_lease || [], [], 'and the lock is free again');
});
