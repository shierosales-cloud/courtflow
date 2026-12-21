-- CourtFlow v98: lower Supabase usage (Free plan friendly).
-- Paste into Supabase > SQL Editor > Run. Safe to run again. It only ADDS two functions; no table or data is changed.
-- The app works without this file (it falls back to the older get_live), but Live View then downloads far more data.

-- 1) Live View poll: returns {"same":true} (a few bytes) when nothing changed since p_since, and otherwise the snapshot
--    WITHOUT the per-player rating histories (hx), which are fetched only when a player opens their own history.
--    Same security rule as get_live: only while the organizer's session is running and still shares this exact code.
create or replace function public.get_live_v2(p_code text, p_since timestamptz default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select case
           when p_since is not null and l.updated_at = p_since
             then jsonb_build_object('same', true)
           else jsonb_build_object('data', l.data - 'hx', 'updated_at', l.updated_at)
         end
  from public.cf_live l
  join public.cf_state s on s.user_id = l.user_id
  where l.code = p_code and s.data -> 'sess' ->> 'share' = p_code
$$;
revoke all on function public.get_live_v2(text, timestamptz) from public;
grant execute on function public.get_live_v2(text, timestamptz) to anon, authenticated;

-- 2) One player's recent rating history for the live viewer (called only when a player taps their name).
create or replace function public.get_live_hist(p_code text, p_name text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(l.data -> 'hx' -> p_name, '[]'::jsonb)
  from public.cf_live l
  join public.cf_state s on s.user_id = l.user_id
  where l.code = p_code and s.data -> 'sess' ->> 'share' = p_code
$$;
revoke all on function public.get_live_hist(text, text) from public;
grant execute on function public.get_live_hist(text, text) to anon, authenticated;

-- Optional: see how big each account's saved data is (read-only).
-- select u.email, pg_size_pretty(pg_column_size(s.data)::bigint) as stored_size,
--        jsonb_array_length(coalesce(s.data->'sessions','[]'::jsonb)) as sessions
-- from public.cf_state s join auth.users u on u.id = s.user_id order by pg_column_size(s.data) desc;
