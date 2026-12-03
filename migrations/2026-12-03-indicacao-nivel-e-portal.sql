-- Programa de indicação: nível de 15% e "Minhas indicações" no portal (03/12/2026, pedido do dono).
--
-- Regras do dono:
--  - Indicação só conta quando a indicada ALUGA (primeira locação de HIPRO), como já era.
--  - Da 5ª indicada que alugou em diante, cada desconto de quem indicou passa a ser 15%
--    (as 4 primeiras continuam 10%; não é retroativo). A indicada continua com 10%.
--  - A cliente acompanha no portal: quem indicou, se já alugou, os vouchers disponíveis,
--    os usados (em qual locação) e quanto falta para subir para 15%.
--
-- Contagem: descontos 'indicou' da cliente (um por indicada que fez a primeira locação;
-- locação cancelada apaga o desconto não usado e deixa de contar).

-- 1. Gatilho: o percentual do desconto de quem indicou sai do nível.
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
  v_pct := case when v_antes >= 4 then 15 else 10 end;
  insert into descontos_indicacao (client_id, tipo, outro_client_id, percentual, valido_ate, origem_rental_id)
  values (v_indicador, 'indicou', new.client_id, v_pct, v_ate, new.rental_id)
  on conflict do nothing;
  if found then
    insert into cliente_anotacoes (client_id, texto, origem)
    values (v_indicador, 'Ganhou ' || v_pct::int || '% de desconto na próxima locação: ' || coalesce(nome_curto_cliente(new.client_id), 'a indicada')
      || ' fez a primeira locação (vale até ' || to_char(v_ate, 'DD/MM/YYYY') || ').'
      || case when v_antes = 4 then ' Chegou a 5 indicações: a partir de agora cada indicação vale 15%.' else '' end, 'indicacao');
  end if;
  return new;
end;
$$;
revoke execute on function public.indicacao_ao_ligar_locacao() from public, anon, authenticated;

-- 2. Resumo das indicações de uma cliente (interna: só as duas abaixo chamam).
create or replace function public.indicacoes_resumo(p_cli uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_codigo text;
  v_letras text := 'abcdefghjkmnpqrstuvwxyz23456789';
  v_alugaram int;
  i int;
begin
  select codigo_indicacao into v_codigo from clients where id = p_cli;
  if not found then raise exception 'Cliente não encontrada.'; end if;
  if v_codigo is null then
    loop
      v_codigo := '';
      for i in 1..8 loop
        v_codigo := v_codigo || substr(v_letras, 1 + floor(random() * length(v_letras))::int, 1);
      end loop;
      exit when not exists (select 1 from clients where codigo_indicacao = v_codigo);
    end loop;
    update clients set codigo_indicacao = v_codigo where id = p_cli;
  end if;
  select count(*) into v_alugaram from descontos_indicacao where client_id = p_cli and tipo = 'indicou';
  return jsonb_build_object(
    'codigo', v_codigo,
    'alugaram', v_alugaram,
    'indicadas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'nome', coalesce(nome_curto_cliente(c.id), split_part(c.name, ' ', 1)),
               'desde', c.created_at::date,
               'alugou_em', coalesce((select r.event_date from rentals r where r.id = d.origem_rental_id),
                 (select min(r.event_date) from rentals r where r.client_id = c.id and not r.is_test and r.status::text <> 'cancelada' and r.event_date <= hoje_local())),
               'percentual', d.percentual)
             order by (d.id is null), c.created_at desc)
        from clients c
        left join descontos_indicacao d on d.client_id = p_cli and d.tipo = 'indicou' and d.outro_client_id = c.id
       where c.indicado_por = p_cli and not c.is_test), '[]'::jsonb),
    'descontos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id,
               'tipo', d.tipo,
               'percentual', d.percentual,
               'valido_ate', d.valido_ate,
               'usado_em', d.usado_em,
               'usado_na_locacao', (select r.event_date from rentals r where r.id = d.usado_rental_id),
               'outro', nome_curto_cliente(d.outro_client_id),
               'criado_em', d.created_at)
             order by d.created_at desc)
        from descontos_indicacao d
       where d.client_id = p_cli), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.indicacoes_resumo(uuid) from public, anon, authenticated;
grant execute on function public.indicacoes_resumo(uuid) to service_role;

-- 3. A cliente do portal vê só as dela (acesso em dia).
create or replace function public.minhas_indicacoes()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  return indicacoes_resumo(v_cli);
end;
$$;
revoke execute on function public.minhas_indicacoes() from public, anon;
grant execute on function public.minhas_indicacoes() to authenticated, service_role;

-- 4. O dono vê o mesmo de qualquer cliente (prévia em Recursos em teste e ficha).
create or replace function public.indicacoes_da_cliente(p_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  return indicacoes_resumo(p_client_id);
end;
$$;
revoke execute on function public.indicacoes_da_cliente(uuid) from public, anon;
grant execute on function public.indicacoes_da_cliente(uuid) to authenticated, service_role;

comment on column public.descontos_indicacao.percentual is
  'Percentual do desconto: indicada 10%; quem indicou 10% nas 4 primeiras indicadas que alugaram e 15% da 5ª em diante (03/12/2026).';
