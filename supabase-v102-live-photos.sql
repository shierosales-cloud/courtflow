-- CourtFlow v102: stop sending every player's photo to every Live View viewer on every update (Supabase Free plan egress).
-- Paste into Supabase > SQL Editor > Run. Safe to run again. It only replaces/adds two functions; no table or data is changed.
-- Run it AFTER (or instead of) supabase-v98-lower-usage.sql: it redefines get_live_v2 (same name and inputs) and keeps get_live_hist.
-- Without this file the Live View still works, but each update then carries the small photo set again.

-- 1) Live View poll: "same" when nothing changed, otherwise the snapshot WITHOUT rating histories (hx) and WITHOUT photo thumbnails (px).
create or replace function public.get_live_v2(p_code text, p_since timestamptz default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select case
           when p_since is not null and l.updated_at = p_since
             then jsonb_build_object('same', true)
           else jsonb_build_object('data', l.data - 'hx' - 'px', 'updated_at', l.updated_at)
         end
  from public.cf_live l
  join public.cf_state s on s.user_id = l.user_id
  where l.code = p_code and s.data -> 'sess' ->> 'share' = p_code
$$;
revoke all on function public.get_live_v2(text, timestamptz) from public;
grant execute on function public.get_live_v2(text, timestamptz) to anon, authenticated;

-- 2) Player photo thumbnails for the live viewer. Called once per viewer (and again only for new or changed photos).
--    p_have = names the viewer already has up to date, so they are not sent again.
--    Same security rule as get_live: only while the organizer's session is running and still shares this exact code.
create or replace function public.get_live_px(p_code text, p_have text[] default '{}')
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
  from public.cf_live l
  join public.cf_state s on s.user_id = l.user_id
  cross join lateral jsonb_each(coalesce(l.data -> 'px', '{}'::jsonb)) e
  where l.code = p_code
    and s.data -> 'sess' ->> 'share' = p_code
    and not (e.key = any (coalesce(p_have, '{}'::text[])))
$$;
revoke all on function public.get_live_px(text, text[]) from public;
grant execute on function public.get_live_px(text, text[]) to anon, authenticated;

-- Check (read-only): all three live functions should be listed.
-- select proname from pg_proc where proname in ('get_live_v2','get_live_px','get_live_hist') order by 1;
