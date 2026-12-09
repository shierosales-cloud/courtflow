-- CourtFlow v53: (1) organizer-set number of stamps for a reward, (2) automatic winner vouchers
-- Run ONCE in the Supabase SQL editor for an existing project AFTER the other CourtFlow .sql files.
-- It is safe to run again. Existing players keep every stamp they have and every reward they were issued.
--
-- What changes
--   * The reward no longer has to be exactly 10 stamps. The organizer picks 3-20 in Club Rewards settings.
--   * Each member now tracks where their current card started (cycle_start), so changing the number later never
--     removes stamps, never duplicates a reward and never blocks a reward.
--   * New table cf_loyalty_vouchers + functions for winner vouchers (Top 1 Overall / Men / Women / Most Improved),
--     manual vouchers, approval, cancel and redeem. Stamp reward codes and voucher codes both redeem on the same screen.

-- ============================================================================================
-- 1) stamp target: allow 3-20 instead of exactly 10
-- ============================================================================================
do $$
declare c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public' and rel.relname = 'cf_loyalty_programs' and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%stamp_target%'
  loop
    execute format('alter table public.cf_loyalty_programs drop constraint %I', c.conname);
  end loop;
  alter table public.cf_loyalty_programs
    add constraint cf_loyalty_programs_stamp_target_range check (stamp_target between 3 and 20);
end $$;

-- ============================================================================================
-- 2) member cycle tracking (stamps counted on the current card = total_stamps - cycle_start)
-- ============================================================================================
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cf_loyalty_members' and column_name = 'cycle_start'
  ) then
    alter table public.cf_loyalty_members add column cycle_start integer not null default 0 check (cycle_start >= 0);
    -- existing members: they have been using 10-stamp cards, so their current card started at the last multiple of 10
    update public.cf_loyalty_members set cycle_start = total_stamps - mod(total_stamps, 10);
  end if;
end $$;

-- ============================================================================================
-- 3) save program: accepts config.stampTarget (3-20) and checks the voucher settings
-- ============================================================================================
create or replace function public.cf_save_loyalty_program(p_is_active boolean, p_config jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid; v_config jsonb; v_target integer := 10; v_k text;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then raise exception 'Invalid card design'; end if;
  if octet_length(p_config::text) > 100000 then raise exception 'Card settings are too large'; end if;
  if length(coalesce(p_config->>'programName','')) > 60 then raise exception 'Program name is too long'; end if;
  if length(coalesce(p_config->>'subtitle','')) > 100 then raise exception 'Subtitle is too long'; end if;
  if length(coalesce(p_config->>'welcomeMessage','')) > 240 then raise exception 'Welcome message is too long'; end if;
  if length(coalesce(p_config->>'rewardTitle','')) > 100 then raise exception 'Reward title is too long'; end if;
  if coalesce(p_config->>'stampTarget','') <> '' then
    if (p_config->>'stampTarget') !~ '^[0-9]{1,2}$' then
      raise exception 'Stamps needed for a reward must be a whole number from 3 to 20';
    end if;
    v_target := (p_config->>'stampTarget')::integer;
    if v_target < 3 or v_target > 20 then
      raise exception 'Stamps needed for a reward must be a whole number from 3 to 20';
    end if;
  end if;
  if p_config ? 'vouchers' and jsonb_typeof(p_config->'vouchers') <> 'object' then
    raise exception 'Invalid voucher settings';
  end if;
  foreach v_k in array array['top_overall','top_men','top_women','most_improved'] loop
    if length(coalesce(p_config->'vouchers'->'awards'->v_k->>'label','')) > 40 then
      raise exception 'Voucher reward names must be 40 characters or fewer';
    end if;
  end loop;
  v_config := jsonb_set(p_config, '{stampTarget}', to_jsonb(v_target), true);
  insert into public.cf_loyalty_programs(owner_id, is_active, stamp_target, config)
  values(auth.uid(), coalesce(p_is_active,false), v_target, v_config)
  on conflict (owner_id) do update
    set is_active = excluded.is_active, stamp_target = excluded.stamp_target, config = excluded.config, updated_at = now()
  returning id into v_id;
  return jsonb_build_object('id',v_id,'is_active',coalesce(p_is_active,false),'stamp_target',v_target,'config',v_config);
end; $$;
revoke all on function public.cf_save_loyalty_program(boolean,jsonb) from public;
grant execute on function public.cf_save_loyalty_program(boolean,jsonb) to authenticated;

-- ============================================================================================
-- 4) organizer member list (progress now uses the card start and the organizer's target)
-- ============================================================================================
create or replace function public.cf_get_my_loyalty_members()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_result jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'member_id',m.id,'player_profile_id',m.player_profile_id,'player_name',p.display_name,
    'card_number',m.card_number,'status',m.status,'membership_type',m.membership_type,'total_stamps',m.total_stamps,
    'progress',least(greatest(m.total_stamps-m.cycle_start,0),pr.stamp_target),'stamp_target',pr.stamp_target,
    'total_rewards',coalesce(r.total,0),'available_rewards',coalesce(r.available,0),
    'enrolled_at',m.enrolled_at
  ) order by p.display_name),'[]'::jsonb) into v_result
  from public.cf_loyalty_members m
  join public.cf_player_profiles p on p.id=m.player_profile_id
  join public.cf_loyalty_programs pr on pr.id=m.program_id
  left join lateral (select count(*)::integer total,count(*) filter(where status='available')::integer available
    from public.cf_loyalty_rewards where member_id=m.id) r on true
  where m.owner_id=auth.uid();
  return v_result;
end; $$;
revoke all on function public.cf_get_my_loyalty_members() from public;
grant execute on function public.cf_get_my_loyalty_members() to authenticated;

-- ============================================================================================
-- 5) stamp award: reward every time the current card reaches the organizer's target
-- ============================================================================================
create or replace function public.cf_award_session_loyalty_stamps(p_session_key text, p_session_name text, p_attendees jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_program_id uuid; v_target integer; v_attendee jsonb; v_name text; v_profile_id uuid; v_ids uuid[];
  v_member_id uuid; v_tx uuid; v_total integer; v_cycle integer; v_awarded integer := 0; v_rewards integer := 0;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  if coalesce(length(trim(p_session_key)),0)=0 then raise exception 'Missing session reference'; end if;
  if jsonb_typeof(p_attendees)<>'array' then raise exception 'Invalid attendee list'; end if;
  select id, stamp_target into v_program_id, v_target from public.cf_loyalty_programs where owner_id=auth.uid() and is_active=true;
  if v_program_id is null then return jsonb_build_object('awarded',0,'rewards',0,'reason','Loyalty program is not active'); end if;
  for v_attendee in select value from jsonb_array_elements(p_attendees) loop
    v_profile_id := null;
    if coalesce(v_attendee->>'profile_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select id into v_profile_id from public.cf_player_profiles where id=(v_attendee->>'profile_id')::uuid and owner_id=auth.uid();
    end if;
    v_name := trim(coalesce(v_attendee->>'name',''));
    if v_profile_id is null and v_name<>'' then
      select array_agg(id) into v_ids from (
        select id from public.cf_player_profiles where owner_id=auth.uid() and lower(display_name)=lower(v_name) limit 2
      ) q;
      if coalesce(cardinality(v_ids),0)=1 then v_profile_id := v_ids[1]; end if;
    end if;
    if v_profile_id is null then continue; end if;
    select id into v_member_id from public.cf_loyalty_members
      where owner_id=auth.uid() and program_id=v_program_id and player_profile_id=v_profile_id and status='active';
    if v_member_id is null then continue; end if;
    v_tx := null;
    insert into public.cf_loyalty_transactions(owner_id,member_id,transaction_type,stamp_delta,session_key,session_name,created_by)
    values(auth.uid(),v_member_id,'stamp_award',1,p_session_key,p_session_name,auth.uid())
    on conflict do nothing returning id into v_tx;
    if v_tx is null then continue; end if;
    update public.cf_loyalty_members set total_stamps=total_stamps+1,updated_at=now()
      where id=v_member_id returning total_stamps, cycle_start into v_total, v_cycle;
    v_awarded := v_awarded+1;
    -- one reward each time the current card is full (also covers an organizer lowering the target mid-card)
    while v_total - v_cycle >= v_target loop
      v_cycle := v_cycle + v_target;
      insert into public.cf_loyalty_rewards(owner_id,member_id,milestone_no,redemption_code)
      values(auth.uid(),v_member_id,
        (select coalesce(max(milestone_no),0)+1 from public.cf_loyalty_rewards where member_id=v_member_id),
        upper(substr(encode(gen_random_bytes(8),'hex'),1,12)))
      on conflict do nothing;
      if found then v_rewards := v_rewards+1; end if;
    end loop;
    update public.cf_loyalty_members set cycle_start=v_cycle where id=v_member_id;
  end loop;
  return jsonb_build_object('awarded',v_awarded,'rewards',v_rewards);
end; $$;
revoke all on function public.cf_award_session_loyalty_stamps(text,text,jsonb) from public;
grant execute on function public.cf_award_session_loyalty_stamps(text,text,jsonb) to authenticated;

-- ============================================================================================
-- 6) winner vouchers
-- ============================================================================================
create table if not exists public.cf_loyalty_vouchers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  player_profile_id uuid not null references public.cf_player_profiles(id) on delete cascade,
  award_type text not null check (award_type in ('top_overall','top_men','top_women','most_improved','manual')),
  label text not null check (char_length(label) between 1 and 40),
  session_key text,
  session_name text,
  redemption_code text not null unique,
  status text not null default 'available' check (status in ('pending','available','redeemed','cancelled')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz,
  redeemed_at timestamptz,
  redeemed_by uuid references auth.users(id),
  redeemed_session_name text
);
-- a player can only get each award once per session (makes re-sending a session safe)
create unique index if not exists cf_loyalty_voucher_one_per_award_session
  on public.cf_loyalty_vouchers(player_profile_id, session_key, award_type)
  where session_key is not null;
create index if not exists cf_loyalty_vouchers_owner_idx on public.cf_loyalty_vouchers(owner_id, status, issued_at desc);
create index if not exists cf_loyalty_vouchers_profile_idx on public.cf_loyalty_vouchers(player_profile_id, status);
alter table public.cf_loyalty_vouchers enable row level security;
revoke all on public.cf_loyalty_vouchers from anon, public, authenticated;

-- 6a) issue vouchers for a finished session.
--     The app sends the top-ranked CANDIDATES for each award (name, rank, games played); the organizer's saved voucher
--     settings decide which awards are on, the reward name, minimum players/matches, ties, one-per-player,
--     expiry and whether the organizer must approve first.
create or replace function public.cf_issue_session_vouchers(p_session_key text, p_session_name text, p_players integer, p_candidates jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_vo jsonb; v_award text; v_label text; v_cand jsonb; v_aw jsonb;
  v_min_players integer; v_min_matches integer; v_days integer; v_one boolean; v_manual boolean; v_all_ties boolean;
  v_best integer; v_taken integer; v_profile uuid; v_ids uuid[]; v_name text; v_id uuid; v_exp timestamptz; v_status text;
  v_issued integer := 0; v_pending integer := 0; v_skipped integer := 0; v_seen uuid[] := '{}';
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  if coalesce(length(trim(p_session_key)),0)=0 then raise exception 'Missing session reference'; end if;
  if p_candidates is null or jsonb_typeof(p_candidates)<>'object' then raise exception 'Invalid winners list'; end if;
  select config->'vouchers' into v_vo from public.cf_loyalty_programs where owner_id=auth.uid();
  if v_vo is null or coalesce(v_vo->>'enabled','false') <> 'true' then
    return jsonb_build_object('issued',0,'pending',0,'skipped',0,'reason','Winner vouchers are off');
  end if;
  v_min_players := case when coalesce(v_vo->>'minPlayers','') ~ '^[0-9]{1,3}$' then (v_vo->>'minPlayers')::integer else 0 end;
  v_min_matches := case when coalesce(v_vo->>'minMatches','') ~ '^[0-9]{1,3}$' then (v_vo->>'minMatches')::integer else 0 end;
  v_days        := case when coalesce(v_vo->>'expiryDays','') ~ '^[0-9]{1,3}$' then least((v_vo->>'expiryDays')::integer,365) else 30 end;
  v_one         := coalesce(v_vo->>'onePerPlayer','true') <> 'false';
  v_manual      := coalesce(v_vo->>'approval','auto') = 'manual';
  v_all_ties    := coalesce(v_vo->>'ties','all') <> 'first';
  if coalesce(p_players,0) < v_min_players then
    return jsonb_build_object('issued',0,'pending',0,'skipped',0,'reason','Not enough players in this session');
  end if;
  foreach v_award in array array['top_overall','top_men','top_women','most_improved'] loop
    if coalesce(v_vo->'awards'->v_award->>'on','false') <> 'true' then continue; end if;
    v_aw := p_candidates->v_award;
    if v_aw is null or jsonb_typeof(v_aw)<>'array' then continue; end if;
    v_label := left(coalesce(nullif(trim(v_vo->'awards'->v_award->>'label'),''),'Free Session'),40);
    -- best (lowest) rank among candidates who played enough matches
    select min((c.value->>'rank')::integer) into v_best
    from jsonb_array_elements(v_aw) c
    where coalesce(c.value->>'rank','') ~ '^[0-9]{1,4}$' and coalesce(c.value->>'games','') ~ '^[0-9]{1,4}$'
      and (c.value->>'games')::integer >= v_min_matches;
    if v_best is null then continue; end if;
    v_taken := 0;
    for v_cand in select c.value from jsonb_array_elements(v_aw) c
      where coalesce(c.value->>'rank','') ~ '^[0-9]{1,4}$' and coalesce(c.value->>'games','') ~ '^[0-9]{1,4}$'
        and (c.value->>'rank')::integer = v_best and (c.value->>'games')::integer >= v_min_matches
    loop
      if not v_all_ties and v_taken >= 1 then exit; end if;
      v_profile := null;
      if coalesce(v_cand->>'profile_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        select id into v_profile from public.cf_player_profiles where id=(v_cand->>'profile_id')::uuid and owner_id=auth.uid();
      end if;
      v_name := trim(coalesce(v_cand->>'name',''));
      if v_profile is null and v_name<>'' then
        select array_agg(id) into v_ids from (
          select id from public.cf_player_profiles where owner_id=auth.uid() and lower(display_name)=lower(v_name) limit 2
        ) q;
        if coalesce(cardinality(v_ids),0)=1 then v_profile := v_ids[1]; end if;
      end if;
      if v_profile is null then v_skipped := v_skipped+1; continue; end if;
      if v_one and (v_profile = any(v_seen) or exists(
           select 1 from public.cf_loyalty_vouchers where player_profile_id=v_profile and session_key=p_session_key)) then
        v_skipped := v_skipped+1; continue;
      end if;
      v_status := case when v_manual then 'pending' else 'available' end;
      v_exp := case when v_manual or v_days=0 then null else now() + make_interval(days => v_days) end;
      v_id := null;
      insert into public.cf_loyalty_vouchers(owner_id,player_profile_id,award_type,label,session_key,session_name,redemption_code,status,expires_at)
      values(auth.uid(),v_profile,v_award,v_label,p_session_key,left(coalesce(p_session_name,''),100),
             'V'||upper(substr(encode(gen_random_bytes(8),'hex'),1,11)),v_status,v_exp)
      on conflict do nothing returning id into v_id;
      v_taken := v_taken+1;
      if v_id is null then v_skipped := v_skipped+1; continue; end if;
      v_seen := v_seen || v_profile;
      if v_manual then v_pending := v_pending+1; else v_issued := v_issued+1; end if;
    end loop;
  end loop;
  return jsonb_build_object('issued',v_issued,'pending',v_pending,'skipped',v_skipped);
end; $$;
revoke all on function public.cf_issue_session_vouchers(text,text,integer,jsonb) from public;
grant execute on function public.cf_issue_session_vouchers(text,text,integer,jsonb) to authenticated;

-- 6b) organizer list of vouchers (latest 200)
create or replace function public.cf_get_my_vouchers()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_result jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  select coalesce(jsonb_agg(q.x order by q.issued_at desc),'[]'::jsonb) into v_result from (
    select v.issued_at, jsonb_build_object(
      'id',v.id,'player_profile_id',v.player_profile_id,'player_name',p.display_name,'award_type',v.award_type,
      'label',v.label,'session_name',v.session_name,'code',v.redemption_code,
      'status',case when v.status='available' and v.expires_at is not null and v.expires_at<now() then 'expired' else v.status end,
      'issued_at',v.issued_at,'expires_at',v.expires_at,'redeemed_at',v.redeemed_at) as x
    from public.cf_loyalty_vouchers v
    join public.cf_player_profiles p on p.id=v.player_profile_id
    where v.owner_id=auth.uid()
    order by v.issued_at desc limit 200
  ) q;
  return v_result;
end; $$;
revoke all on function public.cf_get_my_vouchers() from public;
grant execute on function public.cf_get_my_vouchers() to authenticated;

-- 6c) approve a pending voucher, or cancel a pending/available one
create or replace function public.cf_set_voucher_status(p_id uuid, p_action text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_days integer; v_vo jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  if p_action = 'approve' then
    select config->'vouchers' into v_vo from public.cf_loyalty_programs where owner_id=auth.uid();
    v_days := case when coalesce(v_vo->>'expiryDays','') ~ '^[0-9]{1,3}$' then least((v_vo->>'expiryDays')::integer,365) else 30 end;
    update public.cf_loyalty_vouchers
      set status='available', expires_at = case when v_days=0 then null else now() + make_interval(days => v_days) end
      where id=p_id and owner_id=auth.uid() and status='pending';
  elsif p_action = 'cancel' then
    update public.cf_loyalty_vouchers set status='cancelled'
      where id=p_id and owner_id=auth.uid() and status in ('pending','available');
  else
    raise exception 'Unknown voucher action';
  end if;
  if not found then raise exception 'Voucher not found or already finished'; end if;
  return true;
end; $$;
revoke all on function public.cf_set_voucher_status(uuid,text) from public;
grant execute on function public.cf_set_voucher_status(uuid,text) to authenticated;

-- 6d) organizer issues a voucher by hand to any registered player
create or replace function public.cf_organizer_issue_voucher(p_profile_id uuid, p_label text, p_expiry_days integer default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_vo jsonb; v_days integer; v_label text; v_id uuid; v_code text;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  v_label := left(trim(coalesce(p_label,'')),40);
  if v_label = '' then raise exception 'Enter the voucher reward name'; end if;
  if not exists(select 1 from public.cf_player_profiles where id=p_profile_id and owner_id=auth.uid()) then
    raise exception 'Player not found';
  end if;
  if p_expiry_days is null then
    select config->'vouchers' into v_vo from public.cf_loyalty_programs where owner_id=auth.uid();
    v_days := case when coalesce(v_vo->>'expiryDays','') ~ '^[0-9]{1,3}$' then least((v_vo->>'expiryDays')::integer,365) else 30 end;
  else
    v_days := greatest(0,least(p_expiry_days,365));
  end if;
  v_code := 'V'||upper(substr(encode(gen_random_bytes(8),'hex'),1,11));
  insert into public.cf_loyalty_vouchers(owner_id,player_profile_id,award_type,label,redemption_code,status,expires_at)
  values(auth.uid(),p_profile_id,'manual',v_label,v_code,'available',case when v_days=0 then null else now() + make_interval(days => v_days) end)
  returning id into v_id;
  return jsonb_build_object('id',v_id,'code',v_code);
end; $$;
revoke all on function public.cf_organizer_issue_voucher(uuid,text,integer) from public;
grant execute on function public.cf_organizer_issue_voucher(uuid,text,integer) to authenticated;

-- 6e) one redeem screen for both stamp rewards and winner vouchers
create or replace function public.cf_redeem_loyalty_reward(p_code text, p_session_name text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_reward public.cf_loyalty_rewards%rowtype; v_v public.cf_loyalty_vouchers%rowtype; v_player text;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  update public.cf_loyalty_rewards set status='redeemed',redeemed_at=now(),redeemed_by=auth.uid(),redeemed_session_name=left(coalesce(p_session_name,''),100)
  where owner_id=auth.uid() and upper(redemption_code)=upper(trim(p_code)) and status='available'
  returning * into v_reward;
  if v_reward.id is not null then
    select p.display_name into v_player from public.cf_loyalty_members m join public.cf_player_profiles p on p.id=m.player_profile_id where m.id=v_reward.member_id;
    return jsonb_build_object('success',true,'kind','stamp','player_name',v_player,'reward_id',v_reward.id,'redeemed_at',v_reward.redeemed_at);
  end if;
  update public.cf_loyalty_vouchers set status='redeemed',redeemed_at=now(),redeemed_by=auth.uid(),redeemed_session_name=left(coalesce(p_session_name,''),100)
  where owner_id=auth.uid() and upper(redemption_code)=upper(trim(p_code)) and status='available'
    and (expires_at is null or expires_at > now())
  returning * into v_v;
  if v_v.id is null then
    raise exception 'Reward code is invalid, already redeemed, expired or belongs to another organizer';
  end if;
  select display_name into v_player from public.cf_player_profiles where id=v_v.player_profile_id;
  return jsonb_build_object('success',true,'kind','voucher','player_name',v_player,'label',v_v.label,'reward_id',v_v.id,'redeemed_at',v_v.redeemed_at);
end; $$;
revoke all on function public.cf_redeem_loyalty_reward(text,text) from public;
grant execute on function public.cf_redeem_loyalty_reward(text,text) to authenticated;

-- ============================================================================================
-- 7) player-facing card + portal: progress/target + the player's available vouchers
-- ============================================================================================
create or replace function public.cf_get_public_loyalty_card(p_card_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_result jsonb;
begin
  if p_card_token is null or length(p_card_token)<40 then return null; end if;
  select jsonb_build_object(
    'player_name',p.display_name,'card_number',m.card_number,'membership_type',m.membership_type,'total_stamps',m.total_stamps,
    'progress',least(greatest(m.total_stamps-m.cycle_start,0),pr.stamp_target),'stamp_target',pr.stamp_target,
    'available_rewards',coalesce(r.available,0),
    'available_reward_codes',coalesce(r.codes,'[]'::jsonb),
    'vouchers',coalesce((
      select jsonb_agg(jsonb_build_object('label',v.label,'code',v.redemption_code,'award_type',v.award_type,'expires_at',v.expires_at,'session_name',v.session_name) order by v.issued_at)
      from public.cf_loyalty_vouchers v
      where v.player_profile_id=m.player_profile_id and v.status='available' and (v.expires_at is null or v.expires_at>now())),'[]'::jsonb),
    'program_name',pr.config->>'programName','config',pr.config,'status',m.status
  ) into v_result
  from public.cf_loyalty_members m join public.cf_player_profiles p on p.id=m.player_profile_id
  join public.cf_loyalty_programs pr on pr.id=m.program_id
  left join lateral (select count(*)::integer available,
      coalesce(jsonb_agg(redemption_code order by issued_at),'[]'::jsonb) codes
    from public.cf_loyalty_rewards where member_id=m.id and status='available') r on true
  where m.card_token_hash=encode(digest(p_card_token,'sha256'),'hex') and m.status='active';
  return v_result;
end; $$;
revoke all on function public.cf_get_public_loyalty_card(text) from public;
grant execute on function public.cf_get_public_loyalty_card(text) to anon, authenticated;

create or replace function public.cf_get_player_portal(p_access_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_profile public.cf_player_profiles%rowtype;
  v_loyalty jsonb;
  v_vouchers jsonb;
  v_level text;
begin
  if p_access_token is null or length(p_access_token) < 40 or length(p_access_token) > 100 then
    return null;
  end if;

  select * into v_profile
  from public.cf_player_profiles
  where edit_hash = encode(digest(p_access_token, 'sha256'), 'hex')
  limit 1;

  if not found then
    return null;
  end if;

  v_level := case v_profile.level
    when 1 then 'Newbie'
    when 2 then 'Novice'
    when 3 then 'Low Intermediate'
    when 4 then 'High Intermediate'
    when 5 then 'Advanced'
    when 6 then 'Expert'
    when 7 then 'Professional'
    else 'CourtFlow Player'
  end;

  select jsonb_build_object(
    'program_name', pr.config->>'programName',
    'config', pr.config,
    'card_number', m.card_number,
    'membership_type', m.membership_type,
    'total_stamps', m.total_stamps,
    'progress', least(greatest(m.total_stamps - m.cycle_start, 0), pr.stamp_target),
    'stamp_target', pr.stamp_target,
    'available_rewards', coalesce(r.available, 0),
    'available_reward_codes', coalesce(r.codes, '[]'::jsonb),
    'status', m.status
  )
  into v_loyalty
  from public.cf_loyalty_members m
  join public.cf_loyalty_programs pr on pr.id = m.program_id and pr.is_active = true
  left join lateral (
    select count(*) filter (where status = 'available')::integer as available,
           coalesce(jsonb_agg(redemption_code order by issued_at) filter (where status = 'available'), '[]'::jsonb) as codes
    from public.cf_loyalty_rewards
    where member_id = m.id
  ) r on true
  where m.player_profile_id = v_profile.id
    and m.status = 'active'
  order by m.created_at desc
  limit 1;

  -- winner vouchers belong to the player's profile, so they show even if the player is not enrolled in stamp rewards
  select coalesce(jsonb_agg(jsonb_build_object('label',v.label,'code',v.redemption_code,'award_type',v.award_type,'expires_at',v.expires_at,'session_name',v.session_name) order by v.issued_at),'[]'::jsonb)
  into v_vouchers
  from public.cf_loyalty_vouchers v
  where v.player_profile_id = v_profile.id and v.status = 'available' and (v.expires_at is null or v.expires_at > now());

  return jsonb_build_object(
    'player_name', v_profile.display_name,
    'photo', v_profile.photo,
    'level_name', v_level,
    'loyalty', v_loyalty,
    'vouchers', v_vouchers
  );
end;
$$;
revoke all on function public.cf_get_player_portal(text) from public;
grant execute on function public.cf_get_player_portal(text) to anon, authenticated;
