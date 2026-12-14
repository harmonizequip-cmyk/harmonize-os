-- Controle de notas fiscais (14/12/2026, pedido do dono: "total controle de quem
-- eu emitir nota fiscal, e depois vincular o anexo para ter na mão").
-- Uma linha por nota, quase sempre ligada a uma locação (pode ser avulsa, só da
-- cliente). Situações: pedida (mandada ao financeiro, esperando), emitida (com
-- número e data), dispensada (esta locação não precisa de nota) e cancelada.
-- O PDF (ou foto) e o XML ficam na pasta privada "notas-fiscais" do Storage.
-- Escrita só pelas funções abaixo (módulo financeiro).

-- 1. Tabela.
create table if not exists public.notas_fiscais (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete restrict,
  rental_id uuid references public.rentals(id) on delete set null,
  status text not null check (status in ('pedida', 'emitida', 'dispensada', 'cancelada')),
  numero text check (numero is null or length(numero) between 1 and 40),
  data_emissao date,
  valor numeric(12,2) check (valor is null or valor > 0),
  observacao text check (observacao is null or length(observacao) <= 500),
  arquivo_path text,
  arquivo_nome text,
  xml_path text,
  xml_nome text,
  pedida_em timestamptz,
  enviada_cliente_em timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint notas_fiscais_emitida_completa check (status <> 'emitida' or (numero is not null and data_emissao is not null and valor is not null))
);
comment on table public.notas_fiscais is
  'Notas fiscais emitidas (ou pedidas, dispensadas, canceladas) por locação ou avulsas, com o PDF e o XML na pasta notas-fiscais. Escrita só por salvar_nota_fiscal, anexar_nota_fiscal, marcar_nota_enviada e excluir_nota_fiscal.';

create index if not exists notas_fiscais_rental_idx on public.notas_fiscais (rental_id);
create index if not exists notas_fiscais_client_idx on public.notas_fiscais (client_id);
create index if not exists notas_fiscais_emissao_idx on public.notas_fiscais (data_emissao);

alter table public.notas_fiscais enable row level security;
drop policy if exists notas_fiscais_select on public.notas_fiscais;
create policy notas_fiscais_select on public.notas_fiscais for select to authenticated
  using (has_module_permission('financeiro'));
grant select on public.notas_fiscais to authenticated;

drop trigger if exists trg_somente_leitura on public.notas_fiscais;
create trigger trg_somente_leitura before insert or update or delete on public.notas_fiscais
  for each statement execute function public.bloquear_somente_leitura();

-- 2. Criar ou mudar uma nota.
create or replace function public.salvar_nota_fiscal(
  p_id uuid,
  p_client_id uuid,
  p_rental_id uuid,
  p_status text,
  p_valor numeric default null,
  p_numero text default null,
  p_data_emissao date default null,
  p_observacao text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_antiga notas_fiscais%rowtype;
  v_nome text;
  v_numero text := nullif(btrim(coalesce(p_numero, '')), '');
  v_obs text := nullif(btrim(coalesce(p_observacao, '')), '');
  v_rental_cliente uuid;
  v_rotulo text;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão.'; end if;
  if p_status not in ('pedida', 'emitida', 'dispensada', 'cancelada') then raise exception 'Situação inválida.'; end if;
  if p_valor is not null and p_valor <= 0 then raise exception 'O valor precisa ser maior que zero.'; end if;
  if v_numero is not null and length(v_numero) > 40 then raise exception 'Número muito longo.'; end if;
  if v_obs is not null and length(v_obs) > 500 then raise exception 'Observação muito longa (até 500 caracteres).'; end if;
  if p_status = 'emitida' then
    if v_numero is null then raise exception 'Informe o número da nota.'; end if;
    if p_data_emissao is null then raise exception 'Informe a data de emissão.'; end if;
    if p_valor is null then raise exception 'Informe o valor da nota.'; end if;
  end if;
  if p_data_emissao is not null and p_data_emissao > hoje_local() then
    raise exception 'A data de emissão não pode ser depois de hoje.';
  end if;

  select coalesce(nullif(display_name, ''), name) into v_nome from clients where id = p_client_id;
  if not found then raise exception 'Cliente não encontrada.'; end if;
  if p_rental_id is not null then
    select client_id into v_rental_cliente from rentals where id = p_rental_id;
    if not found then raise exception 'Locação não encontrada.'; end if;
    if v_rental_cliente is distinct from p_client_id then raise exception 'A locação é de outra cliente.'; end if;
  end if;

  if p_id is null then
    insert into notas_fiscais (client_id, rental_id, status, numero, data_emissao, valor, observacao,
                               pedida_em, created_by)
    values (p_client_id, p_rental_id, p_status, v_numero, p_data_emissao, p_valor, v_obs,
            case when p_status = 'pedida' then now() end, auth.uid())
    returning id into v_id;
  else
    select * into v_antiga from notas_fiscais where id = p_id for update;
    if not found then raise exception 'Nota não encontrada.'; end if;
    update notas_fiscais
       set client_id = p_client_id, rental_id = p_rental_id, status = p_status, numero = v_numero,
           data_emissao = p_data_emissao, valor = p_valor, observacao = v_obs,
           pedida_em = coalesce(pedida_em, case when p_status = 'pedida' then now() end),
           updated_at = now()
     where id = p_id;
    v_id := p_id;
  end if;

  v_rotulo := case p_status
    when 'pedida' then 'Nota fiscal pedida'
    when 'emitida' then 'Nota fiscal ' || v_numero || ' emitida'
    when 'dispensada' then 'Nota fiscal dispensada'
    else 'Nota fiscal cancelada' end;
  perform registrar_movimentacao(case when p_id is null then 'criado' else 'editado' end, 'nota_fiscal', v_id,
    v_rotulo || ': ' || v_nome,
    jsonb_build_object('client_id', p_client_id, 'rental_id', p_rental_id, 'status', p_status,
                       'numero', v_numero, 'valor', p_valor, 'data_emissao', p_data_emissao,
                       'antes', case when p_id is null then null else to_jsonb(v_antiga) end));
  return v_id;
end;
$$;
revoke execute on function public.salvar_nota_fiscal(uuid, uuid, uuid, text, numeric, text, date, text) from public, anon;
grant execute on function public.salvar_nota_fiscal(uuid, uuid, uuid, text, numeric, text, date, text) to authenticated, service_role;

-- 3. Pôr, trocar ou tirar o anexo (p_tipo 'arquivo' = PDF ou foto, 'xml').
-- Devolve o caminho do arquivo anterior, para a tela apagar no Storage.
create or replace function public.anexar_nota_fiscal(p_id uuid, p_tipo text, p_path text, p_nome text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n notas_fiscais%rowtype;
  v_antigo text;
  v_nome text := nullif(btrim(coalesce(p_nome, '')), '');
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão.'; end if;
  if p_tipo not in ('arquivo', 'xml') then raise exception 'Tipo de anexo inválido.'; end if;
  select * into v_n from notas_fiscais where id = p_id for update;
  if not found then raise exception 'Nota não encontrada.'; end if;
  if p_path is not null and p_path not like 'n/' || p_id::text || '/%' then
    raise exception 'Caminho do anexo inválido.';
  end if;
  if v_nome is not null then v_nome := left(v_nome, 200); end if;

  if p_tipo = 'arquivo' then
    v_antigo := v_n.arquivo_path;
    update notas_fiscais set arquivo_path = p_path, arquivo_nome = case when p_path is null then null else v_nome end, updated_at = now() where id = p_id;
  else
    v_antigo := v_n.xml_path;
    update notas_fiscais set xml_path = p_path, xml_nome = case when p_path is null then null else v_nome end, updated_at = now() where id = p_id;
  end if;

  perform registrar_movimentacao('editado', 'nota_fiscal', p_id,
    case when p_path is null then 'Anexo tirado da nota fiscal' else 'Anexo na nota fiscal' end
      || coalesce(' ' || v_n.numero, ''),
    jsonb_build_object('client_id', v_n.client_id, 'tipo', p_tipo, 'arquivo', v_nome));
  return case when v_antigo is distinct from p_path then v_antigo end;
end;
$$;
revoke execute on function public.anexar_nota_fiscal(uuid, text, text, text) from public, anon;
grant execute on function public.anexar_nota_fiscal(uuid, text, text, text) to authenticated, service_role;

-- 4. Marcar (ou desmarcar) que a nota foi mandada para a cliente.
create or replace function public.marcar_nota_enviada(p_id uuid, p_enviada boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n notas_fiscais%rowtype;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão.'; end if;
  select * into v_n from notas_fiscais where id = p_id for update;
  if not found then raise exception 'Nota não encontrada.'; end if;
  update notas_fiscais
     set enviada_cliente_em = case when p_enviada then now() end, updated_at = now()
   where id = p_id;
  perform registrar_movimentacao('editado', 'nota_fiscal', p_id,
    case when p_enviada then 'Nota fiscal mandada para a cliente' else 'Nota fiscal desmarcada como mandada' end
      || coalesce(' (' || v_n.numero || ')', ''),
    jsonb_build_object('client_id', v_n.client_id));
end;
$$;
revoke execute on function public.marcar_nota_enviada(uuid, boolean) from public, anon;
grant execute on function public.marcar_nota_enviada(uuid, boolean) to authenticated, service_role;

-- 5. Apagar a nota (registro errado). Devolve os caminhos dos anexos para a
-- tela apagar no Storage.
create or replace function public.excluir_nota_fiscal(p_id uuid)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n notas_fiscais%rowtype;
  v_nome text;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão.'; end if;
  select * into v_n from notas_fiscais where id = p_id;
  if not found then return array[]::text[]; end if;
  delete from notas_fiscais where id = p_id;
  select coalesce(nullif(display_name, ''), name) into v_nome from clients where id = v_n.client_id;
  perform registrar_movimentacao('excluido', 'nota_fiscal', p_id,
    'Nota fiscal apagada' || coalesce(' ' || v_n.numero, '') || ': ' || coalesce(v_nome, 'cliente'),
    to_jsonb(v_n));
  return array_remove(array[v_n.arquivo_path, v_n.xml_path], null);
end;
$$;
revoke execute on function public.excluir_nota_fiscal(uuid) from public, anon;
grant execute on function public.excluir_nota_fiscal(uuid) to authenticated, service_role;

-- 6. Pasta privada "notas-fiscais" no Storage (PDF, foto e XML), módulo
-- financeiro. Mesmo padrão de "comprovantes"; as políticas restritivas gerais
-- já barram quem é só de visualização.
do $notas$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sem Storage do Supabase: pasta de notas fiscais não criada.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('notas-fiscais', 'notas-fiscais', false, 10485760,
          array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/xml', 'text/xml'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "notas_fiscais_ler" on storage.objects;
  drop policy if exists "notas_fiscais_enviar" on storage.objects;
  drop policy if exists "notas_fiscais_apagar" on storage.objects;

  create policy "notas_fiscais_ler" on storage.objects for select to authenticated
    using (bucket_id = 'notas-fiscais' and public.has_module_permission('financeiro'));
  create policy "notas_fiscais_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'notas-fiscais' and public.has_module_permission('financeiro'));
  create policy "notas_fiscais_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'notas-fiscais' and public.has_module_permission('financeiro'));
end
$notas$;
