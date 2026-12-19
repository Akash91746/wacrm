-- Server-only integration data. Tokens are encrypted by the application.
create table meta_pages (
  page_id text primary key,
  account_id uuid not null references accounts on delete cascade,
  name text not null,
  token text not null,
  unique(account_id,page_id)
);
create table meta_forms (
  account_id uuid not null,
  page_id text not null,
  form_id text not null,
  name text not null,
  questions jsonb not null,
  mapping jsonb not null default '{}',
  enabled boolean not null default false,
  primary key(account_id,page_id,form_id),
  foreign key(account_id,page_id) references meta_pages(account_id,page_id) on delete cascade
);
create table meta_leads (
  account_id uuid not null references accounts on delete cascade,
  page_id text not null,
  form_id text not null,
  lead_id text not null,
  received_at timestamptz not null default now(),
  retry_at timestamptz default now(),
  attempts integer not null default 0,
  error text,
  submission jsonb,
  contact_id uuid references contacts on delete set null,
  primary key(account_id,lead_id)
);
create index meta_leads_history on meta_leads(account_id,received_at desc);
create index meta_leads_due on meta_leads(retry_at) where retry_at is not null;
alter table meta_pages enable row level security;
alter table meta_forms enable row level security;
alter table meta_leads enable row level security;
revoke all on meta_pages,meta_forms,meta_leads from public,anon,authenticated;
grant select,insert,update,delete on meta_pages,meta_forms,meta_leads to service_role;

-- Lock the receipt and recheck form ownership before changing the contact.
-- Only the winning transaction returns a contact for automation dispatch.
create function import_meta_lead(workspace uuid, lead text, payload jsonb)
returns uuid language plpgsql set search_path = public as $$
declare
  receipt meta_leads;
  fields jsonb;
  person uuid;
  phone_digits text;
begin
  select * into receipt from meta_leads
    where account_id=workspace and lead_id=lead and submission is null for update;
  if not found then return null; end if;
  select jsonb_object_agg(m.value, answers.value) into fields
  from meta_forms f, lateral jsonb_each_text(f.mapping) m
  join jsonb_each(payload->'answers') answers on answers.key=m.key
  where f.account_id=workspace and f.page_id=receipt.page_id and f.form_id=receipt.form_id and f.enabled;
  phone_digits := regexp_replace(fields->>'phone','[^0-9]','','g');
  if phone_digits is null or phone_digits !~ '^[1-9][0-9]{6,14}$' then
    raise exception 'invalid_lead_phone';
  end if;
  insert into contacts(account_id,user_id,phone,name,email,company)
    select workspace,owner_user_id,'+'||phone_digits,fields->>'name',fields->>'email',fields->>'company'
    from accounts where id=workspace
  on conflict(account_id,phone_normalized) where phone_normalized <> '' do update
    set name=coalesce(nullif(contacts.name,''),excluded.name),
        email=coalesce(nullif(contacts.email,''),excluded.email),
        company=coalesce(nullif(contacts.company,''),excluded.company)
  returning id into person;
  insert into contact_custom_values(contact_id,custom_field_id,value)
    select person,c.id,fields->>c.id::text from custom_fields c
    where c.account_id=workspace and fields ? c.id::text
  on conflict(contact_id,custom_field_id) do update set value=excluded.value;
  update meta_leads set submission=payload,contact_id=person,retry_at=null,error=null
    where account_id=workspace and lead_id=lead;
  return person;
end $$;
revoke all on function import_meta_lead(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function import_meta_lead(uuid,text,jsonb) to service_role;
