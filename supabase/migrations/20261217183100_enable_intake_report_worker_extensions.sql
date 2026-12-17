begin;
do $$
begin
  if exists(select 1 from pg_available_extensions where name='pg_cron')
    and exists(select 1 from pg_available_extensions where name='pg_net') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
    revoke all on table net.http_request_queue from public,anon,authenticated;
  end if;
end $$;
commit;
