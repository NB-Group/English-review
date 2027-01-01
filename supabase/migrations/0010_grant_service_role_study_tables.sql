-- service_role 需要直接读写学习相关表（register-student 等 Edge Function 使用
-- admin.from('profiles').insert(...) 等）。此前 default privileges 只给了
-- service_role Dxtm（无 SELECT/INSERT/UPDATE/DELETE），导致注册 409 失败。
grant select, insert, update, delete on public.profiles to service_role;
grant select, insert, update, delete on public.user_settings to service_role;
grant select, insert, update, delete on public.user_preferences to service_role;
grant select, insert, update, delete on public.learning_states to service_role;
grant select, insert, update, delete on public.study_review_events to service_role;
grant select, insert, update, delete on public.study_vocabulary_ai_quota to service_role;
grant select, insert, update, delete on public.study_legacy_accounts to service_role;
