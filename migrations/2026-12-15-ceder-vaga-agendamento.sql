-- Ceder a vaga (15/12/2026, pedido do dono): a cliente desistiu e outra já
-- vai ficar com o mesmo dia. Numa transação só: cancela a reserva de quem
-- desistiu (pelas regras de sempre de cancelar_agendamento: taxa paga vira
-- perdida, movimentação) e cria a reserva da nova cliente no mesmo HIPRO,
-- mesmas datas e mesmo horário, como pré-reserva (a taxa dela nasce pelas
-- regras de sempre: parceira ou isenta não paga). Só reserva sem locação
-- criada e sem contagem de disparos começada. Devolve o id da reserva nova.
-- p_credito_taxa (pedido do dono): se quem desistiu já tinha pagado a taxa,
-- o dono escolhe na tela se o valor vira crédito em R$ para ela
-- (creditos_cliente, origem manual, abate a próxima locação como permuta).
-- O dinheiro da taxa continua no caixa nos dois casos.

drop function if exists public.ceder_vaga_agendamento(uuid, uuid, text);

create or replace function public.ceder_vaga_agendamento(
  p_event_id uuid,
  p_nova_cliente uuid,
  p_motivo text default null,
  p_credito_taxa boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ev calendar_events%rowtype;
  v_antiga text;
  v_nova text;
  v_motivo text;
  v_novo_id uuid;
  v_credito numeric;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para mudar o agendamento.';
  end if;

  select * into v_ev from calendar_events where id = p_event_id for update;
  if not found then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_ev.event_type not in ('hipro_1', 'hipro_2') or v_ev.equipment_id is null then
    raise exception 'Só reservas de HIPRO podem ceder a vaga.';
  end if;
  if v_ev.status = 'cancelada' then
    raise exception 'Este agendamento já está cancelado.';
  end if;
  if v_ev.rental_id is not null then
    raise exception 'Esta reserva já virou locação. Para passar a outra cliente, desfaça a locação antes.';
  end if;
  if v_ev.contagem_inicial is not null
     or exists (select 1 from reserva_contagens where calendar_event_id = p_event_id) then
    raise exception 'A contagem de disparos desta reserva já começou. Desfaça a contagem antes de ceder a vaga.';
  end if;
  if p_nova_cliente is null then
    raise exception 'Escolha quem fica com a vaga.';
  end if;
  if p_nova_cliente = v_ev.client_id then
    raise exception 'A vaga já é desta cliente. Escolha outra pessoa.';
  end if;

  select coalesce(nullif(trim(name), ''), 'Cliente') into v_nova from clients where id = p_nova_cliente;
  if v_nova is null then
    raise exception 'Cliente não encontrada.';
  end if;
  select coalesce(nullif(trim(name), ''), v_ev.title) into v_antiga from clients where id = v_ev.client_id;
  v_antiga := coalesce(v_antiga, v_ev.title);

  v_motivo := 'Cedeu a vaga para ' || v_nova ||
              coalesce(': ' || nullif(trim(p_motivo), ''), '.');

  -- Cancela como sempre (taxa paga vira perdida, sincroniza e registra).
  perform cancelar_agendamento(p_event_id, v_motivo, false);

  -- Taxa paga de quem desistiu vira crédito, se o dono escolheu.
  if coalesce(p_credito_taxa, false) and v_ev.taxa_status = 'paga' and v_ev.client_id is not null then
    v_credito := coalesce(v_ev.taxa_valor, valor_taxa_atual());
    if coalesce(v_credito, 0) > 0 then
      insert into creditos_cliente (client_id, tipo, quantidade, origem, descricao)
      values (v_ev.client_id, 'valor', v_credito, 'manual',
              'Taxa da reserva de ' || to_char(v_ev.date_start, 'DD/MM/YYYY') || ' (vaga cedida para ' || v_nova || ')');
      perform registrar_movimentacao('editado', 'cliente', v_ev.client_id, descrever_registro('clients', v_ev.client_id),
        jsonb_build_object('acao_detalhada', 'Crédito da taxa (vaga cedida)', 'tipo', 'valor', 'quantidade', v_credito));
    end if;
  end if;

  insert into calendar_events (
    event_type, title, client_id, equipment_id, date_start, date_end,
    time_start, time_end, status, is_mentoria, is_test, notes, created_by
  ) values (
    v_ev.event_type, 'Reserva HIPRO - ' || v_nova, p_nova_cliente, v_ev.equipment_id,
    v_ev.date_start, v_ev.date_end, v_ev.time_start, v_ev.time_end,
    'pre_reserva', coalesce(v_ev.is_mentoria, false), v_ev.is_test,
    'Vaga cedida por ' || v_antiga || '.', auth.uid()
  )
  returning id into v_novo_id;

  perform registrar_movimentacao('criado', 'calendar_events', v_novo_id,
    descrever_registro('calendar_events', v_novo_id),
    jsonb_build_object('acao_detalhada', 'Vaga cedida', 'de', v_antiga, 'para', v_nova,
                       'reserva_anterior', p_event_id,
                       'credito_taxa', coalesce(v_credito, 0),
                       'motivo', coalesce(nullif(trim(p_motivo), ''), 'não informado')));
  return v_novo_id;
exception
  when exclusion_violation then
    raise exception 'O HIPRO já está reservado nesse período por outra pessoa.';
end;
$$;
revoke execute on function public.ceder_vaga_agendamento(uuid, uuid, text, boolean) from public, anon;
grant execute on function public.ceder_vaga_agendamento(uuid, uuid, text, boolean) to authenticated, service_role;
