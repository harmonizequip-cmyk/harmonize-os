-- Conversas do WhatsApp, etapa 2: a IA lê as conversas (07/12/2026, pedido do dono).
-- Depende da etapa 1 (migrations/2026-12-07-conversas-whatsapp.sql), que tem de
-- rodar antes.
--
-- A Edge Function whatsapp-ia (chamada a cada 10 minutos pelo relógio do banco,
-- com o segredo do cofre harmonize_whatsapp_ia_segredo) pega as conversas com
-- mensagens ainda não lidas pela IA (ia_processada_em nula) cuja última
-- mensagem tem pelo menos 5 minutos, manda cada conversa numa chamada à IA e
-- grava o resultado por wa_ia_registrar. Cada coisa que a IA faz vira uma linha
-- em wa_ia_acoes, com o que precisava para desfazer. A IA nunca manda mensagem.
--
--   1. Origem 'whatsapp' nas anotações da cliente e no registro de conversa.
--   2. wa_conversas ganha a última análise (resumo, temperatura, resposta sugerida).
--   3. wa_ia_acoes: o que a IA fez ou sugeriu (aplicada, sugerida, desfeita,
--      descartada, confirmada), lida com o módulo clientes, escrita só pelas funções.
--   4. Funções internas da Edge Function (só service_role): wa_ia_pendentes,
--      wa_ia_contexto, wa_ia_registrar, wa_ia_marcar_processadas, wa_ia_aplicar_acao.
--   5. Funções da tela: wa_desfazer_acao_ia, wa_confirmar_sugestao, wa_descartar_sugestao.
--   6. Segredo no cofre e relógio (pg_cron) a cada 10 minutos (só no Supabase).
-- Aditivo: não apaga nem altera dados existentes. Pode rodar de novo.

-- 1. Origem 'whatsapp'.
alter table public.cliente_anotacoes drop constraint if exists cliente_anotacoes_origem_check;
alter table public.cliente_anotacoes add constraint cliente_anotacoes_origem_check
  check (origem in ('digitada', 'voz', 'assistente', 'campanha', 'formulario', 'indicacao', 'conversa', 'portal', 'whatsapp'));

alter table public.conversas_registro drop constraint if exists conversas_registro_origem_check;
alter table public.conversas_registro add constraint conversas_registro_origem_check
  check (origem in ('manual', 'relacionamento', 'cerebro', 'campanha', 'ficha', 'encaixe', 'agenda', 'saude', 'tarefas', 'funil', 'assistente', 'whatsapp'));

-- 2. Última análise da conversa.
alter table public.wa_conversas add column if not exists ia_analise jsonb;
alter table public.wa_conversas add column if not exists ia_analisada_em timestamptz;
alter table public.wa_conversas add column if not exists ia_temperatura text;
alter table public.wa_conversas add column if not exists ia_temperatura_motivo text;
alter table public.wa_conversas drop constraint if exists wa_conversas_ia_temperatura_check;
alter table public.wa_conversas add constraint wa_conversas_ia_temperatura_check
  check (ia_temperatura is null or ia_temperatura in ('quente', 'morno', 'frio'));
alter table public.wa_conversas drop constraint if exists wa_conversas_ia_temperatura_motivo_check;
alter table public.wa_conversas add constraint wa_conversas_ia_temperatura_motivo_check
  check (ia_temperatura_motivo is null or length(ia_temperatura_motivo) <= 200);

-- 3. O que a IA fez.
create table if not exists public.wa_ia_acoes (
  id uuid primary key default gen_random_uuid(),
  conversa_id uuid not null references public.wa_conversas(id) on delete cascade,
  client_id uuid references public.clients(id) on delete set null,
  tipo text not null check (tipo in ('datas_interesse', 'desistencia', 'funil', 'etiqueta', 'registro_conversa',
                                     'tarefa', 'promessa', 'comprovante', 'anotacao', 'lead_novo')),
  -- Frase legível ("Moveu de Em contato para Interesse").
  resumo text not null check (length(resumo) between 1 and 300),
  -- O que foi pedido e o estado de antes (para desfazer).
  dados jsonb not null default '{}'::jsonb,
  -- O que foi criado (ids de anotação, tarefa, registro, promessa, cliente).
  referencia jsonb not null default '{}'::jsonb,
  mensagem_ids uuid[] not null default '{}',
  status text not null default 'sugerida' check (status in ('aplicada', 'sugerida', 'desfeita', 'descartada', 'confirmada')),
  created_at timestamptz not null default now(),
  desfeita_em timestamptz,
  resolvida_em timestamptz,
  resolvida_por uuid references public.profiles(id) on delete set null
);
create index if not exists wa_ia_acoes_conversa_idx on public.wa_ia_acoes (conversa_id, created_at desc);
create index if not exists wa_ia_acoes_data_idx on public.wa_ia_acoes (created_at desc);
create index if not exists wa_ia_acoes_sugeridas_idx on public.wa_ia_acoes (status) where status = 'sugerida';

comment on table public.wa_ia_acoes is
  'O que a IA do WhatsApp fez ou sugeriu ao ler uma conversa, com o estado de antes para desfazer. Escrita só pelas funções wa_ia_* (Edge Function whatsapp-ia com service_role) e pelas da tela (desfazer, confirmar, descartar).';

alter table public.wa_ia_acoes enable row level security;
drop policy if exists wa_ia_acoes_select on public.wa_ia_acoes;
create policy wa_ia_acoes_select on public.wa_ia_acoes for select to authenticated
  using (has_module_permission('clientes'));
grant select on public.wa_ia_acoes to authenticated;
revoke all on public.wa_ia_acoes from anon;

drop trigger if exists trg_somente_leitura on public.wa_ia_acoes;
create trigger trg_somente_leitura before insert or update or delete on public.wa_ia_acoes
  for each statement execute function public.bloquear_somente_leitura();

-- Movimentação em nome da IA (registrar_movimentacao usa o nome do perfil,
-- e a Edge Function roda sem login).
create or replace function public.wa_ia_movimentacao(p_acao text, p_entidade text, p_id uuid, p_descricao text, p_detalhes jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
begin
  select name into v_nome from profiles where id = auth.uid();
  insert into movimentacoes (usuario_id, usuario_nome, acao, entidade, entidade_id, descricao, detalhes)
  values (auth.uid(),
          'IA do WhatsApp' || coalesce(' (confirmado por ' || nullif(btrim(v_nome), '') || ')', ''),
          p_acao, p_entidade, p_id, left(p_descricao, 500), coalesce(p_detalhes, '{}'::jsonb));
end;
$$;
revoke execute on function public.wa_ia_movimentacao(text, text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.wa_ia_movimentacao(text, text, uuid, text, jsonb) to service_role;

-- Rótulo da etapa do funil (igual a STAGES do Funil).
create or replace function public.wa_ia_rotulo_etapa(p_stage text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_stage
    when 'lead' then 'Novo contato' when 'contato' then 'Tentativa de contato' when 'nutricao' then 'Nutrição'
    when 'desqualificado' then 'Desqualificado' when 'em_contato' then 'Em contato' when 'qualificado' then 'Interesse'
    when 'agendado' then 'Agendamento' when 'cliente' then 'Cliente' else coalesce(p_stage, '?') end;
$$;
revoke execute on function public.wa_ia_rotulo_etapa(text) from public, anon;
grant execute on function public.wa_ia_rotulo_etapa(text) to authenticated, service_role;

-- Datas (texto ISO) válidas para pedido: depois de hoje e até 400 dias.
create or replace function public.wa_ia_datas_validas(p_datas jsonb)
returns date[]
language plpgsql
stable
set search_path = public
as $$
declare
  v date[] := '{}';
  t text;
  d date;
begin
  if jsonb_typeof(p_datas) <> 'array' then return v; end if;
  for t in select jsonb_array_elements_text(p_datas) loop
    begin
      if t !~ '^\d{4}-\d{2}-\d{2}$' then continue; end if;
      d := t::date;
    exception when others then
      continue;
    end;
    if d > hoje_local() and d <= hoje_local() + 400 and not d = any(v) then v := v || d; end if;
  end loop;
  return (select coalesce(array_agg(x order by x), '{}') from unnest(v) x);
end;
$$;
revoke execute on function public.wa_ia_datas_validas(jsonb) from public, anon, authenticated;
grant execute on function public.wa_ia_datas_validas(jsonb) to service_role;

-- 4. Aplica uma ação (sugerida -> aplicada). Valida tudo de novo: o que vem da
--    IA é dado, nunca ordem. Erro = nada muda (quem chama decide o que fazer).
create or replace function public.wa_ia_aplicar_acao(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  a wa_ia_acoes%rowtype;
  c clients%rowtype;
  v_conv wa_conversas%rowtype;
  v_nome text;
  v_hoje date := hoje_local();
  v_datas date[];
  v_texto text;
  v_id uuid;
  v_task uuid;
  v_ordem constant text[] := array['lead', 'contato', 'nutricao', 'em_contato', 'qualificado', 'agendado'];
  v_para text;
  v_tag tags%rowtype;
  v_data date;
  v_saldo numeric;
  v_valor numeric;
  v_antiga promessas_pagamento%rowtype;
  v_ids uuid[];
  v_resultado text;
  v_objecoes text[];
  v_etapa text;
  v_ref jsonb := '{}'::jsonb;
  v_resumo text;
  v_obs text;
  v_anot uuid;
begin
  select * into a from wa_ia_acoes where id = p_id for update;
  if not found then raise exception 'Ação não encontrada.'; end if;
  if a.status <> 'sugerida' then raise exception 'Esta ação não está esperando confirmação.'; end if;
  v_resumo := a.resumo;

  if a.tipo = 'lead_novo' then
    select * into v_conv from wa_conversas where id = a.conversa_id for update;
    if v_conv.client_id is not null then raise exception 'A conversa já está ligada a uma cliente.'; end if;
    v_nome := left(nullif(btrim(coalesce(a.dados ->> 'nome', v_conv.nome_perfil, '')), ''), 120);
    if v_nome is null then raise exception 'Sem nome para o lead.'; end if;
    insert into clients (name, whatsapp, city, state, stage, origem, notes)
    values (v_nome, v_conv.telefone,
            upper(left(nullif(btrim(coalesce(a.dados ->> 'cidade', '')), ''), 80)),
            upper(left(nullif(btrim(coalesce(a.dados ->> 'uf', '')), ''), 2)),
            'em_contato', 'whatsapp',
            left(nullif(btrim(coalesce(a.dados ->> 'observacao', '')), ''), 1000))
    returning id into v_id;
    update wa_conversas set client_id = v_id, updated_at = now() where id = a.conversa_id;
    v_ref := jsonb_build_object('client_id', v_id);
    v_datas := wa_ia_datas_validas(coalesce(a.dados -> 'datas', '[]'::jsonb));
    if cardinality(v_datas) > 0 then
      insert into cliente_anotacoes (client_id, texto, origem, created_by)
      values (v_id, 'Pediu pelo WhatsApp as datas: '
                    || (select string_agg(to_char(x, 'DD/MM/YYYY'), ', ' order by x) from unnest(v_datas) x) || '.',
              'whatsapp', auth.uid())
      returning id into v_anot;
      v_ref := v_ref || jsonb_build_object('anotacao_id', v_anot);
    end if;
    update wa_ia_acoes set client_id = v_id where id = p_id;
    a.client_id := v_id;
    perform wa_ia_movimentacao('criado', 'cliente', v_id, 'Lead criado pela conversa do WhatsApp: ' || v_nome,
      jsonb_build_object('acao_ia', p_id, 'conversa_id', a.conversa_id));

  elsif a.tipo = 'comprovante' then
    raise exception 'Comprovante não se aplica: registre o pagamento na ficha da cliente.';

  else
    if a.client_id is null then raise exception 'A conversa não está ligada a uma cliente.'; end if;
    select * into c from clients where id = a.client_id;
    if not found then raise exception 'Cliente não encontrada.'; end if;
    v_nome := coalesce(nullif(c.display_name, ''), c.name);

    if a.tipo in ('datas_interesse', 'desistencia') then
      v_datas := wa_ia_datas_validas(coalesce(a.dados -> 'datas', '[]'::jsonb));
      if cardinality(v_datas) = 0 then raise exception 'Nenhuma data válida.'; end if;
      v_texto := case when a.tipo = 'datas_interesse' then 'Pediu pelo WhatsApp as datas: ' else 'Desistiu pelo WhatsApp das datas: ' end
                 || (select string_agg(to_char(x, 'DD/MM/YYYY'), ', ' order by x) from unnest(v_datas) x) || '.';
      insert into cliente_anotacoes (client_id, texto, origem, created_by)
      values (a.client_id, v_texto, 'whatsapp', auth.uid())
      returning id into v_id;
      v_ref := jsonb_build_object('anotacao_id', v_id);
      perform wa_ia_movimentacao('criado', 'cliente', a.client_id, v_nome || ': ' || v_texto, jsonb_build_object('acao_ia', p_id));

    elsif a.tipo = 'funil' then
      v_para := a.dados ->> 'para';
      if c.is_client or c.stage = 'cliente' then raise exception 'Cliente: a etapa é calculada, a IA não move.'; end if;
      if v_para not in ('em_contato', 'qualificado', 'agendado', 'desqualificado') then raise exception 'Etapa inválida.'; end if;
      if c.stage = v_para then raise exception 'Já está nesta etapa.'; end if;
      if v_para <> 'desqualificado' then
        if c.stage = 'desqualificado' then raise exception 'Lead desqualificado: a IA não reativa sozinha.'; end if;
        if coalesce(array_position(v_ordem, v_para), 0) <= coalesce(array_position(v_ordem, c.stage), 0) then
          raise exception 'A IA não move o funil para trás.';
        end if;
      end if;
      update clients set stage = v_para where id = a.client_id;
      v_resumo := 'Moveu de ' || wa_ia_rotulo_etapa(c.stage) || ' para ' || wa_ia_rotulo_etapa(v_para);
      update wa_ia_acoes set dados = dados || jsonb_build_object('de', c.stage) where id = p_id;
      v_ref := jsonb_build_object('de', c.stage, 'para', v_para);
      perform wa_ia_movimentacao('editado', 'cliente', a.client_id, v_nome || ': ' || v_resumo || ' (funil)', jsonb_build_object('acao_ia', p_id));

    elsif a.tipo = 'etiqueta' then
      select * into v_tag from tags where id = nullif(a.dados ->> 'tag_id', '')::uuid;
      if not found then raise exception 'Etiqueta não existe.'; end if;
      if v_tag.is_automatic then raise exception 'Etiqueta automática: a IA não usa.'; end if;
      if exists (select 1 from client_tags where client_id = a.client_id and tag_id = v_tag.id) then
        raise exception 'Ela já tem esta etiqueta.';
      end if;
      insert into client_tags (client_id, tag_id) values (a.client_id, v_tag.id);
      v_resumo := 'Etiqueta "' || v_tag.name || '"';
      v_ref := jsonb_build_object('tag_id', v_tag.id);
      perform wa_ia_movimentacao('editado', 'cliente', a.client_id, v_nome || ': etiqueta ' || v_tag.name || ' colocada', jsonb_build_object('acao_ia', p_id));

    elsif a.tipo = 'registro_conversa' then
      v_resultado := a.dados ->> 'resultado';
      if v_resultado not in ('agendou', 'respondeu', 'vai_pensar', 'agora_nao', 'nao_quer', 'sem_resposta') then
        raise exception 'Resultado inválido.';
      end if;
      select coalesce(array_agg(distinct o), '{}') into v_objecoes
        from jsonb_array_elements_text(case when jsonb_typeof(a.dados -> 'objecoes') = 'array' then a.dados -> 'objecoes' else '[]'::jsonb end) o
       where o in ('preco', 'agenda_vazia', 'momento_financeiro', 'decide_com_outro', 'ja_tem_aparelho', 'distancia_data', 'taxa_reserva', 'sem_tempo', 'outro');
      v_etapa := a.dados ->> 'etapa';
      if v_etapa is not null and v_etapa not in ('primeiro_contato', 'apresentacao', 'precos', 'escolha_data', 'taxa_reserva', 'pos_locacao', 'reativacao') then
        v_etapa := null;
      end if;
      begin
        v_data := nullif(a.dados ->> 'proximo_passo', '')::date;
      exception when others then
        v_data := null;
      end;
      if v_data is not null and (v_data < v_hoje or v_data > v_hoje + 365) then v_data := null; end if;
      v_obs := left(nullif(btrim(coalesce(a.dados ->> 'observacao', '')), ''), 1000);
      insert into conversas_registro (client_id, resultado, objecoes, etapa, proximo_passo, observacao, origem, created_by)
      values (a.client_id, v_resultado, v_objecoes, v_etapa, v_data, v_obs, 'whatsapp', auth.uid())
      returning id into v_id;
      v_ref := jsonb_build_object('registro_id', v_id);
      -- Houve conversa de verdade (o dono respondeu): fecha as tarefas de conversa vencidas.
      if coalesce((a.dados ->> 'fechar_tarefas')::boolean, false) then
        with f as (
          update tasks set status = 'concluida', completed_at = now()
           where client_id = a.client_id and status = 'pendente'
             and type in ('recontato', 'contato_inicial', 'followup') and due_date <= v_hoje
          returning id
        )
        select coalesce(array_agg(id), '{}') into v_ids from f;
        if cardinality(v_ids) > 0 then v_ref := v_ref || jsonb_build_object('tarefas_fechadas', to_jsonb(v_ids)); end if;
      end if;
      perform wa_ia_movimentacao('criado', 'cliente', a.client_id, 'Conversa registrada com ' || v_nome || ' pela IA do WhatsApp',
        jsonb_build_object('acao_ia', p_id, 'conversa_id', v_id, 'resultado', v_resultado));

    elsif a.tipo = 'tarefa' then
      begin
        v_data := (a.dados ->> 'data')::date;
      exception when others then
        raise exception 'Data inválida.';
      end;
      if v_data is null or v_data < v_hoje or v_data > v_hoje + 365 then raise exception 'Data da tarefa fora do prazo.'; end if;
      if exists (select 1 from tasks where client_id = a.client_id and status = 'pendente'
                   and type in ('recontato', 'contato_inicial', 'followup', 'manual')
                   and due_date between v_data - 3 and v_data + 3) then
        raise exception 'Já existe tarefa aberta perto desta data.';
      end if;
      v_texto := left('Voltar a falar com ' || v_nome || coalesce(': ' || nullif(btrim(coalesce(a.dados ->> 'motivo', '')), ''), ''), 200);
      insert into tasks (client_id, type, title, status, due_date)
      values (a.client_id,
              case when c.is_client or exists (select 1 from rentals r where r.client_id = c.id) then 'recontato' else 'followup' end,
              v_texto, 'pendente', v_data)
      returning id into v_task;
      v_resumo := 'Tarefa para ' || to_char(v_data, 'DD/MM') || ': ' || v_texto;
      v_ref := jsonb_build_object('task_id', v_task);
      perform wa_ia_movimentacao('criado', 'tasks', v_task, v_texto || ' (' || to_char(v_data, 'DD/MM/YYYY') || ')', jsonb_build_object('acao_ia', p_id));

    elsif a.tipo = 'promessa' then
      begin
        v_data := (a.dados ->> 'data')::date;
        v_valor := nullif(a.dados ->> 'valor', '')::numeric;
      exception when others then
        raise exception 'Data ou valor inválido.';
      end;
      if v_data is null or v_data < v_hoje or v_data > v_hoje + 365 then raise exception 'Data do acerto fora do prazo.'; end if;
      -- Mesmo critério de definir_promessa_pagamento (Pendências).
      select coalesce(sum(s.saldo), 0) into v_saldo
        from rentals r join rentals_situacao_pagamento s on s.rental_id = r.id
       where r.client_id = a.client_id and not r.is_test and r.status <> 'cancelada'
         and coalesce(r.event_date_end, r.event_date) < v_hoje and s.saldo > 0;
      if v_saldo <= 0 then raise exception 'Ela não deve nada agora.'; end if;
      if v_valor is not null and (v_valor <= 0 or v_valor >= v_saldo) then v_valor := null; end if;
      select * into v_antiga from promessas_pagamento where client_id = a.client_id;
      if found then
        if v_antiga.data = v_data then raise exception 'Esta data de acerto já está anotada.'; end if;
        update wa_ia_acoes set dados = dados || jsonb_build_object('antes', to_jsonb(v_antiga)) where id = p_id;
        if v_antiga.task_id is not null then delete from tasks where id = v_antiga.task_id and status = 'pendente'; end if;
      end if;
      insert into tasks (client_id, type, title, due_date)
      values (a.client_id, 'manual',
              'Conferir pagamento prometido: ' || v_nome || ' ('
                || case when v_valor is null then 'tudo, R$ ' || translate(to_char(v_saldo, 'FM999,999,990.00'), ',.', '.,')
                        else 'R$ ' || translate(to_char(v_valor, 'FM999,999,990.00'), ',.', '.,') end || ')',
              v_data)
      returning id into v_task;
      insert into promessas_pagamento (client_id, data, valor, saldo_na_hora, observacao, task_id, created_by, created_at)
      values (a.client_id, v_data, v_valor, v_saldo, 'Pelo WhatsApp (IA)', v_task, auth.uid(), now())
      on conflict (client_id) do update
         set data = excluded.data, valor = excluded.valor, saldo_na_hora = excluded.saldo_na_hora,
             observacao = excluded.observacao, task_id = excluded.task_id,
             created_by = excluded.created_by, created_at = excluded.created_at
      returning id into v_id;
      v_texto := 'Disse no WhatsApp que vai acertar '
        || case when v_valor is null then 'tudo (R$ ' || translate(to_char(v_saldo, 'FM999,999,990.00'), ',.', '.,') || ')'
                else 'R$ ' || translate(to_char(v_valor, 'FM999,999,990.00'), ',.', '.,') end
        || ' em ' || to_char(v_data, 'DD/MM/YYYY') || '.';
      insert into cliente_anotacoes (client_id, texto, origem, created_by)
      values (a.client_id, v_texto, 'whatsapp', auth.uid())
      returning id into v_anot;
      v_resumo := 'Data de acerto: ' || to_char(v_data, 'DD/MM')
        || case when v_valor is null then ' (tudo)' else ' (R$ ' || translate(to_char(v_valor, 'FM999,999,990.00'), ',.', '.,') || ')' end;
      v_ref := jsonb_build_object('promessa_id', v_id, 'task_id', v_task, 'anotacao_id', v_anot, 'data', v_data);
      perform wa_ia_movimentacao('editado', 'cliente', a.client_id, 'Data de acerto anotada pela IA: ' || v_nome || ' em ' || to_char(v_data, 'DD/MM/YYYY'),
        jsonb_build_object('acao_ia', p_id, 'promessa_id', v_id));

    elsif a.tipo = 'anotacao' then
      v_texto := left(nullif(btrim(coalesce(a.dados ->> 'texto', '')), ''), 500);
      if v_texto is null then raise exception 'Anotação vazia.'; end if;
      insert into cliente_anotacoes (client_id, texto, origem, created_by)
      values (a.client_id, v_texto, 'whatsapp', auth.uid())
      returning id into v_id;
      v_ref := jsonb_build_object('anotacao_id', v_id);
      perform wa_ia_movimentacao('criado', 'cliente', a.client_id, v_nome || ': anotação da IA (' || left(v_texto, 80) || ')', jsonb_build_object('acao_ia', p_id));
    else
      raise exception 'Tipo de ação desconhecido.';
    end if;
  end if;

  update wa_ia_acoes
     set status = 'aplicada', referencia = v_ref, resumo = left(v_resumo, 300),
         resolvida_em = case when auth.uid() is not null then now() else resolvida_em end,
         resolvida_por = coalesce(auth.uid(), resolvida_por)
   where id = p_id;
end;
$$;
revoke execute on function public.wa_ia_aplicar_acao(uuid) from public, anon, authenticated;
grant execute on function public.wa_ia_aplicar_acao(uuid) to service_role;

-- 5. Conversas prontas para a IA: mensagens ainda não lidas (dos últimos 3 dias)
--    e a última mensagem com pelo menos p_espera_min minutos (a troca terminou).
create or replace function public.wa_ia_pendentes(p_limite integer default 15, p_espera_min integer default 5)
returns table(conversa_id uuid, novas integer, tem_entrada boolean)
language sql
stable
security definer
set search_path = public
as $$
  select m.conversa_id, count(*)::integer, bool_or(m.direcao = 'entrada')
    from wa_mensagens m
   where m.ia_processada_em is null
     and m.enviada_em > now() - interval '3 days'
   group by m.conversa_id
  having (select max(x.enviada_em) from wa_mensagens x where x.conversa_id = m.conversa_id)
         <= now() - make_interval(mins => greatest(coalesce(p_espera_min, 5), 0))
   order by min(m.enviada_em)
   limit greatest(1, least(coalesce(p_limite, 15), 50));
$$;
revoke execute on function public.wa_ia_pendentes(integer, integer) from public, anon, authenticated;
grant execute on function public.wa_ia_pendentes(integer, integer) to service_role;

-- Tudo que a IA precisa saber para ler a conversa (sem o dossiê inteiro, para
-- a chamada sair barata). As mensagens novas vêm com "nova": true.
create or replace function public.wa_ia_contexto(p_conversa uuid, p_max integer default 40)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_conv wa_conversas%rowtype;
  v_cli jsonb;
  v_hoje date := hoje_local();
begin
  select * into v_conv from wa_conversas where id = p_conversa;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  if v_conv.client_id is not null then
    select jsonb_build_object(
      'id', c.id, 'nome', c.name, 'nome_exibicao', c.display_name, 'tratamento', c.treatment,
      'cidade', c.city, 'uf', c.state, 'etapa_funil', c.stage, 'eh_cliente', c.is_client or exists (select 1 from rentals r where r.client_id = c.id and not r.is_test),
      'parceiro', c.parceiro, 'profissao', c.profissao, 'especialidade', c.especialidade, 'origem', c.origem,
      'cadastrada_em', c.created_at::date,
      'locacoes', (select count(*) from rentals r where r.client_id = c.id and not r.is_test and r.status <> 'cancelada'),
      'ultima_locacao', (select max(r.event_date) from rentals r where r.client_id = c.id and not r.is_test and r.status <> 'cancelada' and r.event_date <= v_hoje),
      'deve_hoje', (select coalesce(sum(s.saldo), 0) from rentals r join rentals_situacao_pagamento s on s.rental_id = r.id
                     where r.client_id = c.id and not r.is_test and r.status <> 'cancelada'
                       and coalesce(r.event_date_end, r.event_date) < v_hoje and s.saldo > 0),
      'promessa', (select jsonb_build_object('data', p.data, 'valor', p.valor) from promessas_pagamento p where p.client_id = c.id),
      'etiquetas', coalesce((select jsonb_agg(t.name order by t.name) from client_tags ct join tags t on t.id = ct.tag_id where ct.client_id = c.id), '[]'::jsonb),
      'reservas_futuras', coalesce((select jsonb_agg(jsonb_build_object('inicio', e.date_start, 'fim', e.date_end, 'tipo', e.event_type, 'status', e.status, 'taxa', e.taxa_status) order by e.date_start)
                                      from calendar_events e where e.client_id = c.id and not e.is_test and e.status <> 'cancelada'
                                       and coalesce(e.date_end, e.date_start) >= v_hoje and e.event_type in ('hipro_1', 'hipro_2', 'mentoria')), '[]'::jsonb),
      'tarefas_abertas', coalesce((select jsonb_agg(jsonb_build_object('titulo', t.title, 'tipo', t.type, 'data', t.due_date) order by t.due_date)
                                     from tasks t where t.client_id = c.id and t.status = 'pendente'), '[]'::jsonb),
      'anotacoes_recentes', coalesce((select jsonb_agg(jsonb_build_object('em', x.created_at, 'origem', x.origem, 'texto', left(x.texto, 400)) order by x.created_at)
                                        from (select * from cliente_anotacoes a where a.client_id = c.id
                                               and a.created_at > now() - interval '180 days' order by a.created_at desc limit 15) x), '[]'::jsonb),
      'conversas_registradas', coalesce((select jsonb_agg(jsonb_build_object('em', x.created_at::date, 'resultado', x.resultado, 'objecoes', x.objecoes, 'etapa', x.etapa) order by x.created_at)
                                           from (select * from conversas_registro r where r.client_id = c.id order by r.created_at desc limit 5) x), '[]'::jsonb)
    ) into v_cli
    from clients c where c.id = v_conv.client_id;
  end if;

  return jsonb_build_object(
    'gerado_em', clock_timestamp(),
    'hoje', v_hoje,
    'dia_semana', (array['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'])[extract(dow from v_hoje)::int + 1],
    'conversa', jsonb_build_object('id', v_conv.id, 'nome_perfil', v_conv.nome_perfil, 'telefone', v_conv.telefone,
                                   'temperatura_anterior', v_conv.ia_temperatura, 'resumo_anterior', v_conv.ia_analise ->> 'resumo'),
    'cliente', v_cli,
    'etiquetas_disponiveis', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'nome', t.name) order by t.name) from tags t where not t.is_automatic), '[]'::jsonb),
    'mensagens', coalesce((select jsonb_agg(jsonb_build_object(
          'id', m.id, 'nova', m.ia_processada_em is null, 'de', case when m.direcao = 'entrada' then 'cliente' else 'harmonize' end,
          'pelo_celular', m.origem = 'celular', 'tipo', m.tipo, 'texto', case when m.apagada_em is not null then null else left(m.texto, 1500) end,
          'apagada', m.apagada_em is not null, 'quando', to_char(m.enviada_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'),
          'midia_path', m.midia_path, 'midia_mime', m.midia_mime, 'midia_tamanho', m.midia_tamanho, 'midia_nome', m.midia_nome)
          order by m.enviada_em)
       from (select * from wa_mensagens where conversa_id = p_conversa order by enviada_em desc limit greatest(5, least(coalesce(p_max, 40), 80))) m), '[]'::jsonb),
    'sugestoes_abertas', coalesce((select jsonb_agg(jsonb_build_object('tipo', s.tipo, 'resumo', s.resumo))
                                     from wa_ia_acoes s where s.conversa_id = p_conversa and s.status = 'sugerida'), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.wa_ia_contexto(uuid, integer) from public, anon, authenticated;
grant execute on function public.wa_ia_contexto(uuid, integer) to service_role;

-- Marca como lidas pela IA as mensagens da conversa que chegaram até p_ate
-- (sem análise: só o dono escreveu, ou a IA desistiu desta troca).
create or replace function public.wa_ia_marcar_processadas(p_conversa uuid, p_ate timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  update wa_mensagens set ia_processada_em = now()
   where conversa_id = p_conversa and ia_processada_em is null and created_at <= coalesce(p_ate, now());
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.wa_ia_marcar_processadas(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.wa_ia_marcar_processadas(uuid, timestamptz) to service_role;

-- Grava a análise de uma conversa. p_analise (já normalizada pela Edge Function,
-- lib/whatsapp-ia.ts): resumo, temperatura, temperatura_motivo, resposta_sugerida,
-- abordagem, objecoes, proximo_passo, alertas, mensagem_ids e acoes
-- [{tipo, resumo, dados}]. Cada ação é validada de novo aqui. Modo "aplicar":
-- aplica as que dá (comprovante e lead novo ficam sempre como sugestão);
-- modo "sugerir": tudo fica como sugestão. Ação que não passaria na validação
-- é descartada sem deixar rastro (ex.: etiqueta que ela já tem).
create or replace function public.wa_ia_registrar(p_conversa uuid, p_analise jsonb, p_ate timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv wa_conversas%rowtype;
  v_pref jsonb;
  v_modo text;
  v_item jsonb;
  v_tipo text;
  v_id uuid;
  v_ok boolean;
  v_ids uuid[];
  v_aplicadas integer := 0;
  v_sugeridas integer := 0;
  v_ignoradas integer := 0;
  v_avisos jsonb := '[]'::jsonb;
  v_nome text;
  v_temp text := p_analise ->> 'temperatura';
  v_status text;
  v_resumo text;
begin
  select * into v_conv from wa_conversas where id = p_conversa for update;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  select coalesce(preferencias -> 'whatsappIa', '{}'::jsonb) into v_pref from settings limit 1;
  v_modo := case when coalesce(v_pref ->> 'modo', 'aplicar') = 'sugerir' then 'sugerir' else 'aplicar' end;
  if v_temp not in ('quente', 'morno', 'frio') then v_temp := null; end if;

  select coalesce(array_agg(x::uuid), '{}') into v_ids
    from jsonb_array_elements_text(case when jsonb_typeof(p_analise -> 'mensagem_ids') = 'array' then p_analise -> 'mensagem_ids' else '[]'::jsonb end) x
   where x ~ '^[0-9a-f-]{36}$';
  select coalesce(nullif(c.display_name, ''), c.name) into v_nome from clients c where c.id = v_conv.client_id;
  v_nome := coalesce(v_nome, v_conv.nome_perfil, v_conv.contato);

  update wa_conversas
     set ia_analise = jsonb_strip_nulls(jsonb_build_object(
           'resumo', left(p_analise ->> 'resumo', 600),
           'objecoes', p_analise -> 'objecoes',
           'proximo_passo', left(p_analise ->> 'proximo_passo', 300),
           'resposta_sugerida', left(p_analise ->> 'resposta_sugerida', 1200),
           'abordagem', left(p_analise ->> 'abordagem', 300),
           'conferencia', p_analise -> 'conferencia',
           'alertas', p_analise -> 'alertas',
           'datas', p_analise -> 'datas',
           'lead_novo', p_analise -> 'lead_novo',
           'modo', v_modo)),
         ia_analisada_em = now(),
         ia_temperatura = coalesce(v_temp, ia_temperatura),
         ia_temperatura_motivo = case when v_temp is not null then left(p_analise ->> 'temperatura_motivo', 200) else ia_temperatura_motivo end
   where id = p_conversa;

  for v_item in select * from jsonb_array_elements(case when jsonb_typeof(p_analise -> 'acoes') = 'array' then p_analise -> 'acoes' else '[]'::jsonb end) loop
    v_tipo := v_item ->> 'tipo';
    v_resumo := left(nullif(btrim(coalesce(v_item ->> 'resumo', '')), ''), 300);
    if v_tipo not in ('datas_interesse', 'desistencia', 'funil', 'etiqueta', 'registro_conversa', 'tarefa', 'promessa', 'comprovante', 'anotacao', 'lead_novo')
       or v_resumo is null then
      v_ignoradas := v_ignoradas + 1;
      continue;
    end if;
    if v_tipo = 'lead_novo' then
      if v_conv.client_id is not null then v_ignoradas := v_ignoradas + 1; continue; end if;
      -- Uma sugestão de lead por conversa: a nova atualiza a que está aberta.
      update wa_ia_acoes set dados = coalesce(v_item -> 'dados', '{}'::jsonb), resumo = v_resumo,
                             mensagem_ids = mensagem_ids || v_ids
       where conversa_id = p_conversa and tipo = 'lead_novo' and status = 'sugerida';
      if found then continue; end if;
    elsif v_tipo = 'comprovante' then
      if exists (select 1 from wa_ia_acoes where conversa_id = p_conversa and tipo = 'comprovante'
                   and dados ->> 'mensagem_id' = v_item -> 'dados' ->> 'mensagem_id') then
        v_ignoradas := v_ignoradas + 1;
        continue;
      end if;
    elsif v_conv.client_id is null then
      v_ignoradas := v_ignoradas + 1;
      continue;
    end if;

    insert into wa_ia_acoes (conversa_id, client_id, tipo, resumo, dados, mensagem_ids, status)
    values (p_conversa, v_conv.client_id, v_tipo, v_resumo, coalesce(v_item -> 'dados', '{}'::jsonb), v_ids, 'sugerida')
    returning id into v_id;

    if v_tipo in ('comprovante', 'lead_novo') then
      v_ok := true;
    else
      -- Ensaia a aplicação: no modo sugerir desfaz em seguida (só quer saber se vale).
      begin
        perform wa_ia_aplicar_acao(v_id);
        if v_modo = 'sugerir' then raise exception using errcode = 'P0099', message = 'ensaio'; end if;
        v_ok := true;
      exception
        when sqlstate 'P0099' then v_ok := true;
        when others then v_ok := false;
      end;
    end if;
    if not v_ok then
      delete from wa_ia_acoes where id = v_id;
      v_ignoradas := v_ignoradas + 1;
      continue;
    end if;
    select status, resumo into v_status, v_resumo from wa_ia_acoes where id = v_id;
    if v_status = 'aplicada' then v_aplicadas := v_aplicadas + 1; else v_sugeridas := v_sugeridas + 1; end if;

    -- O que merece aviso no celular: comprovante e data pedida.
    if v_tipo = 'comprovante' then
      v_avisos := v_avisos || jsonb_build_object('titulo', v_nome || ' mandou um comprovante?',
        'texto', 'Pode ser pagamento: confira e registre na ficha. ' || v_resumo, 'url', '/conversas/' || p_conversa);
    elsif v_tipo = 'datas_interesse' then
      v_avisos := v_avisos || jsonb_build_object('titulo', v_nome || ' quer alugar',
        'texto', v_resumo || case when v_status = 'sugerida' then ' (sugestão: confirme no app)' else '' end, 'url', '/conversas/' || p_conversa);
    end if;
  end loop;

  if jsonb_array_length(v_avisos) > 0 then
    insert into notificacoes (tipo, titulo, texto, url)
    select 'whatsapp-ia', left(x ->> 'titulo', 300), left(x ->> 'texto', 2000), x ->> 'url' from jsonb_array_elements(v_avisos) x;
  end if;

  perform wa_ia_marcar_processadas(p_conversa, p_ate);
  return jsonb_build_object('modo', v_modo, 'aplicadas', v_aplicadas, 'sugeridas', v_sugeridas, 'ignoradas', v_ignoradas, 'avisos', v_avisos);
end;
$$;
revoke execute on function public.wa_ia_registrar(uuid, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.wa_ia_registrar(uuid, jsonb, timestamptz) to service_role;

-- 6. Tela: desfazer o que a IA aplicou. Só desfaz o que ainda está como ela
--    deixou (anotação, tarefa aberta, etapa, etiqueta, registro, data de acerto).
create or replace function public.wa_desfazer_acao_ia(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  a wa_ia_acoes%rowtype;
  c clients%rowtype;
  v_ref jsonb;
  v_ant jsonb;
  v_nome text;
begin
  if not has_module_permission('clientes') or eh_somente_leitura() then raise exception 'Sem permissão.'; end if;
  select * into a from wa_ia_acoes where id = p_id for update;
  if not found then raise exception 'Ação não encontrada.'; end if;
  if a.status <> 'aplicada' then raise exception 'Só dá para desfazer o que foi aplicado.'; end if;
  v_ref := a.referencia;
  select * into c from clients where id = a.client_id;
  v_nome := coalesce(nullif(c.display_name, ''), c.name, 'cliente');

  if a.tipo in ('datas_interesse', 'desistencia', 'anotacao') then
    delete from cliente_anotacoes where id = nullif(v_ref ->> 'anotacao_id', '')::uuid;
  elsif a.tipo = 'funil' then
    if c.stage is distinct from (v_ref ->> 'para') then
      raise exception 'A etapa já mudou depois (agora: %). Mude no Funil.', wa_ia_rotulo_etapa(c.stage);
    end if;
    update clients set stage = v_ref ->> 'de' where id = a.client_id;
  elsif a.tipo = 'etiqueta' then
    delete from client_tags where client_id = a.client_id and tag_id = nullif(v_ref ->> 'tag_id', '')::uuid;
  elsif a.tipo = 'registro_conversa' then
    delete from conversas_registro where id = nullif(v_ref ->> 'registro_id', '')::uuid;
    update tasks set status = 'pendente', completed_at = null
     where status = 'concluida'
       and id in (select x::uuid from jsonb_array_elements_text(coalesce(v_ref -> 'tarefas_fechadas', '[]'::jsonb)) x);
  elsif a.tipo = 'tarefa' then
    if exists (select 1 from tasks where id = nullif(v_ref ->> 'task_id', '')::uuid and status <> 'pendente') then
      raise exception 'A tarefa já foi concluída: apague pela tela de Tarefas se precisar.';
    end if;
    delete from tasks where id = nullif(v_ref ->> 'task_id', '')::uuid;
  elsif a.tipo = 'promessa' then
    if not has_module_permission('financeiro') then raise exception 'Sem permissão para mexer na data de acerto.'; end if;
    delete from tasks where id = nullif(v_ref ->> 'task_id', '')::uuid and status = 'pendente';
    delete from cliente_anotacoes where id = nullif(v_ref ->> 'anotacao_id', '')::uuid;
    if exists (select 1 from promessas_pagamento where id = nullif(v_ref ->> 'promessa_id', '')::uuid and data = (v_ref ->> 'data')::date) then
      v_ant := a.dados -> 'antes';
      if v_ant is not null then
        update promessas_pagamento
           set data = (v_ant ->> 'data')::date, valor = nullif(v_ant ->> 'valor', '')::numeric,
               saldo_na_hora = (v_ant ->> 'saldo_na_hora')::numeric, observacao = v_ant ->> 'observacao',
               task_id = null, created_by = nullif(v_ant ->> 'created_by', '')::uuid, created_at = (v_ant ->> 'created_at')::timestamptz
         where id = (v_ref ->> 'promessa_id')::uuid;
      else
        delete from promessas_pagamento where id = (v_ref ->> 'promessa_id')::uuid;
      end if;
    end if;
  elsif a.tipo = 'lead_novo' then
    raise exception 'O lead foi criado por você: se precisar, apague pela ficha.';
  else
    raise exception 'Esta ação não se desfaz.';
  end if;

  update wa_ia_acoes set status = 'desfeita', desfeita_em = now(), resolvida_em = now(), resolvida_por = auth.uid() where id = p_id;
  perform registrar_movimentacao('editado', 'cliente', a.client_id,
    'Desfeito o que a IA do WhatsApp fez para ' || v_nome || ': ' || a.resumo,
    jsonb_build_object('acao_ia', p_id, 'tipo', a.tipo));
end;
$$;
revoke execute on function public.wa_desfazer_acao_ia(uuid) from public, anon;
grant execute on function public.wa_desfazer_acao_ia(uuid) to authenticated, service_role;

-- Confirmar uma sugestão: aplica (comprovante: "já registrei"; lead novo: cria o lead e liga a conversa).
create or replace function public.wa_confirmar_sugestao(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a wa_ia_acoes%rowtype;
begin
  if not has_module_permission('clientes') or eh_somente_leitura() then raise exception 'Sem permissão.'; end if;
  select * into a from wa_ia_acoes where id = p_id;
  if not found then raise exception 'Sugestão não encontrada.'; end if;
  if a.status <> 'sugerida' then raise exception 'Esta sugestão já foi resolvida.'; end if;
  if a.tipo = 'promessa' and not has_module_permission('financeiro') then raise exception 'Sem permissão para anotar data de acerto.'; end if;
  if a.tipo = 'comprovante' then
    update wa_ia_acoes set status = 'confirmada', resolvida_em = now(), resolvida_por = auth.uid() where id = p_id;
  else
    perform wa_ia_aplicar_acao(p_id);
  end if;
  select * into a from wa_ia_acoes where id = p_id;
  return jsonb_build_object('status', a.status, 'client_id', a.client_id, 'referencia', a.referencia);
end;
$$;
revoke execute on function public.wa_confirmar_sugestao(uuid) from public, anon;
grant execute on function public.wa_confirmar_sugestao(uuid) to authenticated, service_role;

create or replace function public.wa_descartar_sugestao(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') or eh_somente_leitura() then raise exception 'Sem permissão.'; end if;
  update wa_ia_acoes set status = 'descartada', resolvida_em = now(), resolvida_por = auth.uid()
   where id = p_id and status = 'sugerida';
  if not found then raise exception 'Sugestão não encontrada ou já resolvida.'; end if;
end;
$$;
revoke execute on function public.wa_descartar_sugestao(uuid) from public, anon;
grant execute on function public.wa_descartar_sugestao(uuid) to authenticated, service_role;

-- 7. Segredo da Edge Function (só service_role lê). plpgsql para o corpo só ser
--    conferido na hora de rodar (num Postgres sem o cofre o schema carrega igual).
create or replace function public.whatsapp_ia_segredo()
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  return (select decrypted_secret from vault.decrypted_secrets where name = 'harmonize_whatsapp_ia_segredo');
end;
$$;
revoke execute on function public.whatsapp_ia_segredo() from public, anon, authenticated;
grant execute on function public.whatsapp_ia_segredo() to service_role;

-- Cria o segredo e o relógio a cada 10 minutos (só no Supabase).
do $whatsapp_ia$
begin
  if exists (select 1 from pg_namespace where nspname = 'vault') then
    execute $q$
      select vault.create_secret(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'harmonize_whatsapp_ia_segredo',
        'Senha que o relógio do banco manda para a Edge Function whatsapp-ia.')
       where not exists (select 1 from vault.secrets where name = 'harmonize_whatsapp_ia_segredo')
    $q$;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net')
     and exists (select 1 from pg_namespace where nspname = 'vault') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net with schema extensions;
    perform cron.unschedule(jobid) from cron.job where jobname = 'harmonize-whatsapp-ia';
    perform cron.schedule(
      'harmonize-whatsapp-ia',
      '*/10 * * * *',
      $job$
      select net.http_post(
        url := 'https://vidnlzbxaxjlmzncqhxw.supabase.co/functions/v1/whatsapp-ia',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-whatsapp-ia-segredo', (select decrypted_secret from vault.decrypted_secrets where name = 'harmonize_whatsapp_ia_segredo')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 150000
      );
      $job$
    );
  else
    raise notice 'Sem pg_cron/pg_net/vault: relógio da IA do WhatsApp não agendado.';
  end if;
end
$whatsapp_ia$;
