-- Settings (Phase 9): the language answers are written in.
--
-- `und` (BCP 47's "undetermined") means no language was chosen: each answer is written in the
-- language of its message, as before. It is the default from now on. Until this phase nobody
-- could choose a language, so every stored `en` is the old default, not a choice, and becomes
-- `und`. A chosen language (Settings → Personalization) makes every answer use it.
alter table public.user_preferences alter column preferred_language set default 'und';

update public.user_preferences set preferred_language = 'und' where preferred_language = 'en';
