-- Phase 10, task 7: changes to a person's privacy choices go in the audit log (SECURITY §12).
--
-- The choices: letting providers that may train on chats answer (Gemini's free tier), memory,
-- and remembering automatically. They are changed by the person's own token, through the API or
-- straight through the database API, and the trigger records each change either way. The person
-- can read their own entries (and finds them in their data download); nobody can change one.

create or replace function private.audit_privacy_choices()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_by text := case
    when (select auth.uid()) = new.user_id then 'self'
    when (select auth.uid()) is null then 'service'
    else 'other'
  end;
begin
  if new.allow_training_providers is distinct from old.allow_training_providers then
    insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
    values (new.user_id, 'consent.training_providers', 'user_preferences', new.user_id::text,
            jsonb_build_object('allowed', new.allow_training_providers, 'by', v_by));
  end if;
  if new.memory_enabled is distinct from old.memory_enabled then
    insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
    values (new.user_id, 'consent.memory', 'user_preferences', new.user_id::text,
            jsonb_build_object('allowed', new.memory_enabled, 'by', v_by));
  end if;
  if new.memory_auto_extract is distinct from old.memory_auto_extract then
    insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
    values (new.user_id, 'consent.memory_auto_extract', 'user_preferences', new.user_id::text,
            jsonb_build_object('allowed', new.memory_auto_extract, 'by', v_by));
  end if;
  return null;
end;
$$;
revoke execute on function private.audit_privacy_choices() from public, anon, authenticated;

create trigger audit_privacy_choices
  after update of allow_training_providers, memory_enabled, memory_auto_extract
  on public.user_preferences
  for each row execute function private.audit_privacy_choices();
