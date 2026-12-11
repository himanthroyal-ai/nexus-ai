-- Local development seed (runs on `pnpm db:reset`; never on production). No user data.
-- Providers with their data policies (FREE_TIER_MATRIX §2). Models and tool definitions arrive
-- with the router (Phase 4) and the tool registry (Phase 7), which are their source of truth.
insert into public.model_providers (id, display_name, data_policy, notes) values
  ('groq', 'Groq', 'no_training', 'Not permitted to use inputs or outputs for training.'),
  ('workers-ai', 'Cloudflare Workers AI', 'no_training', 'No training on inference inputs; not retained.'),
  ('gemini', 'Google Gemini', 'may_train_free_tier', 'Opt-in only; never receives private context (ADR-016).'),
  ('ollama', 'Ollama (local)', 'no_training', 'Runs on the developer''s machine.')
on conflict (id) do nothing;
