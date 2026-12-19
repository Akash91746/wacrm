-- One snapshot for the send boundary, quoted-message ownership and latest reply.
create or replace function public.automation_workflow_reply(
  workspace uuid, person uuid, sent_ids text[]
) returns table(has_reply boolean, content_text text, content_type text, interactive_reply_id text)
language sql stable security invoker set search_path = '' as $$
  with sent as materialized (
    select m.id, m.created_at, m.conversation_id
    from public.conversations c
    join public.messages m on m.conversation_id = c.id
    where c.account_id = workspace and c.contact_id = person
      and m.message_id = any(sent_ids) and m.sender_type = 'bot'
      and m.status in ('sent', 'delivered', 'read') and m.created_at is not null
  ), first_send as (
    select conversation_id, min(created_at) as started from sent group by conversation_id
  )
  select r.id is not null, r.content_text, r.content_type, r.interactive_reply_id
  from first_send f
  left join lateral (
    select m.id, m.content_text, m.content_type, m.interactive_reply_id
    from public.messages m
    where m.conversation_id = f.conversation_id and m.sender_type = 'customer'
      and m.status in ('sent', 'delivered', 'read')
      -- Meta timestamps have second precision. An explicit quote proves
      -- causality even if both messages fall within the same second.
      and m.created_at >= date_trunc('second', f.started)
      and ((m.reply_to_message_id is null and m.created_at > f.started)
        or m.reply_to_message_id in (select id from sent))
    order by m.created_at desc, m.id desc limit 1
  ) r on true;
$$;
revoke all on function public.automation_workflow_reply(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.automation_workflow_reply(uuid, uuid, text[]) to service_role;
