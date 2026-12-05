-- Pedidos de data pelo portal (05/12/2026, pedido do dono).
-- A cliente do portal marca as datas em que quer alugar ("Quero alugar"),
-- o dono recebe o aviso no celular, vê se cada data está livre e responde
-- no WhatsApp (confirmando ou oferecendo outras datas). Cada pedido vira
-- também uma anotação da cliente (origem 'portal'), que o Encaixe lê: se a
-- data ficar livre depois (desistência), ela aparece primeiro.
-- A agenda continua sem ser pública: a cliente não vê se a data está livre.

-- 1. Tabela.
create table if not exists public.pedidos_data (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  datas date[] not null check (cardinality(datas) between 1 and 6),
  observacao text check (observacao is null or length(observacao) <= 300),
  status text not null default 'aberto' check (status in ('aberto', 'respondido', 'cancelado')),
  resposta text check (resposta is null or resposta in ('disponivel', 'outras_datas', 'sem_vaga')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  avisado_em timestamptz,
  respondido_em timestamptz,
  respondido_por uuid references auth.users(id) on delete set null
);
comment on table public.pedidos_data is
  'Pedidos de data feitos pela cliente no portal (Quero alugar). Escrita só por pedir_datas, cancelar_pedido_data e responder_pedido_data; avisado_em pela função cadastro-cliente (aviso no celular).';
create index if not exists pedidos_data_client_idx on public.pedidos_data (client_id, created_at desc);
create index if not exists pedidos_data_abertos_idx on public.pedidos_data (created_at) where status = 'aberto';

alter table public.pedidos_data enable row level security;
drop policy if exists pedidos_data_select on public.pedidos_data;
create policy pedidos_data_select on public.pedidos_data for select to authenticated
  using (has_module_permission('clientes') or client_id = cliente_do_usuario());
grant select on public.pedidos_data to authenticated;

drop trigger if exists trg_somente_leitura on public.pedidos_data;
create trigger trg_somente_leitura before insert or update or delete on public.pedidos_data
  for each statement execute function public.bloquear_somente_leitura();

-- 2. Anotação de origem 'portal'.
alter table public.cliente_anotacoes drop constraint if exists cliente_anotacoes_origem_check;
alter table public.cliente_anotacoes add constraint cliente_anotacoes_origem_check
  check (origem in ('digitada', 'voz', 'assistente', 'campanha', 'formulario', 'indicacao', 'conversa', 'portal'));

-- 3. A cliente pede as datas.
create or replace function public.pedir_datas(p_datas date[], p_observacao text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_hoje date := hoje_local();
  v_datas date[];
  v_obs text := nullif(trim(coalesce(p_observacao, '')), '');
  v_nome text;
  v_id uuid;
  v_texto text;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  select array_agg(distinct d order by d) into v_datas from unnest(coalesce(p_datas, '{}'::date[])) d;
  if v_datas is null or cardinality(v_datas) = 0 then raise exception 'Escolha pelo menos uma data.'; end if;
  if cardinality(v_datas) > 6 then raise exception 'Escolha no máximo 6 datas por pedido.'; end if;
  if exists (select 1 from unnest(v_datas) d where d <= v_hoje or d > (v_hoje + interval '6 months')::date or extract(dow from d) = 0) then
    raise exception 'Escolha datas a partir de amanhã, nos próximos 6 meses, fora domingo.';
  end if;
  if v_obs is not null and length(v_obs) > 300 then raise exception 'Observação longa demais (máximo 300 caracteres).'; end if;
  if (select count(*) from pedidos_data where client_id = v_cli and created_at > now() - interval '1 day') >= 5 then
    raise exception 'Você já mandou 5 pedidos hoje. A Harmonize vai responder pelo WhatsApp.';
  end if;

  insert into pedidos_data (client_id, datas, observacao, created_by)
  values (v_cli, v_datas, v_obs, auth.uid())
  returning id into v_id;

  v_texto := 'Pediu pelo portal as datas: '
    || (select string_agg(to_char(d, 'DD/MM/YYYY'), ', ' order by d) from unnest(v_datas) d)
    || '. Interesse em alugar.'
    || coalesce(' Observação: ' || v_obs, '');
  insert into cliente_anotacoes (client_id, texto, origem, created_by)
  values (v_cli, v_texto, 'portal', auth.uid());

  select name into v_nome from clients where id = v_cli;
  perform registrar_movimentacao('criado', 'cliente', v_cli,
    'Pedido de data pelo portal (' || coalesce(v_nome, 'cliente') || '): '
      || (select string_agg(to_char(d, 'DD/MM'), ', ' order by d) from unnest(v_datas) d),
    jsonb_build_object('pedido_data_id', v_id, 'pela_cliente', true));
  return v_id;
end;
$$;
revoke execute on function public.pedir_datas(date[], text) from public, anon;
grant execute on function public.pedir_datas(date[], text) to authenticated, service_role;

-- 4. A cliente desiste do pedido (só o dela, só aberto).
create or replace function public.cancelar_pedido_data(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_p pedidos_data%rowtype;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  select * into v_p from pedidos_data where id = p_id and client_id = v_cli;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if v_p.status <> 'aberto' then raise exception 'Este pedido já foi respondido pela Harmonize.'; end if;
  update pedidos_data set status = 'cancelado' where id = p_id;
  insert into cliente_anotacoes (client_id, texto, origem, created_by)
  values (v_cli, 'Desistiu pelo portal do pedido das datas: '
    || (select string_agg(to_char(d, 'DD/MM/YYYY'), ', ' order by d) from unnest(v_p.datas) d) || '.', 'portal', auth.uid());
  perform registrar_movimentacao('cancelado', 'cliente', v_cli, 'Pedido de data cancelado pela cliente',
    jsonb_build_object('pedido_data_id', p_id, 'pela_cliente', true));
end;
$$;
revoke execute on function public.cancelar_pedido_data(uuid) from public, anon;
grant execute on function public.cancelar_pedido_data(uuid) to authenticated, service_role;

-- 5. O dono responde (marca como respondido, com o tipo da resposta) ou reabre (p_resposta nulo).
create or replace function public.responder_pedido_data(p_id uuid, p_resposta text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p pedidos_data%rowtype;
  v_nome text;
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  if p_resposta is not null and p_resposta not in ('disponivel', 'outras_datas', 'sem_vaga') then
    raise exception 'Resposta inválida.';
  end if;
  select * into v_p from pedidos_data where id = p_id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if v_p.status = 'cancelado' then raise exception 'A cliente desistiu deste pedido.'; end if;
  if p_resposta is null then
    update pedidos_data set status = 'aberto', resposta = null, respondido_em = null, respondido_por = null where id = p_id;
  else
    update pedidos_data set status = 'respondido', resposta = p_resposta, respondido_em = now(), respondido_por = auth.uid() where id = p_id;
  end if;
  select name into v_nome from clients where id = v_p.client_id;
  perform registrar_movimentacao('editado', 'cliente', v_p.client_id,
    case when p_resposta is null then 'Pedido de data reaberto: ' else 'Pedido de data respondido: ' end || coalesce(v_nome, 'cliente')
      || coalesce(' (' || case p_resposta when 'disponivel' then 'data livre' when 'outras_datas' then 'outras datas' else 'sem vaga' end || ')', ''),
    jsonb_build_object('pedido_data_id', p_id, 'resposta', p_resposta));
end;
$$;
revoke execute on function public.responder_pedido_data(uuid, text) from public, anon;
grant execute on function public.responder_pedido_data(uuid, text) to authenticated, service_role;

-- 6. Comprovante da taxa informado pela cliente no portal: só marca a hora; quem
-- confere e confirma a taxa (taxa_status = 'paga') continua sendo o dono.
alter table public.calendar_events add column if not exists taxa_comprovante_em timestamptz;
comment on column public.calendar_events.taxa_comprovante_em is
  'Quando a cliente disse pelo portal que pagou a taxa de reserva e mandou o comprovante no WhatsApp (informar_pagamento_taxa). O dono confere e confirma a taxa.';

-- 7. Minhas reservas (portal): a cliente vê os atendimentos de HIPRO dela de hoje
-- em diante. Pré-reserva com a taxa pendente aparece como "pré-reserva", com o valor
-- da taxa e a chave PIX padrão (Configurações > Contas PIX); taxa paga (ou isenta),
-- reserva confirmada ou locação já criada aparece como "reservado".
-- Não mostra nada de outras clientes nem valores além da taxa dela.
create or replace function public.minhas_reservas()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_pix jsonb;
  v_taxa numeric;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  -- Cidade vai no Pix copia e cola (a tela monta o código com o valor da taxa).
  select jsonb_build_object('chave', p.chave, 'titular', p.titular, 'tipo', p.tipo_chave,
           'cidade', coalesce(nullif(st.preferencias -> 'empresa' ->> 'cidadeForo', ''), 'João Pessoa/PB')) into v_pix
    from contas_pix p left join settings st on st.id = true
   where p.ativa order by p.padrao desc, p.ordem, p.created_at limit 1;
  -- Mesmo valor que definir_taxa_agendamento grava ao confirmar (valor_taxa_atual).
  v_taxa := valor_taxa_atual();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id,
      'data', e.date_start,
      'ate', e.date_end,
      'hipro', case e.event_type when 'hipro_1' then 'HIPRO 1' else 'HIPRO 2' end,
      'hora_inicio', to_char(e.time_start, 'HH24:MI'),
      'hora_fim', to_char(e.time_end, 'HH24:MI'),
      'cidade', coalesce(e.local_atendimento->>'cidade', c.city),
      'situacao', s.situacao,
      'taxa_valor', case when s.situacao = 'pre_reserva' then v_taxa end,
      'pix', case when s.situacao = 'pre_reserva' then v_pix end,
      'comprovante_em', case when s.situacao = 'pre_reserva' then e.taxa_comprovante_em end
    ) order by e.date_start)
    from calendar_events e
    join clients c on c.id = e.client_id
    cross join lateral (select case
        when e.rental_id is not null or e.confirmed or e.status = 'confirmada' or e.taxa_status in ('paga', 'nao_aplica') then 'reservado'
        else 'pre_reserva' end as situacao) s
    where e.client_id = v_cli
      and e.event_type in ('hipro_1', 'hipro_2')
      and e.status <> 'cancelada'
      and not e.is_test
      and coalesce(e.date_end, e.date_start) >= hoje_local()
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.minhas_reservas() from public, anon;
grant execute on function public.minhas_reservas() to authenticated, service_role;

-- 8. A cliente avisa que pagou a taxa (o comprovante vai pelo WhatsApp).
create or replace function public.informar_pagamento_taxa(p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_ev calendar_events%rowtype;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  select * into v_ev from calendar_events where id = p_event_id and client_id = v_cli;
  if not found or v_ev.event_type not in ('hipro_1', 'hipro_2') or v_ev.status = 'cancelada' then
    raise exception 'Reserva não encontrada.';
  end if;
  if v_ev.taxa_status <> 'pendente' then raise exception 'Esta reserva não tem taxa esperando pagamento.'; end if;
  -- Avisar de novo só depois de 10 minutos (evita aviso repetido no celular do dono).
  if v_ev.taxa_comprovante_em is not null and v_ev.taxa_comprovante_em > now() - interval '10 minutes' then return; end if;
  update calendar_events set taxa_comprovante_em = now() where id = p_event_id;
  perform registrar_movimentacao('editado', 'calendar_events', p_event_id, descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('acao_detalhada', 'Cliente avisou pelo portal que pagou a taxa de reserva (comprovante pelo WhatsApp)', 'pela_cliente', true));
end;
$$;
revoke execute on function public.informar_pagamento_taxa(uuid) from public, anon;
grant execute on function public.informar_pagamento_taxa(uuid) to authenticated, service_role;
