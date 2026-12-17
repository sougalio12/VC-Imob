begin;

alter table public.property_ad_requests
  add column intake_fields jsonb,
  add column intake_photos text[],
  add column intake_status text check (intake_status in ('pending','review','information','approved','rejected','converted')),
  add column intake_consent_at timestamptz,
  add column intake_disclosure boolean,
  add column intake_fingerprint text,
  add column intake_acquisition_id uuid unique references public.property_acquisitions(id) on delete set null,
  add column intake_version integer not null default 0;
create index property_ad_intake_queue on public.property_ad_requests(organization_id,created_at desc) where intake_status is not null;
create index property_ad_intake_fingerprint on public.property_ad_requests(organization_id,intake_fingerprint,created_at desc) where intake_fingerprint is not null;

grant select (id, organization_id, intake_fields, intake_photos, intake_status, intake_disclosure, intake_consent_at,
  intake_acquisition_id, intake_version, created_at, updated_at) on public.property_ad_requests to authenticated;
create policy property_ad_intake_review on public.property_ad_requests for select to authenticated
  using (intake_status is not null and public.current_membership_role(organization_id) in ('owner','manager'));

do $storage$
begin
if to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null then
execute $bucket$insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('property-intake','property-intake',false,1500000,array['image/jpeg'])$bucket$;

execute $policy$create policy property_intake_photo_read on storage.objects for select to authenticated
using (
  bucket_id = 'property-intake'
  and exists (
    select 1 from public.property_ad_requests r
    where r.organization_id::text = (storage.foldername(storage.objects.name))[1]
      and r.id::text = (storage.foldername(storage.objects.name))[2]
      and storage.objects.name = any(r.intake_photos)
  )
)$policy$;
end if;
end $storage$;

create function public.submit_property_intake(target_organization uuid, request_id uuid,
  fields jsonb, photo_hashes text[], disclosure boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  previous uuid;
  owner_id uuid;
  acquisition_id uuid;
  paths text[];
  fingerprint text;
  region text := left(concat_ws(' · ',fields->>'neighborhood',fields->>'city',fields->>'state'),160);
  asking numeric := coalesce((fields->>'salePrice')::numeric, (fields->>'rentPrice')::numeric);
  title text := left(concat_ws(' em ',fields->>'propertyType',fields->>'city'),180);
begin
  if jsonb_typeof(fields) is distinct from 'object' or octet_length(fields::text)>30000
    or disclosure is null or request_id is null or photo_hashes is null or cardinality(photo_hashes)>30
    or exists(select 1 from unnest(photo_hashes) hash where hash is null or hash !~ '^[0-9a-f]{64}$')
    or cardinality(photo_hashes)<>(select count(distinct h) from unnest(photo_hashes) h)
  then raise exception using errcode='22023', message='INTAKE_INVALID'; end if;

  perform pg_advisory_xact_lock(hashtextextended(request_id::text,87));
  select r.id into previous from public.property_ad_requests r
    where r.id=request_id and r.organization_id=target_organization and r.intake_status is not null;
  if found then return previous; end if;

  fingerprint := encode(extensions.digest(jsonb_build_array(fields,photo_hashes,disclosure)::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended(target_organization::text||fingerprint,88));
  select r.id into previous from public.property_ad_requests r
    where r.organization_id=target_organization and r.intake_fingerprint=fingerprint
      and r.created_at>now()-interval '1 day' order by r.created_at desc limit 1;
  if found then return previous; end if;

  select coalesce(array_agg(target_organization::text||'/'||request_id::text||'/'||hash||'.jpg' order by position),'{}')
    into paths from unnest(photo_hashes) with ordinality p(hash,position);
  if cardinality(paths)<>(select count(*) from storage.objects
    where bucket_id='property-intake' and name=any(paths) and created_at>now()-interval '24 hours')
  then raise exception using errcode='22023',message='INTAKE_PHOTO_MISSING'; end if;

  perform public.capture_property_ad_request(target_organization,request_id,fields->>'name',fields->>'phone',
    fields->>'propertyType',region,asking::text,null,fields->>'preferredTime');
  insert into public.property_owners(organization_id,full_name,phone,email)
    values(target_organization,fields->>'name',fields->>'phone',fields->>'email') returning id into owner_id;
  insert into public.property_acquisitions(organization_id,owner_id,title,property_type,neighborhood,estimated_value)
    values(target_organization,owner_id,title,fields->>'propertyType',fields->>'neighborhood',asking) returning id into acquisition_id;
  update public.property_ad_requests r set intake_fields=fields,intake_photos=paths,intake_status='pending',
    intake_consent_at=now(),intake_disclosure=disclosure,intake_acquisition_id=acquisition_id,
    intake_fingerprint=fingerprint,email_status='sent',updated_at=now()
    where r.id=request_id and r.organization_id=target_organization and r.intake_status is null;
  if not found then raise exception using errcode='22023',message='INTAKE_ID_CONFLICT'; end if;

  insert into public.crm_notifications(organization_id,user_id,dedupe_key,kind,title,body,entity_type,entity_id,severity,action_view)
    select target_organization,m.user_id,'intake:'||request_id::text,'property_intake','Nova captação de imóvel',
      'Um proprietário enviou um cadastro para avaliação.','property_ad_request',request_id,'attention','acquisitions'
    from public.organization_members m where m.organization_id=target_organization
      and m.status='active' and m.role in ('owner','manager')
    on conflict(user_id,dedupe_key) do nothing;
  insert into public.property_acquisition_history(organization_id,acquisition_id,action,to_value)
    values(target_organization,acquisition_id,'created','pending');
  return request_id;
end $$;
revoke all on function public.submit_property_intake(uuid,uuid,jsonb,text[],boolean) from public,anon,authenticated;
grant execute on function public.submit_property_intake(uuid,uuid,jsonb,text[],boolean) to service_role;

create function public.intake_orphan_paths(target_organization uuid)
returns setof text language plpgsql stable security definer set search_path='' as $$
begin
  return query select o.name from storage.objects o
  where o.bucket_id='property-intake' and o.name like target_organization::text||'/%'
    and o.created_at < now()-interval '48 hours'
    and not exists(select 1 from public.property_ad_requests r
      where r.organization_id=target_organization and r.id::text=(storage.foldername(o.name))[2] and o.name=any(r.intake_photos))
  order by o.created_at limit 100;
end $$;
revoke all on function public.intake_orphan_paths(uuid) from public,anon,authenticated;
grant execute on function public.intake_orphan_paths(uuid) to service_role;

create function public.review_property_intake(target_request uuid, target_version integer, action text,
  fields jsonb default null, reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  entry public.property_ad_requests;
  acquisition public.property_acquisitions;
  saved public.properties;
  details jsonb;
  next_status text;
  next_code text;
  code_number integer;
  changed_fields jsonb;
begin
  select * into entry from public.property_ad_requests where id=target_request and intake_status is not null for update;
  if entry.id is null or not coalesce(public.current_membership_role(entry.organization_id) in ('owner','manager'),false) then
    raise exception using errcode='42501',message='INTAKE_ACCESS_DENIED';
  end if;
  if entry.intake_status='converted' and action='convert' then
    select p.* into saved from public.properties p join public.property_acquisitions a on a.property_id=p.id
      where a.id=entry.intake_acquisition_id;
    return jsonb_build_object('status','converted','code',saved.code);
  end if;
  if action=entry.intake_status then return jsonb_build_object('status',entry.intake_status); end if;
  if target_version is distinct from entry.intake_version then
    raise exception using errcode='40001',message='INTAKE_CHANGED';
  end if;
  if entry.intake_status='converted' then raise exception using errcode='22023',message='INTAKE_ALREADY_CONVERTED'; end if;
  select * into strict acquisition from public.property_acquisitions
    where organization_id=entry.organization_id and id=entry.intake_acquisition_id for update;
  details := entry.intake_fields;
  next_status := entry.intake_status;
  if action='edit' then
    if jsonb_typeof(fields) is distinct from 'object' or octet_length(fields::text)>30000
      or coalesce(length(trim(fields->>'name')),0) not between 2 and 120
      or coalesce(fields->>'phone','') !~ '^[0-9]{10,11}$'
      or coalesce(fields->>'preferredTime','') not in ('Manhã','Tarde','Noite')
      or coalesce(fields->>'propertyType','') not in ('Casa','Apartamento','Terreno','Comercial','Chácara','Sítio','Fazenda','Outro')
      or coalesce(fields->>'purpose','') not in ('venda','locacao','venda_locacao')
      or coalesce(length(trim(fields->>'city')),0) not between 2 and 120
      or coalesce(length(fields->>'state'),0)<>2
    then raise exception using errcode='22023',message='INTAKE_INVALID'; end if;
    select coalesce(jsonb_agg(key order by key),'[]') into changed_fields
      from jsonb_object_keys(fields||details) key where fields->key is distinct from details->key;
    if changed_fields='[]' then return jsonb_build_object('status',next_status); end if;
    details := fields;
    update public.property_owners set full_name=fields->>'name',phone=fields->>'phone',email=fields->>'email'
      where id=acquisition.owner_id and organization_id=entry.organization_id;
    update public.property_acquisitions set title=left(concat_ws(' em ',fields->>'propertyType',fields->>'city'),180),
      property_type=fields->>'propertyType',neighborhood=fields->>'neighborhood',
      estimated_value=coalesce((fields->>'salePrice')::numeric,(fields->>'rentPrice')::numeric)
      where id=acquisition.id;
  elsif action in ('review','information','approved','rejected') then
    if action in ('information','rejected') and length(trim(coalesce(reason,''))) not between 2 and 1000 then
      raise exception using errcode='22023',message='INTAKE_REASON_REQUIRED';
    end if;
    next_status := action;
  elsif action='convert' and entry.intake_status='approved' then
    perform pg_advisory_xact_lock(hashtextextended(entry.organization_id::text,89));
    select coalesce(max(substr(code,4)::integer),0)+1 into code_number
      from public.properties where organization_id=entry.organization_id;
    loop
      if code_number>999999 then raise exception using errcode='22023',message='INTAKE_CODE_EXHAUSTED'; end if;
      next_code := 'VCI'||lpad(code_number::text,6,'0');
      begin
        select * into saved from public.convert_acquisition_to_property(acquisition.id,
          jsonb_build_object('code',next_code,'slug',lower(next_code)||'-captacao','purpose',details->>'purpose',
            'city',details->>'city','state',details->>'state','neighborhood',details->>'neighborhood'));
        exit;
      exception when unique_violation then
        code_number := code_number+1;
      end;
    end loop;
    update public.properties set total_area=(details->>'totalArea')::numeric,built_area=(details->>'builtArea')::numeric,
      bedrooms=(details->>'bedrooms')::smallint,suites=(details->>'suites')::smallint,bathrooms=(details->>'bathrooms')::smallint,
      parking_spaces=case when details ?| array['covered','uncovered'] then
        coalesce((details->>'covered')::smallint,0)+coalesce((details->>'uncovered')::smallint,0) end
      where id=saved.id;
    insert into public.property_media(organization_id,property_id,storage_path,sort_order,is_cover)
      select entry.organization_id,saved.id,'private-intake:'||path,position-1,position=1
        from unnest(entry.intake_photos) with ordinality m(path,position);
    next_status := 'converted';
  else
    raise exception using errcode='22023',message='INTAKE_INVALID_TRANSITION';
  end if;
  update public.property_ad_requests set intake_status=next_status,intake_fields=details,
    name=details->>'name',phone=details->>'phone',preferred_time=details->>'preferredTime',
    property_type=details->>'propertyType',location=left(concat_ws(' · ',details->>'neighborhood',details->>'city',details->>'state'),160),
    approximate_value=coalesce(details->>'salePrice',details->>'rentPrice'),intake_version=intake_version+1,
    updated_at=clock_timestamp() where id=entry.id;
  insert into public.property_acquisition_history(organization_id,acquisition_id,actor_id,action,from_value,to_value,metadata)
    values(entry.organization_id,acquisition.id,auth.uid(),case when action='edit' then 'updated' else 'stage_changed' end,
      entry.intake_status,next_status,jsonb_strip_nulls(jsonb_build_object('reason',left(reason,1000),'fields',changed_fields)));
  insert into public.audit_events(organization_id,actor_id,entity_type,entity_id,action,metadata)
    values(entry.organization_id,auth.uid(),'property_ad_request',entry.id,'intake_'||action,
      jsonb_strip_nulls(jsonb_build_object('from',entry.intake_status,'to',next_status,'fields',changed_fields,'property_id',saved.id)));
  return jsonb_build_object('status',next_status,'code',saved.code);
end $$;
revoke all on function public.review_property_intake(uuid,integer,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.review_property_intake(uuid,integer,text,jsonb,text) to authenticated;

-- A captação pública passa pela revisão mesmo se a conversão for chamada pelo fluxo antigo.
create function public.require_property_intake_approval()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.property_id is not null and new.property_id is distinct from old.property_id and exists (
    select 1 from public.property_ad_requests r where r.intake_acquisition_id=new.id
      and r.intake_status not in ('approved','converted')
  ) then raise exception using errcode='42501',message='INTAKE_APPROVAL_REQUIRED'; end if;
  return new;
end $$;
revoke all on function public.require_property_intake_approval() from public,anon,authenticated;
create trigger require_property_intake_approval before update of property_id on public.property_acquisitions
for each row execute function public.require_property_intake_approval();

-- Os arquivos assinados permanecem privados, inclusive depois da conversão em rascunho.
create function public.guard_private_intake_media()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='properties' then
    if new.is_published and exists(select 1 from public.property_media
      where property_id=new.id and storage_path like 'private-intake:%')
    then raise exception using errcode='22023',message='INTAKE_PRIVATE_PHOTOS'; end if;
  elsif new.storage_path like 'private-intake:%' and exists(select 1 from public.properties
    where id=new.property_id and is_published)
  then raise exception using errcode='22023',message='INTAKE_PRIVATE_PHOTOS'; end if;
  return new;
end $$;
revoke all on function public.guard_private_intake_media() from public,anon,authenticated;
create constraint trigger guard_private_intake_property after insert or update of is_published on public.properties
deferrable initially deferred for each row execute function public.guard_private_intake_media();
create trigger guard_private_intake_media before insert or update on public.property_media
for each row execute function public.guard_private_intake_media();

commit;
