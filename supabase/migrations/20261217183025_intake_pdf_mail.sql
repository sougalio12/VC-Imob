begin;

create table public.intake_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null,
  revision integer not null,
  original boolean not null default false,
  snapshot jsonb not null,
  status text not null default 'pending' check (status in ('pending','generating','ready','failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  lease uuid,
  lease_until timestamptz,
  pdf_bytes integer,
  separate_photos boolean not null default false,
  created_at timestamptz not null default now(),
  unique(request_id, revision),
  foreign key(organization_id,request_id) references public.property_ad_requests(organization_id,id) on delete cascade
);
create table public.intake_report_deliveries (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.intake_reports(id) on delete cascade,
  automatic boolean not null default false,
  requested_by uuid references auth.users(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','sending','sent','failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  lease uuid,
  lease_until timestamptz,
  started_at timestamptz,
  sent_at timestamptz,
  transport_id text,
  events jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create unique index intake_report_one_active_delivery on public.intake_report_deliveries(report_id) where status in ('pending','sending');
create index intake_report_generation_queue on public.intake_reports(organization_id,available_at) where status in ('pending','generating');
create index intake_report_delivery_queue on public.intake_report_deliveries(available_at) where status in ('pending','sending');
create index intake_report_delivery_history on public.intake_report_deliveries(report_id,created_at desc);
alter table public.intake_reports enable row level security;
alter table public.intake_reports force row level security;
alter table public.intake_report_deliveries enable row level security;
alter table public.intake_report_deliveries force row level security;
revoke all on public.intake_reports,public.intake_report_deliveries from public,anon,authenticated;
grant select (id,organization_id,request_id,revision,original,status,attempts,pdf_bytes,separate_photos,created_at)
  on public.intake_reports to authenticated;
grant select (id,report_id,automatic,status,attempts,events,created_at,sent_at)
  on public.intake_report_deliveries to authenticated;
grant select,update on public.intake_reports,public.intake_report_deliveries to service_role;
create policy intake_reports_reviewers on public.intake_reports for select to authenticated
  using(public.current_membership_role(organization_id) in ('owner','manager'));
create policy intake_deliveries_reviewers on public.intake_report_deliveries for select to authenticated
  using(exists(select 1 from public.intake_reports r where r.id=report_id));

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
    values('intake-reports','intake-reports',false,50000000,array['application/pdf']);
  end if;
end $$;

create function public.snapshot_intake_report(entry public.property_ad_requests, is_original boolean)
returns uuid language plpgsql set search_path='' as $$
declare report uuid;
begin
  insert into public.intake_reports(organization_id,request_id,revision,original,snapshot)
  values(entry.organization_id,entry.id,entry.intake_version,is_original,jsonb_build_object(
    'id',entry.id,'fields',entry.intake_fields,'photos',coalesce(entry.intake_photos,'{}'::text[]),
    'createdAt',entry.created_at,'consentAt',entry.intake_consent_at,'disclosure',entry.intake_disclosure))
  on conflict(request_id,revision) do nothing returning id into report;
  if report is null then select id into strict report from public.intake_reports
    where request_id=entry.id and revision=entry.intake_version; end if;
  return report;
end $$;

create function public.queue_original_intake_report()
returns trigger language plpgsql security definer set search_path='' as $$
declare report uuid;
begin
  report := public.snapshot_intake_report(new,true);
  insert into public.intake_report_deliveries(report_id,automatic) values(report,true);
  return new;
end $$;
create trigger intake_report_on_submission after update of intake_status on public.property_ad_requests
for each row when (old.intake_status is null and new.intake_status='pending')
execute function public.queue_original_intake_report();

create function public.manage_intake_report(target_request uuid, target_action text, target_report uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare entry public.property_ad_requests; doc public.intake_reports; delivery uuid;
begin
  select * into entry from public.property_ad_requests where id=target_request and intake_status is not null for update;
  if entry.id is null or not coalesce(public.current_membership_role(entry.organization_id) in ('owner','manager'),false) then
    raise exception using errcode='42501',message='INTAKE_REPORT_ACCESS_DENIED';
  end if;
  if target_action='generate' then
    target_report := public.snapshot_intake_report(entry,false);
    update public.intake_reports set status='pending',attempts=0,available_at=now(),lease=null,lease_until=null
      where id=target_report and status='failed';
    return target_report;
  end if;
  select * into doc from public.intake_reports where id=target_report and request_id=entry.id for update;
  if target_action is distinct from 'send' or doc.id is null or doc.status<>'ready' then
    raise exception using errcode='22023',message='INTAKE_REPORT_UNAVAILABLE';
  end if;
  select id into delivery from public.intake_report_deliveries where report_id=doc.id
    and (status in ('pending','sending') or created_at>now()-interval '1 minute') order by created_at desc limit 1;
  if delivery is not null then return delivery; end if;
  if (select count(*) from public.intake_report_deliveries where report_id=doc.id
    and created_at>now()-interval '1 hour')>=5 then
    raise exception using errcode='22023',message='INTAKE_REPORT_SEND_LIMIT';
  end if;
  insert into public.intake_report_deliveries(report_id,requested_by) values(doc.id,auth.uid()) returning id into delivery;
  insert into public.audit_events(organization_id,actor_id,entity_type,entity_id,action,metadata)
    values(entry.organization_id,auth.uid(),'property_ad_request',entry.id,'intake_pdf_send_requested',
      jsonb_build_object('report_id',doc.id,'delivery_id',delivery));
  return delivery;
end $$;

create function public.claim_intake_report(target_organization uuid)
returns setof public.intake_reports language plpgsql security definer set search_path='' as $$
begin
  update public.intake_reports set status='failed',lease=null,lease_until=null
    where organization_id=target_organization and status='generating' and lease_until<now() and attempts>=4;
  return query update public.intake_reports r set status='generating',attempts=attempts+1,
    lease=gen_random_uuid(),lease_until=now()+interval '4 minutes'
  where r.id=(select q.id from public.intake_reports q where q.organization_id=target_organization and q.attempts<4
    and ((q.status='pending' and q.available_at<=now()) or (q.status='generating' and q.lease_until<now()))
    order by q.available_at,q.id for update skip locked limit 1)
  returning r.*;
end $$;

create function public.claim_intake_delivery(target_organization uuid)
returns table(id uuid,report_id uuid,attempts integer,lease uuid,snapshot jsonb,separate_photos boolean,pdf_bytes integer)
language plpgsql security definer set search_path='' as $$
begin
  update public.intake_report_deliveries d set status='failed',lease=null,lease_until=null,
    events=d.events||jsonb_build_array(jsonb_build_object('at',now(),'result','retry_window_expired'))
  from public.intake_reports r where d.report_id=r.id and r.organization_id=target_organization and d.status in ('pending','sending')
    and (r.status='failed' or (d.lease_until<now() and d.attempts>=4) or d.started_at < now()-interval '20 hours');
  return query with claimed as (
    update public.intake_report_deliveries d set status='sending',attempts=d.attempts+1,
      started_at=coalesce(d.started_at,now()),lease=gen_random_uuid(),lease_until=now()+interval '4 minutes',
      events=d.events||jsonb_build_array(jsonb_build_object('at',now(),'result','attempt'))
    where d.id=(select q.id from public.intake_report_deliveries q join public.intake_reports r on r.id=q.report_id
      where r.organization_id=target_organization and r.status='ready' and q.attempts<4
        and ((q.status='pending' and q.available_at<=now()) or (q.status='sending' and q.lease_until<now()))
      order by q.available_at,q.id for update of q skip locked limit 1)
    returning d.*
  ) select c.id,c.report_id,c.attempts,c.lease,r.snapshot,r.separate_photos,r.pdf_bytes
    from claimed c join public.intake_reports r on r.id=c.report_id;
end $$;

create function public.finish_intake_delivery(delivery_id uuid, lease_id uuid, result text, provider_id text default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update public.intake_report_deliveries d set
    status=case when result='accepted' then 'sent' when result='retry' and attempts<4 then 'pending' else 'failed' end,
    sent_at=case when result='accepted' then now() end,
    transport_id=case when result='accepted' then provider_id end,
    lease=null,lease_until=null,
    available_at=now()+make_interval(mins=>case attempts when 1 then 2 when 2 then 10 else 30 end),
    events=events||jsonb_build_array(jsonb_build_object('at',now(),'result',result))
    where d.id=delivery_id and d.lease=lease_id and d.status='sending'
      and result in ('accepted','retry','rejected','configuration');
  return found;
end $$;

create function public.intake_report_orphans(target_organization uuid)
returns setof text language plpgsql security definer set search_path='' as $$
begin
  return query select o.name from storage.objects o
    where o.bucket_id='intake-reports' and (storage.foldername(o.name))[1]=target_organization::text
      and not exists(select 1 from public.intake_reports r where r.organization_id=target_organization
        and r.id::text=(storage.foldername(o.name))[2]
        and (r.lease::text=(storage.foldername(o.name))[3] or o.created_at>now()-interval '1 day'))
    order by o.created_at limit 50;
end $$;

create function public.intake_worker_token()
returns text language plpgsql security definer set search_path='' as $$
declare token text;
begin
  select decrypted_secret into token from vault.decrypted_secrets where name='intake-report-worker';
  return token;
end $$;

revoke all on function public.snapshot_intake_report(public.property_ad_requests,boolean),
  public.queue_original_intake_report(),public.manage_intake_report(uuid,text,uuid),
  public.claim_intake_report(uuid),public.claim_intake_delivery(uuid),
  public.finish_intake_delivery(uuid,uuid,text,text),public.intake_report_orphans(uuid),public.intake_worker_token() from public,anon,authenticated;
grant execute on function public.manage_intake_report(uuid,text,uuid) to authenticated;
grant execute on function public.claim_intake_report(uuid),public.claim_intake_delivery(uuid),
  public.finish_intake_delivery(uuid,uuid,text,text),public.intake_report_orphans(uuid),public.intake_worker_token() to service_role;

commit;
