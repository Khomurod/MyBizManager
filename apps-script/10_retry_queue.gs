// ============================================================
// Retry queue
// ------------------------------------------------------------
// Reporting is never on the critical path of a financial write. Jobs are queued
// after the record is committed and retried with backoff.
// ============================================================

// 5d. RETRY QUEUE (Google Sheets backed)
// ------------------------------------------
// Telegram reporting is never on the critical path of a financial write. Jobs
// are queued after the record is committed and retried with backoff.
// ==========================================
var JOB_QUEUE_SHEET = "Omad_Job_Queue";

var JOB_QUEUE_HEADER = [
  "Job_ID", "Related_ID", "Type", "Payload_JSON", "Status",
  "Attempts", "Next_Attempt_At", "Last_Error", "Created_At", "Completed_At"
];

var JOB_STATUS_PENDING = "Pending";

var JOB_STATUS_PROCESSING = "Processing";

var JOB_STATUS_COMPLETED = "Completed";

var JOB_STATUS_FAILED = "Failed";

var JOB_MAX_ATTEMPTS = 5;

var JOB_RETRY_BASE_SECONDS = 30;

// Deliberately one. A save returns as soon as the financial record is safely
// stored; at most one queued report rides along, and the time-driven trigger
// picks up everything else. Draining the whole queue inline would make the
// user wait for work they do not care about.
var JOB_QUEUE_INLINE_BATCH = 1;

var JOB_QUEUE_MANUAL_BATCH = 25;

var JOB_PROCESSING_TIMEOUT_MS = 5 * 60 * 1000;

function jobQueueSheet_(doc) {
  var sheet = doc.getSheetByName(JOB_QUEUE_SHEET) || doc.insertSheet(JOB_QUEUE_SHEET);
  if (sheet.getLastRow() === 0) sheet.appendRow(JOB_QUEUE_HEADER);
  return sheet;
}

/**
 * True when an identical piece of work is already waiting.
 *
 * Asking twice for the same group message to be deleted is one instruction,
 * not two: the second job could only ever find the message already gone.
 *
 * "Identical" is judged on the keys the *enqueuer* supplied, not on the whole
 * stored payload, because a job's payload grows while it runs:
 * `markJobDelivered_` writes what came back onto the same row. Comparing the
 * exact JSON therefore stopped recognising a job the moment it got that far,
 * and for `task_proof_prompt` this function is the only thing standing between
 * a redelivered Telegram webhook and a second ForceReply in the group -- that
 * job has no slot marker and no `Notified_At` to fall back on. A stored job
 * carrying extra keys is still the same instruction.
 */
function hasPendingJob_(doc, type, relatedId, payload) {
  var read = readJobRows_(doc);
  var pending = [];
  for (var i = 0; i < read.rows.length; i++) {
    var job = read.rows[i];
    if (job.status === JOB_STATUS_PENDING || job.status === JOB_STATUS_PROCESSING) pending.push(job);
  }
  var match = matchingPendingJob_(pending, String(type), String(relatedId || ""), payload || {});
  return match ? match.jobId : "";
}

/**
 * The already-queued job this instruction matches, or null.
 *
 * Compares the keys the *enqueuer* supplied and no others, for the reason
 * `hasPendingJob_` explains: a job's stored payload grows once it has run.
 */
function matchingPendingJob_(pending, type, relatedId, payload) {
  var names = Object.keys(payload || {});
  for (var i = 0; i < pending.length; i++) {
    var job = pending[i];
    if (job.type !== type || job.relatedId !== relatedId) continue;
    var stored = job.payload || {};
    var same = true;
    for (var n = 0; n < names.length; n++) {
      if (JSON.stringify(stored[names[n]]) !== JSON.stringify(payload[names[n]])) { same = false; break; }
    }
    if (same) return job;
  }
  return null;
}

function enqueueJob_(doc, type, relatedId, payload) {
  // Deduplicated before it is written, so a repeated instruction cannot leave
  // a second job behind to fail on its own.
  var duplicate = hasPendingJob_(doc, type, relatedId, payload);
  if (duplicate) return duplicate;

  var sheet = jobQueueSheet_(doc);
  var jobId = "job_" + new Date().getTime() + "_" + sheet.getLastRow();
  sheet.appendRow([
    jobId,
    String(relatedId || ""),
    String(type),
    JSON.stringify(payload || {}),
    JOB_STATUS_PENDING,
    0,
    new Date().toISOString(),
    "",
    new Date().toISOString(),
    ""
  ]);
  return jobId;
}

/**
 * Queues several jobs against one read of the queue and one write.
 *
 * `enqueueJob_` reads the whole queue to deduplicate, and that queue is never
 * pruned -- so looping it over the fifty entries of a bulk submission is fifty
 * full-sheet reads and fifty appends, after the money has already been written
 * and while the person is waiting. The dedup rule is unchanged: it is applied
 * once against the rows already stored, and again within this batch itself, so
 * two identical instructions in one call still produce one job.
 *
 * @param {Array} jobs  `{ type, relatedId, payload }`, in order
 * @return {Array<string>} the job id for each, aligned with the input
 */
function enqueueJobsBatch_(doc, jobs) {
  var wanted = jobs || [];
  var ids = new Array(wanted.length);
  if (wanted.length === 0) return ids;

  var read = readJobRows_(doc);
  var pending = [];
  for (var p = 0; p < read.rows.length; p++) {
    var row = read.rows[p];
    if (row.status === JOB_STATUS_PENDING || row.status === JOB_STATUS_PROCESSING) pending.push(row);
  }

  var sheet = jobQueueSheet_(doc);
  var firstRow = sheet.getLastRow() + 1;
  var stamp = new Date().getTime();
  var now = new Date().toISOString();
  var rows = [];

  for (var i = 0; i < wanted.length; i++) {
    var job = wanted[i] || {};
    var type = String(job.type || "");
    var relatedId = String(job.relatedId || "");
    var payload = job.payload || {};

    var duplicate = matchingPendingJob_(pending, type, relatedId, payload);
    if (duplicate) { ids[i] = duplicate.jobId; continue; }

    var jobId = "job_" + stamp + "_" + (firstRow + rows.length - 1);
    ids[i] = jobId;
    rows.push([jobId, relatedId, type, JSON.stringify(payload), JOB_STATUS_PENDING, 0, now, "", now, ""]);
    // Visible to the rest of this batch, so a repeated instruction inside one
    // call is still one job.
    pending.push({ jobId: jobId, type: type, relatedId: relatedId, payload: payload });
  }

  if (rows.length > 0) {
    sheet.getRange(firstRow, 1, rows.length, JOB_QUEUE_HEADER.length).setValues(rows);
  }
  return ids;
}

function readJobRows_(doc) {
  var sheet = doc.getSheetByName(JOB_QUEUE_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return { sheet: sheet, rows: [] };
  var data = sheet.getDataRange().getValues();
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    if (!data[i][0]) continue;
    rows.push({
      rowNumber: i + 1,
      jobId: String(data[i][0]),
      relatedId: String(data[i][1] || ""),
      type: String(data[i][2] || ""),
      payload: safeParseJSON_(data[i][3], {}),
      status: String(data[i][4] || ""),
      attempts: Number(data[i][5]) || 0,
      nextAttemptAt: String(data[i][6] || ""),
      lastError: String(data[i][7] || ""),
      createdAt: String(data[i][8] || ""),
      completedAt: String(data[i][9] || "")
    });
  }
  return { sheet: sheet, rows: rows };
}

function writeJobField_(sheet, rowNumber, columnIndex, value) {
  sheet.getRange(rowNumber, columnIndex).setValue(value);
}

/**
 * Records on the job's own row that its outward call already succeeded.
 *
 * A job is "send something, then write down what came back". If the send works
 * and the write then fails, the whole job is retried — and the send goes out
 * again. That is a duplicate Telegram card for a message the group already has,
 * and no existing marker stops it: the reminder slot in `Reminders_Sent_JSON`
 * and `Notified_At` are both stamped at *enqueue* time and deduplicate enqueues,
 * not deliveries.
 *
 * One cell on the job's own row is the cheapest durable place to say "this went
 * out". The retry reads it, skips the send, and only finishes the bookkeeping.
 *
 * The facts written here are extra keys on top of what the enqueuer supplied,
 * which is why `hasPendingJob_` compares only the enqueuer's own keys: a job
 * that has already sent must still be recognisable as the same instruction, or
 * `task_proof_prompt` — which has no slot marker and no `Notified_At` — would
 * be enqueued a second time by a redelivered webhook.
 */
function markJobDelivered_(job, facts) {
  if (!job || !job.sheet || !job.rowNumber) return;
  job.payload = job.payload || {};
  var names = Object.keys(facts || {});
  for (var i = 0; i < names.length; i++) job.payload[names[i]] = facts[names[i]];
  writeJobField_(job.sheet, job.rowNumber, 4, JSON.stringify(job.payload));
  // This mark is what stops a second send, so it is stored now rather than
  // with the rest of the job's writes.
  flushPendingWrites_();
}

/**
 * Claims a job by flipping it to Processing under the script lock, so two
 * concurrent workers can never run the same job twice.
 */
function claimDueJobs_(doc, maxJobs) {
  var lock = appScriptLock_();
  try {
    lock.waitLock(20000);
  } catch (error) {
    return [];
  }

  var claimed = [];
  try {
    var read = readJobRows_(doc);
    if (!read.sheet) return [];
    var nowMs = new Date().getTime();

    for (var i = 0; i < read.rows.length && claimed.length < maxJobs; i++) {
      var job = read.rows[i];

      // Recover jobs abandoned by a worker that died mid-flight.
      if (job.status === JOB_STATUS_PROCESSING) {
        var startedMs = Date.parse(job.nextAttemptAt) || 0;
        if (nowMs - startedMs < JOB_PROCESSING_TIMEOUT_MS) continue;
      } else if (job.status !== JOB_STATUS_PENDING) {
        continue;
      } else if ((Date.parse(job.nextAttemptAt) || 0) > nowMs) {
        continue;
      }

      writeJobField_(read.sheet, job.rowNumber, 5, JOB_STATUS_PROCESSING);
      writeJobField_(read.sheet, job.rowNumber, 7, new Date(nowMs).toISOString());
      job.status = JOB_STATUS_PROCESSING;
      job.sheet = read.sheet;
      claimed.push(job);
    }
  } finally {
    lock.releaseLock();
  }
  return claimed;
}

function completeJob_(sheet, job) {
  // Four cells of one row: one write to the database (24_supabase_store.gs).
  withBatchedWrites_(function () {
    writeJobField_(sheet, job.rowNumber, 5, JOB_STATUS_COMPLETED);
    writeJobField_(sheet, job.rowNumber, 6, job.attempts + 1);
    writeJobField_(sheet, job.rowNumber, 8, "");
    writeJobField_(sheet, job.rowNumber, 10, new Date().toISOString());
  });
}

function failJob_(sheet, job, error, doc) {
  var attempts = job.attempts + 1;
  var exhausted = attempts >= JOB_MAX_ATTEMPTS;
  var delaySeconds = JOB_RETRY_BASE_SECONDS * Math.pow(2, Math.max(0, attempts - 1));
  withBatchedWrites_(function () {
    writeJobField_(sheet, job.rowNumber, 5, exhausted ? JOB_STATUS_FAILED : JOB_STATUS_PENDING);
    writeJobField_(sheet, job.rowNumber, 6, attempts);
    writeJobField_(sheet, job.rowNumber, 7, new Date(new Date().getTime() + delaySeconds * 1000).toISOString());
    writeJobField_(sheet, job.rowNumber, 8, redactSecrets_(error).slice(0, 500));
    if (exhausted) writeJobField_(sheet, job.rowNumber, 10, new Date().toISOString());
  });
  if (exhausted) {
    // Some jobs leave state behind that only makes sense while they are still
    // going to be retried.
    if (doc) {
      try { onJobPermanentlyFailed_(doc, job); } catch (hookError) {}
    }
  }
}

/** Last-chance cleanup when a job will never be attempted again. */
function onJobPermanentlyFailed_(doc, job) {
  if (job.type === "task_proof_prompt") releaseStuckProofPrompt_(doc, job);
  if (job.type === "task_notify") releaseUndeliveredTaskNotify_(doc, job);
}

function processPendingJobs_(doc, maxJobs) {
  var jobs = claimDueJobs_(doc, maxJobs || JOB_QUEUE_INLINE_BATCH);
  var processed = 0;
  for (var i = 0; i < jobs.length; i++) {
    var job = jobs[i];
    // A job's bookkeeping -- the ids it records, its own status -- is sent to
    // the database together (24_supabase_store.gs); every Telegram call still
    // sees everything written before it.
    var done = false;
    try {
      done = withBatchedWrites_(function () {
        try {
          runJob_(doc, job);
          completeJob_(job.sheet, job);
          return true;
        } catch (error) {
          failJob_(job.sheet, job, error, doc);
          return false;
        }
      });
    } catch (storeError) {
      // The database refused the job's writes: none of them is stored, so
      // record the failure on its own and let the retry finish the job.
      try { failJob_(job.sheet, job, storeError, doc); } catch (ignored) {}
      done = false;
    }
    if (done) processed++;
  }
  return processed;
}

/**
 * Best-effort inline drain. Never throws into the caller's response path, and
 * never processes more than one job, so confirming a save stays fast.
 *
 * Pass `deferReports: true` on a request to skip it entirely and leave
 * everything to the trigger.
 */
function drainJobQueueQuietly_(doc, options, batchSize) {
  if (options && options.deferReports === true) return 0;
  try {
    return processPendingJobs_(doc, batchSize || JOB_QUEUE_INLINE_BATCH);
  } catch (error) {
    return 0;
  }
}

/**
 * The one time-driven trigger this project needs (see docs/TELEGRAM_SETUP.md).
 *
 * A tick is the whole cycle: scan the task schedules, enqueue whatever has come
 * due, then drain the queue. Scanning first means a reminder due right now goes
 * out in this tick rather than waiting five minutes for the next one, and it
 * removes the need to maintain a second `processTaskSchedules` trigger
 * alongside this one.
 *
 * The scan is wrapped because this queue also carries the accounting reports: a
 * fault on the task side must never stop a financial report from being sent.
 * Running it here as well as from `processTaskSchedules` is safe — the pass
 * takes the script lock and marks each reminder slot at enqueue time, so no
 * combination of entry points can produce a duplicate.
 *
 * Once the timed jobs have moved to the Supabase Edge function (pg_cron calls
 * it every five minutes, and EDGE_NATIVE_ACTIONS names "jobs"), this trigger
 * stands down: one runtime does the Telegram work, and moving the jobs back is
 * one setting, with this trigger still in place to pick them up.
 */
function processPendingTelegramJobs() {
  resetRequestMemos_();
  if (edgeServesGroup_("jobs")) return { status: "skipped", reason: "the Edge function runs the timed jobs" };
  return runTimedJobs_();
}

/** One cycle of the timed jobs, wherever it runs: the Edge function calls this directly. */
function runTimedJobs_() {
  resetRequestMemos_();
  var doc = appDoc_();
  try {
    runTaskScheduler_(doc, Date.now());
  } catch (error) {
    debugLog_(doc, "task_scheduler_trigger_failed", String(error));
  }
  var result = processPendingJobs_(doc, JOB_QUEUE_MANUAL_BATCH);
  // Voice entry's three-times-a-day check of the Gemini models: after the
  // reports, so a slow model never holds one up, and never able to stop them.
  try {
    voiceCheckListenersIfDue_(doc, Date.now());
  } catch (voiceError) {
    debugLog_(doc, "voice_stt_check_failed", redactSecrets_(String(voiceError)).slice(0, 200));
  }
  return result;
}

function buildJobQueueStatus_(doc) {
  var read = readJobRows_(doc);
  var counts = { pending: 0, processing: 0, completed: 0, failed: 0 };
  var recentFailures = [];
  for (var i = 0; i < read.rows.length; i++) {
    var job = read.rows[i];
    if (job.status === JOB_STATUS_PENDING) counts.pending++;
    else if (job.status === JOB_STATUS_PROCESSING) counts.processing++;
    else if (job.status === JOB_STATUS_COMPLETED) counts.completed++;
    else if (job.status === JOB_STATUS_FAILED) {
      counts.failed++;
      recentFailures.push({ jobId: job.jobId, type: job.type, attempts: job.attempts, lastError: job.lastError });
    }
  }
  return { counts: counts, failures: recentFailures.slice(-10) };
}

function runJob_(doc, job) {
  if (job.type === "omad_transaction_report") return runOmadTransactionReportJob_(doc, job);
  if (job.type === "omad_transaction_delete_report") return runOmadDeleteReportJob_(job, doc);
  if (job.type === "cafe_close_day_report") return runCafeCloseDayReportJob_(job);
  if (isTaskJobType_(job.type)) return runTaskJob_(doc, job);
  throw new Error("Unknown job type: " + job.type);
}
