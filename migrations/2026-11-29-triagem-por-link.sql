-- Triagem e termo pelo link (pedido do dono, 29/11/2026): antes do
-- procedimento, o dono (ou a cliente do portal) manda ao paciente um link
-- /triagem/<token> pelo WhatsApp. O paciente responde a triagem, lê o termo,
-- marca "Li e concordo" e assina com o dedo no celular dele. A página fala com
-- a Edge Function "triagem-paciente" (sem login), que confere o token, sobe a
-- imagem da assinatura para a pasta "assinaturas" (t/<planejamento>/<id>.png)
-- e chama triagem_link_receber. No "Colher assinaturas", a triagem e o termo
-- já vêm preenchidos com o que o paciente respondeu.

-- 1. Tabela dos links (um por planejamento e sessão; o aberto é reaproveitado).
create table if not exists public.triagens_link (
  id uuid primary key default gen_random_uuid(),
  token text not null unique check (token ~ '^[0-9a-f]{64}$'),
  planejamento_id uuid not null references public.planejamentos(id) on delete cascade,
  sessao int not null check (sessao between 1 and 50),
  criado_por uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  expira_em timestamptz not null default (now() + interval '7 days'),
  respondida_em timestamptz,
  nome text check (nome is null or (btrim(nome) <> '' and length(nome) <= 120)),
  triagem jsonb check (triagem is null or jsonb_typeof(triagem) = 'object'),
  imagem text check (imagem is null or imagem ~ '^t/[0-9a-f-]{36}/[0-9a-f-]{36}\.png$'),
  aparelho text check (aparelho is null or length(aparelho) <= 300)
);
create index if not exists triagens_link_planejamento on public.triagens_link (planejamento_id, sessao);
alter table public.triagens_link enable row level security;
drop policy if exists "triagens_link_select" on public.triagens_link;
create policy "triagens_link_select" on public.triagens_link for select
  using (public.pode_assinar_planejamento(planejamento_id));
revoke all on public.triagens_link from anon;
grant select on public.triagens_link to authenticated;
drop trigger if exists trg_somente_leitura on public.triagens_link;
create trigger trg_somente_leitura before insert or update or delete on public.triagens_link
  for each statement execute function public.bloquear_somente_leitura();
comment on table public.triagens_link is
  'Links de triagem e termo que o paciente responde e assina sozinho em /triagem/<token> antes do procedimento (Edge Function triagem-paciente).';

-- 2. A pasta "assinaturas" aceita também t/<planejamento>/<id>.png (assinatura do link).
create or replace function public.planejamento_do_caminho_assinatura(p_nome text)
returns uuid
language plpgsql
immutable
set search_path = public
as $$
begin
  if split_part(coalesce(p_nome, ''), '/', 1) not in ('s', 't') then return null; end if;
  return split_part(p_nome, '/', 2)::uuid;
exception when others then
  return null;
end;
$$;
revoke execute on function public.planejamento_do_caminho_assinatura(text) from public, anon;
grant execute on function public.planejamento_do_caminho_assinatura(text) to authenticated, service_role;

-- 3. Criar (ou reaproveitar) o link de uma sessão. Devolve o token.
create or replace function public.criar_link_triagem(p_planejamento_id uuid, p_sessao int)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plano planejamentos%rowtype;
  v_max int;
  v_token text;
  v_id uuid;
begin
  if not pode_assinar_planejamento(p_planejamento_id) then
    raise exception 'Sem permissão para este planejamento.';
  end if;
  select * into v_plano from planejamentos where id = p_planejamento_id;
  if v_plano.id is null then raise exception 'Planejamento não encontrado.'; end if;
  begin
    v_max := greatest(coalesce(nullif(v_plano.estado ->> 'sessoesTotal', '')::int, 1),
                      coalesce(nullif(v_plano.estado ->> 'sessaoAtual', '')::int, 1), 1);
  exception when others then v_max := 1;
  end;
  if p_sessao is null or p_sessao < 1 or p_sessao > least(v_max, 50) then
    raise exception 'Sessão inválida.';
  end if;
  select token into v_token from triagens_link
   where planejamento_id = p_planejamento_id and sessao = p_sessao
     and respondida_em is null and expira_em > now() + interval '1 day'
   order by created_at desc limit 1;
  if v_token is not null then return v_token; end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into triagens_link (token, planejamento_id, sessao) values (v_token, p_planejamento_id, p_sessao)
  returning id into v_id;
  perform registrar_movimentacao('criado', 'assinatura_sessao', v_id,
    format('Link de triagem e termo da Sessão %s para %s', p_sessao, coalesce(nullif(v_plano.paciente, ''), 'o paciente')),
    jsonb_build_object('planejamento_id', p_planejamento_id, 'sessao', p_sessao, 'tipo', 'link_triagem'));
  return v_token;
end;
$$;
revoke execute on function public.criar_link_triagem(uuid, int) from public, anon;
grant execute on function public.criar_link_triagem(uuid, int) to authenticated, service_role;

-- 4. Apagar um link (ou a resposta dele). Devolve o caminho da imagem para a tela apagar o arquivo.
create or replace function public.excluir_link_triagem(p_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v triagens_link%rowtype;
begin
  select * into v from triagens_link where id = p_id;
  if v.id is null then raise exception 'Link não encontrado.'; end if;
  if not pode_assinar_planejamento(v.planejamento_id) then
    raise exception 'Sem permissão para este planejamento.';
  end if;
  delete from triagens_link where id = p_id;
  perform registrar_movimentacao('excluido', 'assinatura_sessao', v.id,
    format('Triagem e termo da Sessão %s%s apagados', v.sessao, case when v.nome is not null then ' (' || v.nome || ')' else '' end),
    jsonb_build_object('planejamento_id', v.planejamento_id, 'sessao', v.sessao, 'tipo', 'link_triagem', 'respondida', v.respondida_em is not null));
  return v.imagem;
end;
$$;
revoke execute on function public.excluir_link_triagem(uuid) from public, anon;
grant execute on function public.excluir_link_triagem(uuid) to authenticated, service_role;

-- 5. O que a página do paciente mostra (só a Edge Function, com service_role).
create or replace function public.triagem_link_abrir(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v triagens_link%rowtype;
  v_plano planejamentos%rowtype;
  v_clinica text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'motivo', 'invalido'); end if;
  select * into v from triagens_link where token = p_token;
  if v.id is null then return jsonb_build_object('ok', false, 'motivo', 'invalido'); end if;
  if v.respondida_em is not null then return jsonb_build_object('ok', false, 'motivo', 'respondida', 'em', v.respondida_em); end if;
  if v.expira_em < now() then return jsonb_build_object('ok', false, 'motivo', 'vencido'); end if;
  select * into v_plano from planejamentos where id = v.planejamento_id;
  select coalesce(nullif(btrim(clinic_name), ''), nullif(btrim(display_name), ''), name) into v_clinica
    from clients where id = v_plano.client_id;
  return jsonb_build_object(
    'ok', true,
    -- id e planejamento: só a Edge Function usa (caminho da imagem); não vão para a página.
    'id', v.id,
    'planejamento_id', v.planejamento_id,
    'paciente', coalesce(v_plano.paciente, ''),
    'sessao', v.sessao,
    'sessoes', coalesce(nullif(v_plano.estado ->> 'sessoesTotal', '')::int, 1),
    'procedimento', coalesce(v_plano.procedimento, v_plano.estado ->> 'procNome', ''),
    'profissional', coalesce(v_plano.estado ->> 'profissional', ''),
    'data', v_plano.data,
    'clinica', v_clinica
  );
end;
$$;
revoke execute on function public.triagem_link_abrir(text) from public, anon, authenticated;
grant execute on function public.triagem_link_abrir(text) to service_role;

-- 6. Gravar a resposta do paciente (só a Edge Function, com service_role). Uso único.
create or replace function public.triagem_link_receber(p_token text, p_nome text, p_triagem jsonb, p_imagem text, p_aparelho text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v triagens_link%rowtype;
  v_nome text := nullif(btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
  v_paciente text;
begin
  select * into v from triagens_link where token = p_token for update;
  if v.id is null then raise exception 'Link inválido.'; end if;
  if v.respondida_em is not null then raise exception 'Este link já foi respondido.'; end if;
  if v.expira_em < now() then raise exception 'Este link venceu. Peça um novo.'; end if;
  if v_nome is null or length(v_nome) > 120 then raise exception 'Escreva o seu nome.'; end if;
  if p_triagem is null or jsonb_typeof(p_triagem) <> 'object' or pg_column_size(p_triagem) > 30000 then
    raise exception 'Triagem inválida.';
  end if;
  if coalesce(p_triagem -> 'termo' ->> 'aceito', 'false') <> 'true' then
    raise exception 'Falta marcar "Li e concordo" no termo.';
  end if;
  if p_imagem is null or p_imagem <> ('t/' || v.planejamento_id::text || '/' || v.id::text || '.png') then
    raise exception 'Assinatura inválida.';
  end if;
  update triagens_link
     set respondida_em = now(), nome = v_nome, triagem = p_triagem, imagem = p_imagem,
         aparelho = left(nullif(btrim(coalesce(p_aparelho, '')), ''), 300)
   where id = v.id;
  select paciente into v_paciente from planejamentos where id = v.planejamento_id;
  perform registrar_movimentacao('editado', 'assinatura_sessao', v.id,
    format('%s respondeu a triagem e assinou o termo da Sessão %s pelo link', v_nome, v.sessao),
    jsonb_build_object('planejamento_id', v.planejamento_id, 'sessao', v.sessao, 'tipo', 'link_triagem', 'situacao', p_triagem ->> 'situacao'));
  return jsonb_build_object('ok', true, 'planejamento_id', v.planejamento_id, 'paciente', v_paciente, 'sessao', v.sessao);
end;
$$;
revoke execute on function public.triagem_link_receber(text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.triagem_link_receber(text, text, jsonb, text, text) to service_role;
