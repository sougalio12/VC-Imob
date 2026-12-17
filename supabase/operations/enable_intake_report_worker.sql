-- Run as postgres in the production project after deploying intake-reports.
do $$
begin
  if not exists(select 1 from vault.secrets where name='intake-report-worker') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'intake-report-worker',
      'Independent credential for invoking the intake PDF/email worker');
  end if;
end $$;
select cron.schedule('intake-report-worker','* * * * *',$cron$
  select net.http_post(
    url:='https://isbkhhobutbdtdtpaavn.supabase.co/functions/v1/intake-reports/work',
    headers:=jsonb_build_object('Content-Type','application/json','x-intake-worker',public.intake_worker_token()),
    body:='{}'::jsonb, timeout_milliseconds:=120000
  );
$cron$);
