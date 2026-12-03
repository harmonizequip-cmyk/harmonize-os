-- Registro da conversa (03/12/2026, pedido do dono): depois de falar com a cliente
-- no WhatsApp, o app pergunta como ficou, o que travou, onde parou e o próximo passo.
-- Alimenta o histórico da cliente (anotação), a tarefa do próximo passo e o painel
-- "Onde as conversas travam" (e a IA, que lê as anotações e a tabela).

-- 1. Tabela
create table if not exists public.conversas_registro (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  resultado text not null check (resultado in ('agendou', 'respondeu', 'vai_pensar', 'agora_nao', 'nao_quer', 'sem_resposta')),
  objecoes text[] not null default '{}'
    check (objecoes <@ array['preco', 'agenda_vazia', 'momento_financeiro', 'decide_com_outro', 'ja_tem_aparelho', 'distancia_data', 'taxa_reserva', 'sem_tempo', 'outro']::text[]),
  etapa text check (etapa in ('primeiro_contato', 'apresentacao', 'precos', 'escolha_data', 'taxa_reserva', 'pos_locacao', 'reativacao')),
  proximo_passo date,
  observacao text check (observacao is null or length(observacao) <= 1000),
  origem text not null default 'manual'
    check (origem in ('manual', 'relacionamento', 'cerebro', 'campanha', 'ficha', 'encaixe', 'agenda', 'saude', 'tarefas', 'funil', 'assistente')),
  task_id uuid references public.tasks(id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists conversas_registro_cliente_idx on public.conversas_registro (client_id, created_at desc);
create index if not exists conversas_registro_data_idx on public.conversas_registro (created_at desc);
comment on table public.conversas_registro is
  'Registro de cada conversa com cliente ou lead (resultado, objeções, etapa onde parou, próximo passo). Escrita só por registrar_conversa e excluir_registro_conversa.';

alter table public.conversas_registro enable row level security;
drop policy if exists conversas_registro_select on public.conversas_registro;
create policy conversas_registro_select on public.conversas_registro
  for select to authenticated using (has_module_permission('clientes'));

drop trigger if exists trg_somente_leitura on public.conversas_registro;
create trigger trg_somente_leitura before insert or update or delete on public.conversas_registro
  for each statement execute function public.bloquear_somente_leitura();

-- 2. Anotação de origem "conversa"
alter table public.cliente_anotacoes drop constraint if exists cliente_anotacoes_origem_check;
alter table public.cliente_anotacoes add constraint cliente_anotacoes_origem_check
  check (origem in ('digitada', 'voz', 'assistente', 'campanha', 'formulario', 'indicacao', 'conversa'));

-- 3. Registrar
create or replace function public.registrar_conversa(
  p_client_id uuid,
  p_resultado text,
  p_objecoes text[] default '{}',
  p_etapa text default null,
  p_proximo_passo date default null,
  p_observacao text default null,
  p_origem text default 'manual'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_cliente boolean;
  v_hoje date := hoje_local();
  v_obs text := nullif(trim(coalesce(p_observacao, '')), '');
  v_objecoes text[] := coalesce(p_objecoes, '{}');
  v_task uuid;
  v_id uuid;
  v_texto text;
  v_abertas int;
  r_rot text;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para registrar conversa.';
  end if;
  select name, (is_client or exists (select 1 from rentals r where r.client_id = c.id))
    into v_nome, v_cliente
    from clients c where id = p_client_id;
  if v_nome is null then raise exception 'Cliente não encontrada.'; end if;
  if p_proximo_passo is not null and p_proximo_passo < v_hoje then
    raise exception 'O próximo passo não pode ser no passado.';
  end if;
  if v_obs is not null and length(v_obs) > 1000 then
    raise exception 'Observação longa demais (máximo 1.000 caracteres).';
  end if;
  -- Sem objeção repetida e na ordem em que chegou.
  select coalesce(array_agg(o order by n), '{}') into v_objecoes
    from (select o, min(n) n from unnest(v_objecoes) with ordinality u(o, n) group by o) x;

  -- Rótulos das objeções (tarefa e anotação).
    select string_agg(case o
        when 'preco' then 'preço'
        when 'agenda_vazia' then 'agenda vazia de pacientes'
        when 'momento_financeiro' then 'momento financeiro'
        when 'decide_com_outro' then 'decide com sócio ou marido'
        when 'ja_tem_aparelho' then 'já tem aparelho'
        when 'distancia_data' then 'distância ou data'
        when 'taxa_reserva' then 'taxa de reserva'
        when 'sem_tempo' then 'sem tempo agora'
        else 'outro motivo' end, ', ' order by n)
      into r_rot from unnest(v_objecoes) with ordinality u(o, n);

  -- Conversa feita: fecha as tarefas de conversa pendentes dela até hoje (como o "Já falei");
  -- a de um próximo passo já marcado para depois continua.
  update tasks set status = 'concluida', completed_at = now()
   where client_id = p_client_id and status = 'pendente'
     and type in ('recontato', 'contato_inicial', 'followup')
     and due_date <= v_hoje;
  get diagnostics v_abertas = row_count;
  -- Sem tarefa aberta: grava uma concluída (o recontato conta daí), menos quando a
  -- tela já gravou uma há pouco (o "WhatsApp" do Relacionamento registra na hora).
  if v_abertas = 0 and not exists (
    select 1 from tasks
     where client_id = p_client_id and status = 'concluida'
       and type in ('recontato', 'contato_inicial', 'followup')
       and completed_at > now() - interval '3 hours'
  ) then
    insert into tasks (client_id, type, title, status, completed_at, due_date)
    values (p_client_id, case when v_cliente then 'recontato' else 'followup' end,
            left('Conversa registrada com ' || v_nome, 200), 'concluida', now(), v_hoje);
  end if;

  -- Próximo passo vira tarefa.
  if p_proximo_passo is not null then
    insert into tasks (client_id, type, title, status, due_date)
    values (p_client_id, case when v_cliente then 'recontato' else 'followup' end,
            left('Voltar a falar com ' || v_nome
              || case when r_rot is not null then ' (travou em: ' || r_rot || ')' else '' end, 200),
            'pendente', p_proximo_passo)
    returning id into v_task;
  end if;

  insert into conversas_registro (client_id, resultado, objecoes, etapa, proximo_passo, observacao, origem, task_id)
  values (p_client_id, p_resultado, v_objecoes, nullif(p_etapa, ''), p_proximo_passo, v_obs, coalesce(nullif(p_origem, ''), 'manual'), v_task)
  returning id into v_id;

  -- Anotação legível no histórico da cliente (a IA lê pelo dossiê).
  v_texto := 'Conversa: ' || case p_resultado
      when 'agendou' then 'agendou'
      when 'respondeu' then 'respondeu, conversa andando'
      when 'vai_pensar' then 'vai pensar'
      when 'agora_nao' then 'agora não'
      when 'nao_quer' then 'não quer'
      else 'não respondeu' end || '.';
  if r_rot is not null then
    v_texto := v_texto || ' Travou em: ' || r_rot || '.';
  end if;
  if p_etapa is not null and p_etapa <> '' then
    v_texto := v_texto || ' Parou em: ' || case p_etapa
        when 'primeiro_contato' then 'primeiro contato'
        when 'apresentacao' then 'apresentação de como funciona'
        when 'precos' then 'preços'
        when 'escolha_data' then 'escolha da data'
        when 'taxa_reserva' then 'taxa de reserva'
        when 'pos_locacao' then 'pós-locação'
        else 'reativação' end || '.';
  end if;
  if p_proximo_passo is not null then
    v_texto := v_texto || ' Voltar a falar em ' || to_char(p_proximo_passo, 'DD/MM/YYYY') || '.';
  end if;
  if v_obs is not null then
    v_texto := v_texto || ' Obs.: ' || v_obs;
  end if;
  insert into cliente_anotacoes (client_id, texto, origem, created_by)
  values (p_client_id, left(v_texto, 2000), 'conversa', auth.uid());

  perform registrar_movimentacao('criado', 'cliente', p_client_id,
    'Conversa registrada com ' || v_nome || ': ' || left(v_texto, 120),
    jsonb_build_object('conversa_id', v_id, 'resultado', p_resultado, 'objecoes', to_jsonb(v_objecoes), 'etapa', p_etapa));
  return v_id;
end;
$$;
revoke execute on function public.registrar_conversa(uuid, text, text[], text, date, text, text) from public, anon;
grant execute on function public.registrar_conversa(uuid, text, text[], text, date, text, text) to authenticated, service_role;

-- 4. Apagar um registro feito por engano (a tarefa do próximo passo, se ainda pendente, vai junto;
-- a anotação fica, como toda anotação, e pode ser apagada no painel de anotações).
create or replace function public.excluir_registro_conversa(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg conversas_registro;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão.';
  end if;
  select * into v_reg from conversas_registro where id = p_id;
  if not found then raise exception 'Registro não encontrado.'; end if;
  delete from conversas_registro where id = p_id;
  if v_reg.task_id is not null then
    delete from tasks where id = v_reg.task_id and status = 'pendente';
  end if;
  perform registrar_movimentacao('excluido', 'cliente', v_reg.client_id, 'Registro de conversa apagado',
    jsonb_build_object('conversa_id', p_id));
end;
$$;
revoke execute on function public.excluir_registro_conversa(uuid) from public, anon;
grant execute on function public.excluir_registro_conversa(uuid) to authenticated, service_role;
