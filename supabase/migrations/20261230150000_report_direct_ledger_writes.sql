-- Ledger rows written straight into the database reach the Telegram group too.
--
-- The app writes a ledger row and queues its group report itself. An entry made
-- with SQL -- the owner's ChatGPT, connected to this project, records rents and
-- expenses that way, and so does anybody at the SQL editor -- wrote the row and
-- queued nothing, so the group never heard of it. This trigger queues the same
-- two jobs the app would have (11_report_jobs.gs); the timed worker sends them
-- within five minutes. It composes no text and calls nobody.
--
--   rows added, or some of a group's rows retired   omad_transaction_report
--       (a group the chat already has a message for gets that message edited)
--   a group's last active row retired               omad_transaction_delete_report
--
-- Which writes: every one that did not come through the REST API. The app's
-- two runtimes both use it (session_user `authenticator`) and are left out by
-- the WHEN clause, so none of their writes is reported twice or slowed down.
--
-- Deferred to the end of the transaction: a correction is several statements in
-- an order nobody promised, and what matters is the state they leave. If the
-- transaction is rolled back there is no job either.
--
-- Which message a job names is a best guess from the group's rows. The worker
-- settles it when it runs: an edit of a message that is gone sends a new one,
-- and a deletion queued here is dropped if the message stands for an active
-- entry by then (`unlessActive`), so a cancellation in one script and its
-- replacement in the next never leave a live entry without its report.
--
-- To write rows without a report (a restore, a seed, an import of old entries),
-- in the same transaction first:   set local mbm.ledger_reports = 'off';

create or replace function public.mbm_queue_direct_ledger_report() returns trigger
language plpgsql set search_path = '' as $$
declare
  grp text;
  related text;
  live bigint;
  msg text;
begin
  -- The group as it is now: an empty one may have been filled in after the
  -- statement this event was recorded for.
  select t.entry_group_id into grp from public.omad_transactions_v2 t where t.id = new.id;
  related := coalesce(nullif(grp, ''), new.id);

  select count(*) filter (where t.status = 'Active'),
         (array_agg(t.telegram_msg_id order by (t.status = 'Active') desc, t.seq desc)
           filter (where t.telegram_msg_id <> ''))[1]
    into live, msg
    from public.omad_transactions_v2 t
    where t.id = new.id or (grp <> '' and t.entry_group_id = grp);

  if live > 0 then
    -- One report per group however many of its rows were written.
    if not exists (
      select 1 from public.omad_job_queue j
      where j.type = 'omad_transaction_report' and j.related_id = related and j.status = 'Pending'
    ) then
      insert into public.omad_job_queue (job_id, related_id, type, payload_json, status, next_attempt_at)
      values ('job_sql_' || replace(gen_random_uuid()::text, '-', ''), related, 'omad_transaction_report',
        jsonb_build_object('groupId', grp, 'baseId', new.id, 'messageId', coalesce(msg, ''))::text,
        'Pending', now());
    end if;

  elsif msg is not null
    -- Not a message that a replacement in another group now stands behind.
    and not exists (
      select 1 from public.omad_transactions_v2 t
      where t.telegram_msg_id = msg and t.status = 'Active'
    )
    and not exists (
      select 1 from public.omad_job_queue j
      where j.type = 'omad_transaction_delete_report' and j.related_id = related and j.status = 'Pending'
    ) then
    insert into public.omad_job_queue (job_id, related_id, type, payload_json, status, next_attempt_at)
    values ('job_sql_' || replace(gen_random_uuid()::text, '-', ''), related, 'omad_transaction_delete_report',
      jsonb_build_object('messageId', msg, 'unlessActive', true)::text, 'Pending', now());
  end if;
  return null;

exception when others then
  -- A report never stands in the way of a financial write. The row is stored;
  -- what went wrong with its report is on the debug log, or, if that cannot be
  -- written either, in the database's own.
  begin
    insert into public.telegram_debug_log (event, details)
    values ('direct_ledger_report_not_queued', jsonb_build_object('id', new.id, 'error', sqlerrm)::text);
  exception when others then
    raise warning 'mbm_queue_direct_ledger_report: % not reported: %', new.id, sqlerrm;
  end;
  return null;
end $$;

revoke execute on function public.mbm_queue_direct_ledger_report() from public, anon, authenticated;

-- The test project had a first version of this trigger.
drop trigger if exists omad_direct_ledger_report on public.omad_transactions_v2;
create constraint trigger omad_direct_ledger_report
  after insert or update of status on public.omad_transactions_v2
  deferrable initially deferred
  for each row
  when (session_user <> 'authenticator'
    and coalesce(current_setting('mbm.ledger_reports', true), '') <> 'off')
  execute function public.mbm_queue_direct_ledger_report();
