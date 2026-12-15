-- NEXUS AI: download your data, and delete your account (Phase 9, task 2; SECURITY §9).

-- ── export_my_data: everything NEXUS holds about the signed-in user ───────────────────────
-- One JSON document, built here so the Worker passes it on without parsing it (its CPU time
-- is limited). It runs as the user, so Row Level Security applies as well as the filters.
-- Columns are named, never `*`: a column added later joins the export only when it is added
-- here. Left out: search indexes and embeddings (numbers derived from the text, which is
-- included), the text of documents' passages (the files themselves download from the
-- Knowledge page), and state the app keeps to resume a task.
create function public.export_my_data()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'sign in to export your data' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'format', 'nexus-export',
    'version', 1,
    'exported_at', now(),
    'account_id', v_user,
    'about', 'Everything NEXUS AI holds about you. Your documents and pictures themselves are '
      || 'not in this file: download them from NEXUS. Embeddings and search indexes are left '
      || 'out: they are numbers derived from the text, which is here.',
    'profile', (
      select to_jsonb(r) from (
        select p.display_name, p.avatar_url, p.timezone, p.age_confirmed_at,
               p.terms_accepted_at, p.terms_version, p.onboarded_at, p.created_at
        from public.profiles p where p.id = v_user) r),
    'preferences', (
      select to_jsonb(r) from (
        select u.custom_instructions, u.response_style, u.preferred_language, u.default_model,
               u.memory_enabled, u.memory_auto_extract, u.web_search_default,
               u.allow_training_providers, u.theme, u.updated_at
        from public.user_preferences u where u.user_id = v_user) r),
    'projects', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select x.id, x.name, x.description, x.instructions, x.archived_at, x.created_at,
               x.updated_at
        from public.projects x where x.owner_id = v_user) r), '[]'::jsonb),
    'conversations', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select c.id, c.project_id, c.title, c.pinned, c.archived_at, c.private_context,
               c.model_preference, c.active_leaf_id, c.summary, c.created_at, c.updated_at
        from public.conversations c where c.owner_id = v_user) r), '[]'::jsonb),
    'messages', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select m.id, m.conversation_id, m.parent_id, m.role, m.content, m.parts, m.checks,
               m.status, m.error_code, m.provider, m.model, m.fallback_from, m.input_tokens,
               m.output_tokens, m.latency_ms, m.created_at, m.updated_at
        from public.messages m where m.owner_id = v_user) r), '[]'::jsonb),
    'message_feedback', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.message_id) from (
        select f.message_id, f.rating, f.reason, f.comment, f.created_at, f.updated_at
        from public.message_feedback f where f.owner_id = v_user) r), '[]'::jsonb),
    'citations', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.message_id, r.ordinal) from (
        select ci.message_id, ci.ordinal, ci.source_type, ci.title, ci.url, ci.quote,
               ci.verified, ci.created_at
        from public.message_citations ci where ci.owner_id = v_user) r), '[]'::jsonb),
    'memories', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select me.id, me.kind, me.content, me.pinned, me.importance, me.confidence,
               me.source_conversation_id, me.source_message_id, me.superseded_by,
               me.expires_at, me.access_count, me.last_accessed_at, me.created_at,
               me.updated_at
        from public.memory_items me where me.owner_id = v_user) r), '[]'::jsonb),
    'documents', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select d.id, d.title, d.filename, d.mime_type, d.size_bytes, d.page_count, d.language,
               d.status, d.chunk_count, d.created_at, d.updated_at
        from public.documents d where d.owner_id = v_user) r), '[]'::jsonb),
    'knowledge_bases', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select k.id, k.project_id, k.name, k.description, k.created_at, k.updated_at,
               coalesce((select jsonb_agg(kd.document_id order by kd.added_at, kd.document_id)
                         from public.knowledge_base_documents kd
                         where kd.knowledge_base_id = k.id and kd.owner_id = v_user),
                        '[]'::jsonb) as document_ids
        from public.knowledge_bases k where k.owner_id = v_user) r), '[]'::jsonb),
    'pictures', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select a.id, a.conversation_id, a.mime_type, a.size_bytes, a.width, a.height, a.status,
               a.created_at,
               (select ma.message_id from public.message_attachments ma
                where ma.attachment_id = a.id and ma.owner_id = v_user
                limit 1) as message_id
        from public.attachments a where a.owner_id = v_user) r), '[]'::jsonb),
    'tasks', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select t.id, t.conversation_id, t.message_id, t.goal, t.plan, t.status, t.iterations,
               t.tool_calls, t.error_code, t.started_at, t.finished_at, t.created_at,
               coalesce((select jsonb_agg(to_jsonb(s) order by s.step, s.created_at) from (
                 select e.step, e.tool_name, e.kind, e.action, e.summary, e.input, e.output,
                        e.status, e.error, e.approved_at, e.created_at
                 from public.tool_executions e
                 where e.run_id = t.id and e.owner_id = v_user) s), '[]'::jsonb) as steps
        from public.agent_runs t where t.owner_id = v_user) r), '[]'::jsonb),
    'daily_usage', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.day) from (
        select du.day, du.messages, du.tokens, du.web_searches, du.speech_seconds,
               du.images_uploaded, du.documents_ingested, du.chunks_indexed
        from public.user_daily_usage du where du.user_id = v_user) r), '[]'::jsonb),
    'model_calls', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select mu.id, mu.provider_id, mu.model_id, mu.purpose, mu.outcome, mu.input_tokens,
               mu.output_tokens, mu.latency_ms, mu.created_at
        from public.model_usage mu where mu.owner_id = v_user) r), '[]'::jsonb),
    'security_log', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
        select al.id, al.action, al.target_type, al.target_id, al.metadata, al.created_at
        from public.audit_logs al where al.actor_id = v_user) r), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;

-- ── account_deleted: after the Worker deletes an account ──────────────────────────────────
-- Deleting the auth user removes every row of theirs (each table's owner key cascades; usage
-- counts and audit records keep their numbers without the person). This records the deletion
-- and returns the account's files, which Storage keeps until the Worker deletes them; any it
-- misses, the hourly cleanup deletes as files nothing owns. Called with the secret key only.
create function public.account_deleted(p_user_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'account still exists' using errcode = 'P0001';
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id)
  values (null, 'account.delete', 'user', p_user_id::text);

  return jsonb_build_object(
    'documents', coalesce((
      select jsonb_agg(o.name order by o.name) from storage.objects o
      where o.bucket_id = 'documents'
        and (storage.foldername(o.name))[1] = p_user_id::text), '[]'::jsonb),
    'attachments', coalesce((
      select jsonb_agg(o.name order by o.name) from storage.objects o
      where o.bucket_id = 'attachments'
        and (storage.foldername(o.name))[1] = p_user_id::text), '[]'::jsonb));
end;
$$;
revoke execute on function public.account_deleted(uuid) from public, anon, authenticated;
grant execute on function public.account_deleted(uuid) to service_role;
