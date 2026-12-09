-- CourtFlow v58: voucher design shown on players' vouchers
-- Run ONCE in the Supabase SQL editor (after supabase-v53-rewards-vouchers-update.sql).
-- It only replaces cf_get_player_portal so the organizer's voucher design (uploaded artwork or the CourtFlow-built
-- look) reaches EVERY player's profile, including players who are not enrolled in stamp rewards.
-- Saving the design itself needs no SQL: it is stored in the existing program config.
-- Without this file, enrolled players still see the design; only non-enrolled players see the default look.

create or replace function public.cf_get_player_portal(p_access_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_profile public.cf_player_profiles%rowtype;
  v_loyalty jsonb;
  v_vouchers jsonb;
  v_design jsonb;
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
    'config', pr.config - 'voucherDesign',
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

  -- v58: the organizer's voucher design (their own artwork or the CourtFlow-built look), shown on every voucher
  select pr.config->'voucherDesign' into v_design
  from public.cf_loyalty_programs pr where pr.owner_id = v_profile.owner_id limit 1;

  return jsonb_build_object(
    'player_name', v_profile.display_name,
    'photo', v_profile.photo,
    'level_name', v_level,
    'loyalty', v_loyalty,
    'vouchers', v_vouchers,
    'voucher_design', v_design
  );
end;
$$;
revoke all on function public.cf_get_player_portal(text) from public;
grant execute on function public.cf_get_player_portal(text) to anon, authenticated;
