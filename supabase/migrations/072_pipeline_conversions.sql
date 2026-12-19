-- Server-only destinations, immutable attribution and durable dispatch queues.
create table meta_destinations (
 account_id uuid primary key references accounts on delete cascade,
 dataset text not null check (dataset ~ '^[0-9]+$'),
 token text not null,
 test_code text,
 enabled boolean not null default true
);
create table meta_deliveries (
 id text primary key,
 account_id uuid not null references accounts on delete cascade,
 dataset text not null,
 event_name text not null,
 payload jsonb not null,
 created_at timestamptz not null default now(),
 due timestamptz default now(),
 attempts integer not null default 0,
 state text not null default 'queued',
 detail text
);
create index meta_delivery_due on meta_deliveries(due) where due is not null;
create index meta_delivery_history on meta_deliveries(account_id,created_at desc);

create table deal_sources (
 deal_id uuid primary key references deals on delete cascade,
 account_id uuid not null,
 lead_id text not null,
 foreign key(account_id,lead_id) references meta_leads on delete cascade
);
create table deal_jobs (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null references accounts on delete cascade,
 automation_id uuid not null references automations on delete cascade,
 contact_id uuid,
 event text not null,
 context jsonb not null,
 due timestamptz not null default now()
);
create index deal_jobs_due on deal_jobs(due);
alter table automation_logs add column deal_job_id uuid unique;
alter table meta_destinations enable row level security;
alter table meta_deliveries enable row level security;
alter table deal_sources enable row level security;
alter table deal_jobs enable row level security;
revoke all on meta_destinations,meta_deliveries,deal_sources,deal_jobs from public,anon,authenticated;
grant select,insert,update,delete on meta_destinations,meta_deliveries,deal_sources,deal_jobs to service_role;

create function capture_deal_change() returns trigger language plpgsql security definer
set search_path=public,pg_temp as $$
declare
  events text[] := '{}';
  outcome text;
  source_id uuid := gen_random_uuid();
  prior uuid;
  trace jsonb := coalesce(nullif(current_setting('wacrm.trace',true),''),'[]')::jsonb;
  lead text;
begin
  if tg_op='INSERT' then
    events:=array['deal_created'];
  else
    if new.contact_id is distinct from old.contact_id or new.account_id<>old.account_id then
      delete from deal_sources where deal_id=new.id;
    end if;
    if new.stage_id<>old.stage_id then
      prior:=old.stage_id;
      events:=array_append(events,'deal_stage_changed');
    end if;
    if new.status is distinct from old.status and new.status in ('won','lost') then
      events:=array_append(events,'deal_'||new.status);
    end if;
  end if;
  if jsonb_array_length(trace)>=8 then return new; end if;
  select lead_id into lead from deal_sources where deal_id=new.id and account_id=new.account_id;
  perform set_config('wacrm.event',source_id::text,true);
  foreach outcome in array events loop
    insert into deal_jobs(account_id,automation_id,contact_id,event,context)
    select new.account_id,a.id,new.contact_id,outcome,jsonb_build_object(
      'trace',trace||jsonb_build_array(a.id),
      'source',jsonb_build_object('id',source_id,'time',floor(extract(epoch from now())),
        'deal_id',new.id,'lead_id',lead,'value',new.value,'currency',new.currency,
        'pipeline_id',new.pipeline_id,'stage_id',new.stage_id,'status',new.status,'previous_stage_id',prior))
    from automations a where a.account_id=new.account_id and a.is_active and a.trigger_type=outcome
      and not (trace ? a.id::text)
      and coalesce(nullif(a.trigger_config->>'pipeline_id',''),new.pipeline_id::text)=new.pipeline_id::text
      and coalesce(nullif(a.trigger_config->>'stage_id',''),new.stage_id::text)=new.stage_id::text
      and (outcome<>'deal_stage_changed' or nullif(a.trigger_config->>'previous_stage_id','') is null
           or a.trigger_config->>'previous_stage_id'=prior::text);
  end loop;
  return new;
end $$;
revoke all on function capture_deal_change() from public,anon,authenticated;
create trigger capture_deal_change after insert or update on deals for each row execute function capture_deal_change();

-- Only automation workers can attach a verified receipt and propagate a chain.
create function automation_write_deal(workspace uuid, actor uuid, person uuid, target uuid,
  changes jsonb, source_lead text, chain jsonb)
returns uuid language plpgsql set search_path=public,pg_temp as $$
declare
  item deals;
  pipeline uuid := (changes->>'pipeline_id')::uuid;
  stage uuid := (changes->>'stage_id')::uuid;
begin
  perform set_config('wacrm.trace',chain::text,true);
  if person is not null and not exists(select from contacts where account_id=workspace and id=person)
    then raise exception 'Invalid contact'; end if;
  if not exists(select from pipelines where id=pipeline and account_id=workspace)
    or (stage is not null and not exists(select from pipeline_stages where id=stage and pipeline_id=pipeline))
    then raise exception 'Invalid destination'; end if;
  if changes ? 'title' then
    insert into deals(account_id,user_id,contact_id,pipeline_id,stage_id,title,value,currency,status)
      select workspace,actor,person,pipeline,stage,changes->>'title',coalesce((changes->>'value')::numeric,0),default_currency,'open'
      from accounts where id=workspace returning * into item;
  else
    select * into strict item from deals where account_id=workspace and pipeline_id=pipeline
      and contact_id is not distinct from person and
      (id=target or (target is null and person is not null and status='open')) for update;
    update deals set stage_id=coalesce(stage,item.stage_id),
      value=coalesce((changes->>'value')::numeric,item.value),
      status=coalesce(changes->>'status',item.status)
      where id=item.id;
  end if;
  if source_lead is not null then
    insert into deal_sources(deal_id,account_id,lead_id)
      select item.id,workspace,lead_id from meta_leads where account_id=workspace and lead_id=source_lead
      and contact_id=person and submission is not null
      on conflict(deal_id) do nothing;
    if found then
      update deal_jobs set context=jsonb_set(context,'{source,lead_id}',to_jsonb(source_lead))
        where account_id=workspace and context#>>'{source,id}'=current_setting('wacrm.event',true);
    end if;
  end if;
  return item.id;
end $$;
revoke all on function automation_write_deal(uuid,uuid,uuid,uuid,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function automation_write_deal(uuid,uuid,uuid,uuid,jsonb,text,jsonb) to service_role;
