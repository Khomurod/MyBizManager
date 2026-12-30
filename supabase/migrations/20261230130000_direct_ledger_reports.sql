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
-- To write rows without a report (a restore, a seed, an import of old entries),
-- in the same transaction first:   set local mbm.ledger_reports = 'off';

create or replace function public.mbm_queue_direct_ledger_report() returns trigger
language plpgsql set search_path = '' as $$
declare
  related text := coalesce(nullif(new.entry_group_id, ''), new.id);
  live bigint;
  live_msg text;
  any_msg text;
begin
  -- The message to edit is the one the live rows carry, or else the one of the
  -- rows they replaced. A cancelled row's message is not one: it was deleted.
  select count(*) filter (where t.status = 'Active'),
         (array_agg(t.telegram_msg_id order by (t.status = 'Active') desc, t.seq desc)
           filter (where t.telegram_msg_id <> '' and t.status in ('Active', 'Corrected')))[1],
         (array_agg(t.telegram_msg_id order by t.seq desc) filter (where t.telegram_msg_id <> ''))[1]
    into live, live_msg, any_msg
    from public.omad_transactions_v2 t
    where t.id = new.id or (new.entry_group_id <> '' and t.entry_group_id = new.entry_group_id);

  if live > 0 then
    -- One report per group however many of its rows were written.
    if not exists (
      select 1 from public.omad_job_queue j
      where j.type = 'omad_transaction_report' and j.related_id = related and j.status = 'Pending'
    ) then
      insert into public.omad_job_queue (job_id, related_id, type, payload_json, status, next_attempt_at)
      values ('job_sql_' || replace(gen_random_uuid()::text, '-', ''), related, 'omad_transaction_report',
        jsonb_build_object('groupId', new.entry_group_id, 'baseId', new.id, 'messageId', coalesce(live_msg, ''))::text,
        'Pending', now());
    end if;

  elsif any_msg is not null
    -- Not a message that a replacement in another group now stands behind.
    and not exists (
      select 1 from public.omad_transactions_v2 t
      where t.telegram_msg_id = any_msg and t.status = 'Active'
    )
    and not exists (
      select 1 from public.omad_job_queue j
      where j.type = 'omad_transaction_delete_report' and j.related_id = related and j.status = 'Pending'
    ) then
    insert into public.omad_job_queue (job_id, related_id, type, payload_json, status, next_attempt_at)
    values ('job_sql_' || replace(gen_random_uuid()::text, '-', ''), related, 'omad_transaction_delete_report',
      jsonb_build_object('messageId', any_msg)::text, 'Pending', now());
  end if;
  return null;

exception when others then
  -- A report never stands in the way of a financial write. The row is stored;
  -- what went wrong with its report is on the debug log.
  insert into public.telegram_debug_log (event, details)
  values ('direct_ledger_report_not_queued', jsonb_build_object('id', new.id, 'error', sqlerrm)::text);
  return null;
end $$;

revoke execute on function public.mbm_queue_direct_ledger_report() from public, anon, authenticated;

create constraint trigger omad_direct_ledger_report
  after insert or update of status on public.omad_transactions_v2
  deferrable initially deferred
  for each row
  when (session_user <> 'authenticator'
    and coalesce(current_setting('mbm.ledger_reports', true), '') <> 'off')
  execute function public.mbm_queue_direct_ledger_report();
