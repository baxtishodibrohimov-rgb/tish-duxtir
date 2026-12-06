-- =====================================================================
-- Avansdan yopilgan ish: texnik ulushi ham hisoblanadi.
--   Avval avans bergan bemorning ishi yozilganda avansdan yopilgan qism uchun texnikka hech narsa yozilmasdi
--   (masalan, 150 000 o'rniga 133 333). Endi shu qism ish yozilgan kuni "Texniklarga" qo'shiladi (o_base = 'avans',
--   o_share = 0 — shifokor ulushi avans kunida umumiy foiz bilan hisoblangan, o'zgarmaydi).
-- =====================================================================
create or replace function payment_shares(_org uuid, _branch uuid, _from date, _to date)
returns table (o_move uuid, o_share bigint, o_base text, o_works text, o_tech jsonb)
language plpgsql stable as $$
#variable_conflict use_column
declare
  pid uuid; ev record; def numeric; t0 timestamptz; t1 timestamptz;
  ids uuid[]; rem numeric[]; tot numeric[]; doc numeric[]; nms text[]; techs jsonb[];
  credit numeric; amt numeric; take numeric; sh numeric; i int; n int; used_def boolean; used_act boolean; w text[];
  tacc jsonb; kv record; sgn int; cr_move uuid; cr_branch uuid;
begin
  select coalesce(doctor_share_percent, 30) into def from orgs where id = _org;
  t0 := _from::timestamp at time zone 'Asia/Tashkent';
  t1 := (_to + 1)::timestamp at time zone 'Asia/Tashkent';
  for pid in
    select distinct m.patient_id from money_moves m
     where m.org_id = _org and m.branch_id = _branch and m.kind in ('income', 'refund') and m.patient_id is not null
       and m.moved_at >= t0 and m.moved_at < t1
    union
    select a.patient_id from acts a
     where a.org_id = _org and a.status = 'closed' and a.created_at >= t0 and a.created_at < t1
  loop
    ids := '{}'; rem := '{}'; tot := '{}'; doc := '{}'; nms := '{}'; techs := '{}'; credit := 0; cr_move := null; cr_branch := null;
    for ev in
      select * from (
      select 0 as k, a.created_at as at_, a.id, null::text as kind, 0::bigint as amount, null::uuid as act_id, null::uuid as branch_id,
             greatest(0, coalesce((select sum(ai.qty * ai.price) from act_items ai where ai.act_id = a.id), 0) - a.discount)::numeric as total,
             coalesce((select sum(ai.doctor_amount) from act_items ai where ai.act_id = a.id), 0)::numeric as dtotal,
             coalesce((select sum(ai.qty * ai.price) from act_items ai where ai.act_id = a.id), 0)::numeric as gross,
             (select string_agg(ai.name, ', ' order by ai.id) from act_items ai where ai.act_id = a.id) as nm,
             coalesce((select jsonb_object_agg(t.technician_id, t.s) from (select o.technician_id, sum(o.tech_amount) s from lab_orders o
                         where o.act_id = a.id and o.status <> 'cancelled' group by o.technician_id) t), '{}'::jsonb) as tj
        from acts a where a.patient_id = pid and a.status = 'closed'
         and (a.created_at at time zone 'Asia/Tashkent')::date <= _to
      union all
      select 1, m.moved_at, m.id, m.kind, m.amount, m.act_id, m.branch_id, 0, 0, 0, null, null
        from money_moves m where m.patient_id = pid and m.kind in ('income', 'refund') and m.moved_at < t1
      ) e order by (e.at_ at time zone 'Asia/Tashkent')::date, e.k, e.at_, e.id
    loop
      if ev.k = 0 then
        take := least(credit, ev.total);
        credit := credit - take;
        ids := ids || ev.id; tot := tot || ev.total; doc := doc || case when ev.gross > 0 then least(ev.dtotal * ev.total / ev.gross, ev.total) else 0 end; rem := rem || (ev.total - take);
        nms := nms || coalesce(ev.nm, ''); techs := techs || ev.tj;
        -- Avans shu ishga ishlatildi: texnik ulushi ish yozilgan kuni (avans kelgan kassa filialida) hisoblanadi.
        if take > 0 and ev.total > 0 and ev.tj <> '{}'::jsonb and cr_move is not null and ev.at_ >= t0 and cr_branch = _branch then
          o_move := cr_move; o_share := 0; o_base := 'avans'; o_works := nullif(ev.nm, '');
          o_tech := coalesce((select jsonb_object_agg(key, round(take * least(value::numeric, ev.total) / ev.total)) from jsonb_each_text(ev.tj)), '{}'::jsonb);
          return next;
        end if;
        continue;
      end if;
      amt := ev.amount; sh := 0; used_def := false; used_act := false; w := '{}'; tacc := '{}'; n := coalesce(array_length(ids, 1), 0);
      sgn := case when ev.kind = 'income' then 1 else -1 end;
      i := case when ev.act_id is null then null else array_position(ids, ev.act_id) end;
      -- Bitta aktga "take" summa: shifokor va texnik ulushlarini qo'shish (qaytarishda — ayirish).
      for step in 1..3 loop
        exit when amt <= 0;
        if step = 2 and ev.kind = 'refund' and credit > 0 then
          take := least(amt, credit); credit := credit - take; amt := amt - take; sh := sh - take * def / 100; used_def := true;
          continue;
        end if;
        for j in (case when step = 1 then coalesce(i, 0) else 1 end)..(case when step = 1 then coalesce(i, 0) else n end) loop
          exit when amt <= 0;
          continue when j = 0;
          -- qaytarishda oxirgi to'langanlardan boshlab
          declare jj int := case when ev.kind = 'refund' and step <> 1 then n + 1 - j else j end; begin
            if ev.kind = 'income' then take := least(amt, rem[jj]); else take := least(amt, tot[jj] - rem[jj]); end if;
            continue when take <= 0;
            rem[jj] := rem[jj] - sgn * take; amt := amt - take;
            sh := sh + sgn * take * doc[jj] / tot[jj]; used_act := true;
            if not nms[jj] = any(w) then w := w || nms[jj]; end if;
            for kv in select key, value::numeric as v from jsonb_each_text(techs[jj]) loop
              tacc := jsonb_set(tacc, array[kv.key], to_jsonb(coalesce((tacc ->> kv.key)::numeric, 0) + sgn * take * least(kv.v, tot[jj]) / tot[jj]));
            end loop;
          end;
        end loop;
      end loop;
      if amt > 0 then
        sh := sh + sgn * amt * def / 100; used_def := true;
        if ev.kind = 'income' then credit := credit + amt; cr_move := ev.id; cr_branch := ev.branch_id; end if;
      end if;
      if ev.at_ >= t0 and ev.branch_id = _branch then
        o_move := ev.id; o_share := round(sh);
        o_base := case when used_act and used_def then 'mixed' when used_act then 'price' else 'default' end;
        o_works := nullif(array_to_string(w, '; '), '');
        o_tech := coalesce((select jsonb_object_agg(key, round(value::numeric)) from jsonb_each_text(tacc)), '{}'::jsonb);
        return next;
      end if;
    end loop;
  end loop;
end $$;

-- Shifokor ro'yxatlari uchun: avans qatorlari (shifokor ulushi 0) chiqmaydi.
create or replace function payment_doctor_shares(_org uuid, _branch uuid, _from date, _to date)
returns table (o_move uuid, o_share bigint, o_base text, o_works text)
language sql stable as $$ select o_move, o_share, o_base, o_works from payment_shares(_org, _branch, _from, _to) where o_base <> 'avans' $$;
