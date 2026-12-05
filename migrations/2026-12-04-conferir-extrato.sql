-- Conferir extrato da conta e caixinhas (04/12/2026, pedido do dono).
--
-- O dono importa o extrato da conta do Nubank (OFX, PJ ou PF) e a tela compara
-- cada movimento com os lançamentos do app: "bate", "parecido" (ele confirma se
-- é o mesmo), "falta no app" (lançar, retirada, caixinha, pagamento de fatura
-- ou ignorar) e "está no app mas não no banco". Nada é lançado sem ele tocar.
--
-- O que muda no banco:
--   1. Categorias "Caixinha" (entrada = tirou da caixinha, saída = guardou),
--      do sistema, nos dois espaços. Mexem no saldo da conta e ficam fora do
--      resultado (como o ajuste de saldo). E "Lâminas (Laser Dream)" (entrada
--      da Harmonize, comum): as lâminas que as clientes da clínica compram e
--      pagam por Pix na conta da Harmonize (mesmo CNPJ).
--   2. Tabela extrato_conferencias: uma linha por movimento do extrato já
--      decidido (código FITID do banco, único por espaço), para importar o
--      mesmo mês de novo não perguntar tudo outra vez.
--   3. Funções conferir_extrato (marca "já estava lançado" ou "ignorar"),
--      desfazer_conferencia_extrato e lancar_do_extrato (cria o lançamento e
--      marca os movimentos, num passo só; vários movimentos podem virar um
--      lançamento só, como os Pix de R$ 2,50 das lâminas).

-- 1. Categorias
insert into public.categories (name, type, scope, is_default, sistema, arquivada, ordem)
select 'Caixinha', s.type::entry_type, s.scope::scope_type, false, true, false, 0
  from (values ('harmonize', 'entrada'), ('harmonize', 'saida'), ('pessoal', 'entrada'), ('pessoal', 'saida')) as s(scope, type)
 where not exists (
   select 1 from public.categories c
    where c.scope::text = s.scope and c.type::text = s.type and lower(btrim(c.name)) = 'caixinha'
 );

update public.categories
   set sistema = true, arquivada = false
 where lower(btrim(name)) = 'caixinha'
   and (not sistema or arquivada);

insert into public.categories (name, type, scope, is_default, sistema, arquivada, ordem)
select 'Lâminas (Laser Dream)', 'entrada', 'harmonize', false, false, false, 0
 where not exists (
   select 1 from public.categories c
    where c.scope = 'harmonize' and c.type = 'entrada' and lower(btrim(c.name)) = lower('Lâminas (Laser Dream)')
 );

-- 2. Conferências
create table if not exists public.extrato_conferencias (
  id uuid primary key default gen_random_uuid(),
  scope scope_type not null,
  fitid text not null check (length(fitid) between 1 and 200),
  data date not null,
  valor numeric(12,2) not null,
  memo text check (memo is null or length(memo) <= 300),
  decisao text not null check (decisao in ('lancado', 'ja_estava', 'ignorado')),
  transaction_id uuid references public.transactions(id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (scope, fitid)
);
create index if not exists extrato_conferencias_data_idx on public.extrato_conferencias (scope, data);
create index if not exists extrato_conferencias_transacao_idx on public.extrato_conferencias (transaction_id);
comment on table public.extrato_conferencias is
  'Movimentos do extrato da conta já conferidos (lançado, já estava ou ignorado). Escrita só por conferir_extrato, desfazer_conferencia_extrato e lancar_do_extrato.';

alter table public.extrato_conferencias enable row level security;
drop policy if exists extrato_conferencias_select on public.extrato_conferencias;
create policy extrato_conferencias_select on public.extrato_conferencias
  for select to authenticated using (
    (scope = 'harmonize' and has_module_permission('financeiro'))
    or (scope = 'pessoal' and has_module_permission('pessoal'))
  );

drop trigger if exists trg_somente_leitura on public.extrato_conferencias;
create trigger trg_somente_leitura before insert or update or delete on public.extrato_conferencias
  for each statement execute function public.bloquear_somente_leitura();

-- Permissão do espaço (interna).
create or replace function public.pode_conferir_extrato(p_scope text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case lower(btrim(coalesce(p_scope, '')))
           when 'harmonize' then has_module_permission('financeiro')
           when 'pessoal' then has_module_permission('pessoal')
           else false
         end;
$$;
revoke execute on function public.pode_conferir_extrato(text) from public, anon, authenticated;
grant execute on function public.pode_conferir_extrato(text) to service_role;

-- 3a. Marcar como "já estava lançado" (com o lançamento) ou "ignorar".
-- p_itens: [{ fitid, data, valor, memo }]
create or replace function public.conferir_extrato(
  p_scope text,
  p_itens jsonb,
  p_decisao text,
  p_transaction_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := lower(btrim(coalesce(p_scope, '')));
  v_item jsonb;
  v_n integer := 0;
  v_tx_scope text;
begin
  if not public.pode_conferir_extrato(v_scope) then
    raise exception 'Sem permissão para conferir o extrato deste espaço.';
  end if;
  if p_decisao not in ('ja_estava', 'ignorado') then
    raise exception 'Decisão inválida.';
  end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Nenhum movimento para conferir.';
  end if;
  if jsonb_array_length(p_itens) > 500 then
    raise exception 'Movimentos demais de uma vez (máximo 500).';
  end if;
  if p_decisao = 'ja_estava' then
    if p_transaction_id is null then
      raise exception 'Diga qual lançamento é o mesmo.';
    end if;
    select scope::text into v_tx_scope from transactions where id = p_transaction_id;
    if v_tx_scope is distinct from v_scope then
      raise exception 'Lançamento não encontrado neste espaço.';
    end if;
  end if;

  for v_item in select * from jsonb_array_elements(p_itens) loop
    if coalesce(btrim(v_item->>'fitid'), '') = '' or (v_item->>'data') is null or (v_item->>'valor') is null then
      raise exception 'Movimento do extrato incompleto.';
    end if;
    insert into extrato_conferencias (scope, fitid, data, valor, memo, decisao, transaction_id)
    values (v_scope::scope_type, left(btrim(v_item->>'fitid'), 200), (v_item->>'data')::date,
            round((v_item->>'valor')::numeric, 2), left(v_item->>'memo', 300), p_decisao,
            case when p_decisao = 'ja_estava' then p_transaction_id end)
    on conflict (scope, fitid) do update
      set decisao = excluded.decisao, transaction_id = excluded.transaction_id,
          data = excluded.data, valor = excluded.valor, memo = excluded.memo,
          created_by = auth.uid(), created_at = now();
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke execute on function public.conferir_extrato(text, jsonb, text, uuid) from public, anon;
grant execute on function public.conferir_extrato(text, jsonb, text, uuid) to authenticated, service_role;

-- 3b. Desfazer (o movimento volta a aparecer; lançamento criado não é apagado).
create or replace function public.desfazer_conferencia_extrato(p_scope text, p_fitids text[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := lower(btrim(coalesce(p_scope, '')));
  v_n integer;
begin
  if not public.pode_conferir_extrato(v_scope) then
    raise exception 'Sem permissão para conferir o extrato deste espaço.';
  end if;
  delete from extrato_conferencias where scope::text = v_scope and fitid = any(coalesce(p_fitids, '{}'));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke execute on function public.desfazer_conferencia_extrato(text, text[]) from public, anon;
grant execute on function public.desfazer_conferencia_extrato(text, text[]) to authenticated, service_role;

-- 3c. Lançar um ou mais movimentos do extrato como UM lançamento.
-- Entrada ou saída sai do sinal dos valores (todos do mesmo sinal). Categoria do
-- mesmo espaço e tipo; as que nascem por outra tela ficam de fora.
-- "Retiradas" (saída da Harmonize) espelha no Pessoal pelo gatilho de sempre.
create or replace function public.lancar_do_extrato(
  p_scope text,
  p_itens jsonb,
  p_category_id uuid,
  p_descricao text default null,
  p_forma payment_method_type default 'pix',
  p_data date default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := lower(btrim(coalesce(p_scope, '')));
  v_item jsonb;
  v_total numeric := 0;
  v_pos integer := 0;
  v_neg integer := 0;
  v_n integer := 0;
  v_ultima date;
  v_primeiro_memo text;
  v_tipo entry_type;
  v_cat record;
  v_desc text := nullif(btrim(coalesce(p_descricao, '')), '');
  v_id uuid;
begin
  if not public.pode_conferir_extrato(v_scope) then
    raise exception 'Sem permissão para lançar neste espaço.';
  end if;
  if coalesce((select s.test_mode from settings s limit 1), false) then
    raise exception 'O modo teste está ligado: o lançamento nasceria como teste. Desligue o modo teste e tente de novo.';
  end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Nenhum movimento para lançar.';
  end if;
  if jsonb_array_length(p_itens) > 500 then
    raise exception 'Movimentos demais de uma vez (máximo 500).';
  end if;

  for v_item in select * from jsonb_array_elements(p_itens) loop
    if coalesce(btrim(v_item->>'fitid'), '') = '' or (v_item->>'data') is null or (v_item->>'valor') is null then
      raise exception 'Movimento do extrato incompleto.';
    end if;
    if exists (
      select 1 from extrato_conferencias e
       where e.scope::text = v_scope and e.fitid = left(btrim(v_item->>'fitid'), 200)
         and (e.decisao = 'ignorado' or e.transaction_id is not null)
    ) then
      raise exception 'Um destes movimentos já foi conferido. Atualize a tela.';
    end if;
    v_total := v_total + round((v_item->>'valor')::numeric, 2);
    if (v_item->>'valor')::numeric > 0 then v_pos := v_pos + 1; elsif (v_item->>'valor')::numeric < 0 then v_neg := v_neg + 1; end if;
    v_ultima := greatest(coalesce(v_ultima, (v_item->>'data')::date), (v_item->>'data')::date);
    v_primeiro_memo := coalesce(v_primeiro_memo, v_item->>'memo');
    v_n := v_n + 1;
  end loop;
  if v_pos > 0 and v_neg > 0 then
    raise exception 'Entradas e saídas não podem virar um lançamento só.';
  end if;
  if v_total = 0 then
    raise exception 'Movimento sem valor.';
  end if;
  v_tipo := case when v_total > 0 then 'entrada' else 'saida' end;

  select id, name, type::text as type, scope::text as scope, coalesce(arquivada, false) as arquivada
    into v_cat from categories where id = p_category_id;
  if v_cat.id is null or v_cat.scope <> v_scope then
    raise exception 'Categoria não encontrada neste espaço.';
  end if;
  if v_cat.type <> v_tipo::text then
    raise exception 'A categoria "%" é de %, e este movimento é %.', v_cat.name,
      case when v_cat.type = 'entrada' then 'entrada' else 'saída' end,
      case when v_tipo = 'entrada' then 'entrada' else 'saída' end;
  end if;
  if v_cat.arquivada then
    raise exception 'A categoria "%" está arquivada.', v_cat.name;
  end if;
  if lower(btrim(v_cat.name)) in ('locação', 'mentoria', 'taxa de reserva', 'deslocamento', 'ajuste de saldo',
                                   'pagamento de fatura', 'empréstimo concedido', 'devolução de empréstimo',
                                   'retirada da harmonize') then
    raise exception 'A categoria "%" nasce por outra tela (locação, taxa, fatura ou empréstimo). Registre por lá e marque aqui como "já estava".', v_cat.name;
  end if;
  if v_desc is not null and length(v_desc) > 200 then
    raise exception 'Descrição longa demais (máximo 200 caracteres).';
  end if;

  insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by, is_test)
  values (
    v_tipo, v_cat.id,
    coalesce(v_desc, left(coalesce(v_primeiro_memo, 'Movimento do extrato'), 200)),
    abs(v_total), coalesce(p_forma, 'pix'), coalesce(p_data, v_ultima), v_scope::scope_type,
    case when v_n > 1 then 'Lançado pela conferência do extrato (' || v_n || ' movimentos)' else 'Lançado pela conferência do extrato' end,
    auth.uid(), false
  )
  returning id into v_id;

  for v_item in select * from jsonb_array_elements(p_itens) loop
    insert into extrato_conferencias (scope, fitid, data, valor, memo, decisao, transaction_id)
    values (v_scope::scope_type, left(btrim(v_item->>'fitid'), 200), (v_item->>'data')::date,
            round((v_item->>'valor')::numeric, 2), left(v_item->>'memo', 300), 'lancado', v_id)
    on conflict (scope, fitid) do update
      set decisao = 'lancado', transaction_id = v_id, data = excluded.data, valor = excluded.valor,
          memo = excluded.memo, created_by = auth.uid(), created_at = now();
  end loop;

  perform public.registrar_movimentacao(
    'criado', 'transactions', v_id,
    'Lançado pela conferência do extrato (' || case when v_scope = 'pessoal' then 'Pessoal' else 'Harmonize' end || '): '
      || v_cat.name || ' ' || public.formatar_reais(abs(v_total)),
    jsonb_build_object('escopo', v_scope, 'movimentos', v_n, 'valor', abs(v_total), 'categoria', v_cat.name)
  );
  return v_id;
end;
$$;
revoke execute on function public.lancar_do_extrato(text, jsonb, uuid, text, payment_method_type, date) from public, anon;
grant execute on function public.lancar_do_extrato(text, jsonb, uuid, text, payment_method_type, date) to authenticated, service_role;
