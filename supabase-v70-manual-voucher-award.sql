-- v70: let the organizer choose the award (Top 1 Overall / Men / Women / Most Improved) when giving a voucher by hand.
-- Safe to run more than once. Vouchers given without an award stay 'manual' ("Given by organizer").
drop function if exists public.cf_organizer_issue_voucher(uuid, text, integer);

create or replace function public.cf_organizer_issue_voucher(p_profile_id uuid, p_label text, p_expiry_days integer default null, p_award_type text default 'manual')
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_vo jsonb; v_days integer; v_label text; v_id uuid; v_code text; v_award text;
begin
  if auth.uid() is null then raise exception 'Sign in as the organizer first'; end if;
  v_label := left(trim(coalesce(p_label,'')),40);
  if v_label = '' then raise exception 'Enter the voucher reward name'; end if;
  v_award := coalesce(nullif(trim(p_award_type),''),'manual');
  if v_award not in ('top_overall','top_men','top_women','most_improved','manual') then raise exception 'Unknown award'; end if;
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
  values(auth.uid(),p_profile_id,v_award,v_label,v_code,'available',case when v_days=0 then null else now() + make_interval(days => v_days) end)
  returning id into v_id;
  return jsonb_build_object('id',v_id,'code',v_code);
end; $$;
revoke all on function public.cf_organizer_issue_voucher(uuid,text,integer,text) from public;
grant execute on function public.cf_organizer_issue_voucher(uuid,text,integer,text) to authenticated;
