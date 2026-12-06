-- Data de acerto nas Pendências (06/12/2026, pedido do dono).
-- Quando a cliente que está devendo diz quando vai pagar ("acerto dia 10",
-- "dia 15 mando metade"), o dono anota a data e se é o total ou uma parte.
-- Uma por cliente: anotar de novo substitui. No dia, nasce a tarefa
-- "Conferir pagamento prometido" (aparece em Tarefas, na fila e no resumo das
-- 7h30 quando atrasa). Se cumpriu ou não é calculado na tela pelos
-- pagamentos lançados depois da data anotada; nada aqui mexe em dinheiro.

-- 1. Tabela.
create table if not exists public.promessas_pagamento (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null unique references public.clients(id) on delete cascade,
  data date not null,
  -- Nulo = vai pagar tudo o que deve.
  valor numeric(12,2) check (valor is null or valor > 0),
  -- Quanto ela devia quando prometeu (para saber se cumpriu o total).
  saldo_na_hora numeric(12,2) not null check (saldo_na_hora >= 0),
  observacao text check (observacao is null or length(observacao) <= 300),
  task_id uuid references public.tasks(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
comment on table public.promessas_pagamento is
  'Data em que a cliente disse que vai acertar o que deve (total ou parte). Uma por cliente. Escrita só por definir_promessa_pagamento e excluir_promessa_pagamento.';

alter table public.promessas_pagamento enable row level security;
drop policy if exists promessas_pagamento_select on public.promessas_pagamento;
create policy promessas_pagamento_select on public.promessas_pagamento for select to authenticated
  using (has_module_permission('financeiro'));
grant select on public.promessas_pagamento to authenticated;

drop trigger if exists trg_somente_leitura on public.promessas_pagamento;
create trigger trg_somente_leitura before insert or update or delete on public.promessas_pagamento
  for each statement execute function public.bloquear_somente_leitura();

-- 2. Anotar (ou trocar) a data de acerto.
create or replace function public.definir_promessa_pagamento(
  p_client_id uuid,
  p_data date,
  p_valor numeric default null,
  p_observacao text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_saldo numeric;
  v_antiga promessas_pagamento%rowtype;
  v_task uuid;
  v_id uuid;
  v_obs text := nullif(btrim(coalesce(p_observacao, '')), '');
  v_texto text;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão.'; end if;
  if p_data is null then raise exception 'Informe a data.'; end if;
  if p_data < hoje_local() then raise exception 'A data do acerto não pode ser antes de hoje.'; end if;
  if p_data > hoje_local() + 365 then raise exception 'Data muito distante.'; end if;
  if v_obs is not null and length(v_obs) > 300 then raise exception 'Observação muito longa (até 300 caracteres).'; end if;

  select coalesce(nullif(display_name, ''), name) into v_nome from clients where id = p_client_id;
  if not found then raise exception 'Cliente não encontrada.'; end if;

  -- Mesmo critério das Pendências: locação que já passou, não cancelada, fora do teste.
  select coalesce(sum(s.saldo), 0) into v_saldo
    from rentals r
    join rentals_situacao_pagamento s on s.rental_id = r.id
   where r.client_id = p_client_id
     and not r.is_test
     and r.status <> 'cancelada'
     and coalesce(r.event_date_end, r.event_date) < hoje_local()
     and s.saldo > 0;
  if v_saldo <= 0 then raise exception 'Esta cliente não tem pagamento pendente.'; end if;
  if p_valor is not null and (p_valor <= 0 or p_valor > v_saldo) then
    raise exception 'O valor precisa ser maior que zero e no máximo o que ela deve (R$ %).', translate(to_char(v_saldo, 'FM999,999,990.00'), ',.', '.,');
  end if;

  -- Troca: a tarefa antiga ainda aberta sai.
  select * into v_antiga from promessas_pagamento where client_id = p_client_id;
  if found and v_antiga.task_id is not null then
    delete from tasks where id = v_antiga.task_id and status = 'pendente';
  end if;

  insert into tasks (client_id, type, title, due_date)
  values (p_client_id, 'manual',
          'Conferir pagamento prometido: ' || v_nome || ' ('
            || case when p_valor is null then 'tudo, R$ ' || translate(to_char(v_saldo, 'FM999,999,990.00'), ',.', '.,')
                    else 'R$ ' || translate(to_char(p_valor, 'FM999,999,990.00'), ',.', '.,') end || ')',
          p_data)
  returning id into v_task;

  insert into promessas_pagamento (client_id, data, valor, saldo_na_hora, observacao, task_id, created_by, created_at)
  values (p_client_id, p_data, p_valor, v_saldo, v_obs, v_task, auth.uid(), now())
  on conflict (client_id) do update
     set data = excluded.data, valor = excluded.valor, saldo_na_hora = excluded.saldo_na_hora,
         observacao = excluded.observacao, task_id = excluded.task_id,
         created_by = excluded.created_by, created_at = excluded.created_at
  returning id into v_id;

  v_texto := 'Disse que vai acertar ' ||
    case when p_valor is null then 'tudo (R$ ' || translate(to_char(v_saldo, 'FM999,999,990.00'), ',.', '.,') || ')'
         else 'R$ ' || translate(to_char(p_valor, 'FM999,999,990.00'), ',.', '.,') || ' de R$ ' || translate(to_char(v_saldo, 'FM999,999,990.00'), ',.', '.,') end
    || ' em ' || to_char(p_data, 'DD/MM/YYYY') || '.' || coalesce(' ' || v_obs, '');
  insert into cliente_anotacoes (client_id, texto, origem, created_by)
  values (p_client_id, v_texto, 'digitada', auth.uid());

  perform registrar_movimentacao('editado', 'cliente', p_client_id,
    'Data de acerto anotada: ' || v_nome || ' em ' || to_char(p_data, 'DD/MM/YYYY'),
    jsonb_build_object('promessa_id', v_id, 'data', p_data, 'valor', p_valor, 'saldo', v_saldo));
  return v_id;
end;
$$;
revoke execute on function public.definir_promessa_pagamento(uuid, date, numeric, text) from public, anon;
grant execute on function public.definir_promessa_pagamento(uuid, date, numeric, text) to authenticated, service_role;

-- 3. Tirar a data de acerto (leva a tarefa ainda aberta junto).
create or replace function public.excluir_promessa_pagamento(p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p promessas_pagamento%rowtype;
  v_nome text;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão.'; end if;
  select * into v_p from promessas_pagamento where client_id = p_client_id;
  if not found then return; end if;
  if v_p.task_id is not null then
    delete from tasks where id = v_p.task_id and status = 'pendente';
  end if;
  delete from promessas_pagamento where id = v_p.id;
  select coalesce(nullif(display_name, ''), name) into v_nome from clients where id = p_client_id;
  perform registrar_movimentacao('editado', 'cliente', p_client_id,
    'Data de acerto retirada: ' || coalesce(v_nome, 'cliente'),
    jsonb_build_object('data', v_p.data, 'valor', v_p.valor));
end;
$$;
revoke execute on function public.excluir_promessa_pagamento(uuid) from public, anon;
grant execute on function public.excluir_promessa_pagamento(uuid) to authenticated, service_role;
