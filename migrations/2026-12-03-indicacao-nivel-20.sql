-- Programa de indicação: nível de 20% (03/12/2026, pedido do dono).
-- Quem indica: 10% nas 4 primeiras indicadas que alugaram, 15% da 5ª à 9ª e
-- 20% da 10ª em diante. A indicada continua com 10%. Sem retroativo: descontos
-- já criados ficam como estão. Só troca o gatilho que cria o desconto.

create or replace function public.indicacao_ao_ligar_locacao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_indicador uuid;
  v_ate date := hoje_local() + 90;
  v_antes int;
  v_pct numeric(5,2);
begin
  if new.rental_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.rental_id is not distinct from old.rental_id then return new; end if;
  if coalesce(new.is_test, false) or coalesce(new.is_mentoria, false) then return new; end if;
  if new.event_type::text not in ('hipro_1', 'hipro_2') or new.status::text = 'cancelada' then return new; end if;
  select indicado_por into v_indicador from clients where id = new.client_id and not is_test;
  if v_indicador is null then return new; end if;
  -- Primeira locação: nenhuma outra locação de HIPRO dela que conte.
  if exists (
    select 1 from rentals r
     where r.client_id = new.client_id and r.id <> new.rental_id
       and r.status::text <> 'cancelada' and not r.is_test
       and not exists (select 1 from calendar_events ce where ce.rental_id = r.id and coalesce(ce.is_mentoria, false))
  ) then
    return new;
  end if;
  select count(*) into v_antes from descontos_indicacao where client_id = v_indicador and tipo = 'indicou';
  v_pct := case when v_antes >= 9 then 20 when v_antes >= 4 then 15 else 10 end;
  insert into descontos_indicacao (client_id, tipo, outro_client_id, percentual, valido_ate, origem_rental_id)
  values (v_indicador, 'indicou', new.client_id, v_pct, v_ate, new.rental_id)
  on conflict do nothing;
  if found then
    insert into cliente_anotacoes (client_id, texto, origem)
    values (v_indicador, 'Ganhou ' || v_pct::int || '% de desconto na próxima locação: ' || coalesce(nome_curto_cliente(new.client_id), 'a indicada')
      || ' fez a primeira locação (vale até ' || to_char(v_ate, 'DD/MM/YYYY') || ').'
      || case when v_antes = 4 then ' Chegou a 5 indicações: a partir de agora cada indicação vale 15%.'
              when v_antes = 9 then ' Chegou a 10 indicações: a partir de agora cada indicação vale 20%.' else '' end, 'indicacao');
  end if;
  return new;
end;
$$;
revoke execute on function public.indicacao_ao_ligar_locacao() from public, anon, authenticated;

comment on column public.descontos_indicacao.percentual is
  'Percentual do desconto: indicada 10%; quem indicou 10% nas 4 primeiras indicadas que alugaram, 15% da 5ª à 9ª e 20% da 10ª em diante (03/12/2026).';
