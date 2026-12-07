-- Conversas do WhatsApp, etapa 1 (07/12/2026, pedido do dono).
-- O número da Harmonize vai ser ligado à API de WhatsApp da Telnyx em modo
-- coexistência: o WhatsApp Business do celular continua funcionando e o que
-- o dono manda pelo celular chega aqui como "eco" (message.echo).
--
--   1. wa_conversas: uma por contato (E.164, ou o identificador do WhatsApp
--      quando a pessoa esconde o número), ligada ou não a uma cliente.
--   2. wa_mensagens: cada mensagem recebida, mandada pelo app ou pelo celular.
--      ia_processada_em fica nula: a etapa 2 (IA lendo as conversas) vai
--      processar as mensagens em que ela ainda é nula.
--   3. Funções internas da Edge Function whatsapp-webhook (só service_role):
--      wa_receber_mensagem, wa_midia_baixada, wa_atualizar_status,
--      wa_mudar_mensagem. Não cria lead sozinho: sem cliente com o mesmo
--      WhatsApp, a conversa fica sem cliente e o dono liga na tela.
--   4. Funções da tela (módulo clientes): wa_preparar_envio e
--      wa_registrar_envio (usadas pela Edge Function whatsapp-enviar com o
--      login de quem manda), wa_marcar_lida, wa_ligar_cliente, wa_arquivar.
--   5. Pasta privada "whatsapp" no Storage (fotos, áudios e documentos), com o
--      módulo clientes. Atenção: o plano gratuito do Supabase tem 1 GB de
--      Storage no total (fotos dos pacientes e comprovantes também contam), e
--      o Supabase não faz backup do Storage. Acompanhar o uso.
-- Aditivo: não apaga nem altera dados existentes. Pode rodar de novo.

-- 1. Chave do telefone para achar a cliente: Brasil = DDD + 8 últimos dígitos
--    (o WhatsApp às vezes manda o celular sem o 9). Fora do Brasil, os dígitos.
--    Mesma regra de chaveTelefone em lib/whatsapp-telnyx.ts.
create or replace function public.wa_chave_telefone(p_telefone text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  d text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g');
begin
  if length(d) in (12, 13) and left(d, 2) = '55' then d := substr(d, 3); end if;
  if length(d) in (10, 11) then return left(d, 2) || right(d, 8); end if;
  if length(d) < 8 then return null; end if;
  return d;
end;
$$;
revoke execute on function public.wa_chave_telefone(text) from public, anon;
grant execute on function public.wa_chave_telefone(text) to authenticated, service_role;

-- 2. Tabelas.
create table if not exists public.wa_conversas (
  id uuid primary key default gen_random_uuid(),
  -- Endereço para responder: +E.164 ou o identificador do WhatsApp (BSUID).
  contato text not null unique check (length(contato) between 3 and 64),
  -- Só dígitos; nulo quando a pessoa esconde o número.
  telefone text check (telefone is null or telefone ~ '^[0-9]{8,15}$'),
  chave_telefone text,
  client_id uuid references public.clients(id) on delete set null,
  nome_perfil text check (nome_perfil is null or length(nome_perfil) <= 120),
  ultima_mensagem text check (ultima_mensagem is null or length(ultima_mensagem) <= 300),
  ultima_tipo text,
  ultima_direcao text check (ultima_direcao is null or ultima_direcao in ('entrada', 'saida')),
  ultima_em timestamptz,
  ultima_entrada_em timestamptz,
  nao_lidas integer not null default 0 check (nao_lidas >= 0),
  -- Fim da janela de 24 h (última mensagem da pessoa + 24 h). Fora dela, só modelo aprovado.
  janela_ate timestamptz,
  arquivada boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists wa_conversas_lista_idx on public.wa_conversas (arquivada, ultima_em desc nulls last);
create index if not exists wa_conversas_cliente_idx on public.wa_conversas (client_id);
create index if not exists wa_conversas_chave_idx on public.wa_conversas (chave_telefone);

comment on table public.wa_conversas is
  'Conversas do WhatsApp da Harmonize (Telnyx, coexistência): uma por contato, ligada ou não a uma cliente. Escrita só pelas funções wa_* (webhook com service_role e tela com o módulo clientes).';

create table if not exists public.wa_mensagens (
  id uuid primary key default gen_random_uuid(),
  conversa_id uuid not null references public.wa_conversas(id) on delete cascade,
  telnyx_id text unique,
  wamid text unique,
  direcao text not null check (direcao in ('entrada', 'saida')),
  -- cliente = a pessoa mandou; app = o dono mandou por aqui; celular = o dono
  -- mandou pelo WhatsApp Business do celular (eco); historico = importada.
  origem text not null check (origem in ('cliente', 'app', 'celular', 'historico')),
  tipo text not null check (tipo in ('texto', 'imagem', 'audio', 'documento', 'video', 'figurinha', 'localizacao', 'modelo', 'outro')),
  texto text check (texto is null or length(texto) <= 8000),
  midia_path text check (midia_path is null or length(midia_path) <= 300),
  midia_mime text check (midia_mime is null or length(midia_mime) <= 120),
  midia_nome text check (midia_nome is null or length(midia_nome) <= 200),
  midia_tamanho integer check (midia_tamanho is null or midia_tamanho >= 0),
  -- Por que a mídia não foi guardada (link vencido, arquivo grande...).
  midia_erro text check (midia_erro is null or length(midia_erro) <= 300),
  status text not null default 'enviada' check (status in ('recebida', 'enviada', 'entregue', 'lida', 'falhou')),
  erro text check (erro is null or length(erro) <= 500),
  editada_em timestamptz,
  apagada_em timestamptz,
  enviada_em timestamptz not null default now(),
  created_at timestamptz not null default now(),
  -- Etapa 2: a IA lê as mensagens em que isto é nulo.
  ia_processada_em timestamptz,
  created_by uuid references public.profiles(id) on delete set null
);
create index if not exists wa_mensagens_conversa_idx on public.wa_mensagens (conversa_id, enviada_em desc);
create index if not exists wa_mensagens_ia_idx on public.wa_mensagens (enviada_em) where ia_processada_em is null;

comment on table public.wa_mensagens is
  'Mensagens do WhatsApp da Harmonize: recebidas (cliente), mandadas pelo app (app) ou pelo celular (eco, celular). Mídia na pasta privada whatsapp do Storage. ia_processada_em nula = a etapa 2 (IA) ainda não leu.';

alter table public.wa_conversas enable row level security;
alter table public.wa_mensagens enable row level security;
drop policy if exists wa_conversas_select on public.wa_conversas;
create policy wa_conversas_select on public.wa_conversas for select to authenticated
  using (has_module_permission('clientes'));
drop policy if exists wa_mensagens_select on public.wa_mensagens;
create policy wa_mensagens_select on public.wa_mensagens for select to authenticated
  using (has_module_permission('clientes'));
grant select on public.wa_conversas to authenticated;
grant select on public.wa_mensagens to authenticated;
revoke all on public.wa_conversas from anon;
revoke all on public.wa_mensagens from anon;

drop trigger if exists trg_somente_leitura on public.wa_conversas;
create trigger trg_somente_leitura before insert or update or delete on public.wa_conversas
  for each statement execute function public.bloquear_somente_leitura();
drop trigger if exists trg_somente_leitura on public.wa_mensagens;
create trigger trg_somente_leitura before insert or update or delete on public.wa_mensagens
  for each statement execute function public.bloquear_somente_leitura();

-- 3. Cliente pelo telefone: a chave inteira (DDD + 8 dígitos); senão os
--    8 últimos dígitos, só se uma cliente bater. Fora teste.
create or replace function public.wa_achar_cliente(p_telefone text)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_chave text := wa_chave_telefone(p_telefone);
  v_id uuid;
  v_qtd integer;
begin
  if v_chave is null then return null; end if;
  select id into v_id from clients
   where not is_test and wa_chave_telefone(whatsapp) = v_chave
   order by became_client_at desc nulls last, created_at
   limit 1;
  if v_id is not null then return v_id; end if;
  select count(*), min(id::text)::uuid into v_qtd, v_id from clients
   where not is_test and length(regexp_replace(coalesce(whatsapp, ''), '\D', '', 'g')) >= 8
     and right(regexp_replace(coalesce(whatsapp, ''), '\D', '', 'g'), 8) = right(v_chave, 8);
  if v_qtd = 1 then return v_id; end if;
  return null;
end;
$$;
revoke execute on function public.wa_achar_cliente(text) from public, anon, authenticated;
grant execute on function public.wa_achar_cliente(text) to service_role;

-- Prévia curta da mensagem para a lista (sem emoji como ícone).
create or replace function public.wa_previa(p_tipo text, p_texto text)
returns text
language sql
immutable
set search_path = public
as $$
  select left(
    case
      when nullif(btrim(coalesce(p_texto, '')), '') is not null and p_tipo = 'texto' then btrim(p_texto)
      else (case p_tipo
              when 'imagem' then 'Foto'
              when 'audio' then 'Áudio'
              when 'documento' then 'Documento'
              when 'video' then 'Vídeo'
              when 'figurinha' then 'Figurinha'
              when 'localizacao' then 'Localização'
              when 'modelo' then 'Modelo'
              when 'texto' then 'Mensagem'
              else 'Mensagem' end)
           || coalesce(': ' || nullif(btrim(coalesce(p_texto, '')), ''), '')
    end, 300);
$$;
revoke execute on function public.wa_previa(text, text) from public, anon;
grant execute on function public.wa_previa(text, text) to authenticated, service_role;

-- Atualiza o resumo da conversa depois de uma mensagem nova.
create or replace function public.wa_resumir_conversa(p_conversa uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  m wa_mensagens%rowtype;
begin
  select * into m from wa_mensagens where conversa_id = p_conversa
   order by enviada_em desc, created_at desc limit 1;
  if not found then return; end if;
  update wa_conversas
     set ultima_mensagem = case when m.apagada_em is not null then 'Mensagem apagada' else wa_previa(m.tipo, m.texto) end,
         ultima_tipo = m.tipo,
         ultima_direcao = m.direcao,
         ultima_em = m.enviada_em,
         updated_at = now()
   where id = p_conversa;
end;
$$;
revoke execute on function public.wa_resumir_conversa(uuid) from public, anon, authenticated;
grant execute on function public.wa_resumir_conversa(uuid) to service_role;

-- 4. Webhook: grava uma mensagem (recebida ou eco do celular). Idempotente
--    pelo telnyx_id e pelo wamid: repetir o mesmo evento não duplica.
--    p: direcao, origem, telnyx_id, wamid, contato, telefone, nome_perfil,
--    tipo, texto, midia_mime, midia_nome, midia_tamanho, midia_erro, enviada_em.
create or replace function public.wa_receber_mensagem(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_direcao text := p ->> 'direcao';
  v_origem text := p ->> 'origem';
  v_telnyx text := nullif(btrim(coalesce(p ->> 'telnyx_id', '')), '');
  v_wamid text := nullif(btrim(coalesce(p ->> 'wamid', '')), '');
  v_contato text := nullif(btrim(coalesce(p ->> 'contato', '')), '');
  v_tel text := nullif(regexp_replace(coalesce(p ->> 'telefone', ''), '\D', '', 'g'), '');
  v_nome text := left(nullif(btrim(coalesce(p ->> 'nome_perfil', '')), ''), 120);
  v_tipo text := coalesce(p ->> 'tipo', 'outro');
  v_em timestamptz := coalesce((p ->> 'enviada_em')::timestamptz, now());
  v_conv wa_conversas%rowtype;
  v_existe uuid;
  v_id uuid;
begin
  if v_direcao not in ('entrada', 'saida') then raise exception 'Direção inválida.'; end if;
  if v_origem not in ('cliente', 'app', 'celular', 'historico') then raise exception 'Origem inválida.'; end if;
  if v_tipo not in ('texto', 'imagem', 'audio', 'documento', 'video', 'figurinha', 'localizacao', 'modelo', 'outro') then v_tipo := 'outro'; end if;
  if v_contato is null then raise exception 'Mensagem sem contato.'; end if;
  if v_tel is not null and v_tel !~ '^[0-9]{8,15}$' then v_tel := null; end if;
  -- Hora absurda (relógio errado): fica a de agora.
  if v_em > now() + interval '1 day' or v_em < now() - interval '400 days' then v_em := now(); end if;

  select id into v_existe from wa_mensagens
   where (v_telnyx is not null and telnyx_id = v_telnyx) or (v_wamid is not null and wamid = v_wamid)
   limit 1;
  if v_existe is not null then
    select conversa_id into v_id from wa_mensagens where id = v_existe;
    return jsonb_build_object('id', v_existe, 'conversa_id', v_id, 'nova', false);
  end if;

  -- Mesma pessoa com o número escrito de outro jeito (com ou sem o 9): mesma conversa.
  select * into v_conv from wa_conversas where contato = v_contato;
  if not found and wa_chave_telefone(v_tel) is not null then
    select * into v_conv from wa_conversas where chave_telefone = wa_chave_telefone(v_tel)
     order by created_at limit 1;
  end if;
  if v_conv.id is not null then
    update wa_conversas
       set nome_perfil = coalesce(v_nome, nome_perfil),
           telefone = coalesce(telefone, v_tel),
           chave_telefone = coalesce(chave_telefone, wa_chave_telefone(v_tel))
     where id = v_conv.id
     returning * into v_conv;
  else
    insert into wa_conversas (contato, telefone, chave_telefone, nome_perfil)
    values (v_contato, v_tel, wa_chave_telefone(v_tel), v_nome)
    on conflict (contato) do update
       set nome_perfil = coalesce(excluded.nome_perfil, wa_conversas.nome_perfil)
    returning * into v_conv;
  end if;

  if v_conv.client_id is null and v_conv.telefone is not null then
    update wa_conversas set client_id = wa_achar_cliente(v_conv.telefone)
     where id = v_conv.id
     returning * into v_conv;
  end if;

  insert into wa_mensagens (conversa_id, telnyx_id, wamid, direcao, origem, tipo, texto,
                            midia_mime, midia_nome, midia_tamanho, midia_erro, status, enviada_em)
  values (v_conv.id, v_telnyx, v_wamid, v_direcao, v_origem, v_tipo,
          left(nullif(p ->> 'texto', ''), 8000),
          left(nullif(p ->> 'midia_mime', ''), 120),
          left(nullif(p ->> 'midia_nome', ''), 200),
          nullif(p ->> 'midia_tamanho', '')::integer,
          left(nullif(p ->> 'midia_erro', ''), 300),
          case when v_direcao = 'entrada' then 'recebida' else 'enviada' end,
          v_em)
  returning id into v_id;

  if v_direcao = 'entrada' then
    update wa_conversas
       set nao_lidas = nao_lidas + 1,
           arquivada = false,
           ultima_entrada_em = greatest(coalesce(ultima_entrada_em, v_em), v_em),
           janela_ate = greatest(coalesce(ultima_entrada_em, v_em), v_em) + interval '24 hours'
     where id = v_conv.id;
  elsif v_origem = 'celular' then
    -- Respondeu pelo celular: já leu. O eco não abre nem estende a janela de 24 h.
    update wa_conversas set nao_lidas = 0 where id = v_conv.id;
  end if;
  perform wa_resumir_conversa(v_conv.id);

  return jsonb_build_object('id', v_id, 'conversa_id', v_conv.id, 'nova', true);
end;
$$;
revoke execute on function public.wa_receber_mensagem(jsonb) from public, anon, authenticated;
grant execute on function public.wa_receber_mensagem(jsonb) to service_role;

-- Mídia guardada (ou o motivo de não ter guardado).
create or replace function public.wa_midia_baixada(
  p_mensagem uuid,
  p_path text,
  p_mime text default null,
  p_tamanho integer default null,
  p_erro text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update wa_mensagens
     set midia_path = coalesce(left(p_path, 300), midia_path),
         midia_mime = coalesce(left(p_mime, 120), midia_mime),
         midia_tamanho = coalesce(p_tamanho, midia_tamanho),
         midia_erro = case when p_path is not null then null else left(p_erro, 300) end
   where id = p_mensagem;
end;
$$;
revoke execute on function public.wa_midia_baixada(uuid, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.wa_midia_baixada(uuid, text, text, integer, text) to service_role;

-- Situação de uma mensagem mandada: só anda para frente (enviada, entregue,
-- lida); falhou vale sempre. Mensagem que ainda não existe: devolve falso.
create or replace function public.wa_atualizar_status(p_telnyx_id text, p_status text, p_erro text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_atual text;
  v_ordem constant text[] := array['enviada', 'entregue', 'lida'];
begin
  if p_status not in ('enviada', 'entregue', 'lida', 'falhou') then return false; end if;
  select status into v_atual from wa_mensagens where telnyx_id = p_telnyx_id and direcao = 'saida';
  if not found then return false; end if;
  if p_status = 'falhou' then
    update wa_mensagens set status = 'falhou', erro = left(coalesce(p_erro, 'Não foi entregue.'), 500)
     where telnyx_id = p_telnyx_id;
  elsif v_atual = 'falhou' or coalesce(array_position(v_ordem, p_status), 0) > coalesce(array_position(v_ordem, v_atual), 0) then
    update wa_mensagens set status = p_status, erro = null where telnyx_id = p_telnyx_id;
  end if;
  return true;
end;
$$;
revoke execute on function public.wa_atualizar_status(text, text, text) from public, anon, authenticated;
grant execute on function public.wa_atualizar_status(text, text, text) to service_role;

-- A pessoa editou ou apagou uma mensagem no WhatsApp. O original vem como
-- id da Telnyx ou wamid (opaco).
create or replace function public.wa_mudar_mensagem(p_original text, p_acao text, p_texto text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_conv uuid;
begin
  select id, conversa_id into v_id, v_conv from wa_mensagens
   where telnyx_id = p_original or wamid = p_original limit 1;
  if v_id is null then return false; end if;
  if p_acao = 'editar' then
    update wa_mensagens set texto = left(p_texto, 8000), editada_em = now() where id = v_id;
  elsif p_acao = 'apagar' then
    update wa_mensagens set apagada_em = now() where id = v_id;
  else
    return false;
  end if;
  perform wa_resumir_conversa(v_conv);
  return true;
end;
$$;
revoke execute on function public.wa_mudar_mensagem(text, text, text) from public, anon, authenticated;
grant execute on function public.wa_mudar_mensagem(text, text, text) to service_role;

-- 5. Tela. Antes de mandar: para onde e se a janela de 24 h está aberta.
create or replace function public.wa_preparar_envio(p_conversa uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c wa_conversas%rowtype;
begin
  if not has_module_permission('clientes') or eh_somente_leitura() then raise exception 'Sem permissão.'; end if;
  select * into c from wa_conversas where id = p_conversa;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  return jsonb_build_object('contato', c.contato, 'janela_ate', c.janela_ate,
                            'aberta', c.janela_ate is not null and c.janela_ate > now());
end;
$$;
revoke execute on function public.wa_preparar_envio(uuid) from public, anon;
grant execute on function public.wa_preparar_envio(uuid) to authenticated, service_role;

-- Grava a mensagem que a Telnyx aceitou (chamada pela whatsapp-enviar com o
-- login de quem mandou). Se o eco ou a situação já tiverem chegado, só completa.
create or replace function public.wa_registrar_envio(
  p_conversa uuid,
  p_telnyx_id text,
  p_tipo text,
  p_texto text default null,
  p_midia_path text default null,
  p_midia_mime text default null,
  p_midia_nome text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c wa_conversas%rowtype;
  v_id uuid;
  v_tipo text := case when p_tipo in ('texto', 'imagem', 'audio', 'documento', 'video', 'modelo') then p_tipo else 'outro' end;
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  if nullif(btrim(coalesce(p_telnyx_id, '')), '') is null then raise exception 'Mensagem sem identificador.'; end if;
  select * into c from wa_conversas where id = p_conversa;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  if p_midia_path is not null and p_midia_path !~ '^enviadas/[A-Za-z0-9/_.-]{1,200}$' then
    raise exception 'Arquivo inválido.';
  end if;

  insert into wa_mensagens (conversa_id, telnyx_id, direcao, origem, tipo, texto, midia_path, midia_mime, midia_nome,
                            status, enviada_em, created_by)
  values (p_conversa, p_telnyx_id, 'saida', 'app', v_tipo, left(nullif(p_texto, ''), 8000),
          p_midia_path, left(p_midia_mime, 120), left(p_midia_nome, 200), 'enviada', now(), auth.uid())
  on conflict (telnyx_id) do update
     set origem = 'app', texto = coalesce(wa_mensagens.texto, excluded.texto),
         midia_path = coalesce(wa_mensagens.midia_path, excluded.midia_path),
         created_by = excluded.created_by
  returning id into v_id;

  update wa_conversas set nao_lidas = 0, arquivada = false where id = p_conversa;
  perform wa_resumir_conversa(p_conversa);

  perform registrar_movimentacao('criado', 'conversa_whatsapp', p_conversa,
    'Mensagem de WhatsApp mandada pelo app para ' || coalesce(
      (select coalesce(nullif(display_name, ''), name) from clients where id = c.client_id), c.nome_perfil, c.contato),
    jsonb_build_object('mensagem_id', v_id, 'tipo', v_tipo, 'client_id', c.client_id));
  return v_id;
end;
$$;
revoke execute on function public.wa_registrar_envio(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.wa_registrar_envio(uuid, text, text, text, text, text, text) to authenticated, service_role;

-- Abriu a conversa: zera as não lidas. Sem movimentação (é só leitura).
create or replace function public.wa_marcar_lida(p_conversa uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  update wa_conversas set nao_lidas = 0 where id = p_conversa and nao_lidas > 0;
end;
$$;
revoke execute on function public.wa_marcar_lida(uuid) from public, anon;
grant execute on function public.wa_marcar_lida(uuid) to authenticated, service_role;

-- Liga (ou desliga, com p_client_id nulo) a conversa a uma cliente.
create or replace function public.wa_ligar_cliente(p_conversa uuid, p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c wa_conversas%rowtype;
  v_nome text;
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  select * into c from wa_conversas where id = p_conversa;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  if p_client_id is not null then
    select coalesce(nullif(display_name, ''), name) into v_nome from clients where id = p_client_id;
    if not found then raise exception 'Cliente não encontrada.'; end if;
  end if;
  update wa_conversas set client_id = p_client_id, updated_at = now() where id = p_conversa;
  perform registrar_movimentacao('editado', 'conversa_whatsapp', p_conversa,
    case when p_client_id is null then 'Conversa de WhatsApp ' || coalesce(c.nome_perfil, c.contato) || ' desligada da cliente'
         else 'Conversa de WhatsApp ' || coalesce(c.nome_perfil, c.contato) || ' ligada a ' || v_nome end,
    jsonb_build_object('client_id', p_client_id, 'antes', c.client_id));
end;
$$;
revoke execute on function public.wa_ligar_cliente(uuid, uuid) from public, anon;
grant execute on function public.wa_ligar_cliente(uuid, uuid) to authenticated, service_role;

-- Arquiva ou desarquiva (mensagem nova da pessoa desarquiva sozinha).
create or replace function public.wa_arquivar(p_conversa uuid, p_arquivada boolean default true)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c wa_conversas%rowtype;
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  select * into c from wa_conversas where id = p_conversa;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  update wa_conversas set arquivada = coalesce(p_arquivada, true), updated_at = now() where id = p_conversa;
  perform registrar_movimentacao('editado', 'conversa_whatsapp', p_conversa,
    'Conversa de WhatsApp ' || coalesce(c.nome_perfil, c.contato) || case when coalesce(p_arquivada, true) then ' arquivada' else ' desarquivada' end,
    jsonb_build_object('client_id', c.client_id));
end;
$$;
revoke execute on function public.wa_arquivar(uuid, boolean) from public, anon;
grant execute on function public.wa_arquivar(uuid, boolean) to authenticated, service_role;

-- 6. Pasta privada "whatsapp" no Storage (mídia recebida em recebidas/ pela
--    Edge Function, mídia mandada pelo app em enviadas/), com o módulo
--    clientes. Mesmo padrão de "comprovantes". 20 MB por arquivo.
do $whatsapp$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sem Storage do Supabase: pasta whatsapp não criada.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('whatsapp', 'whatsapp', false, 20971520, null)
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "whatsapp_ler" on storage.objects;
  drop policy if exists "whatsapp_enviar" on storage.objects;
  drop policy if exists "whatsapp_apagar" on storage.objects;

  create policy "whatsapp_ler" on storage.objects for select to authenticated
    using (bucket_id = 'whatsapp' and public.has_module_permission('clientes'));
  create policy "whatsapp_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'whatsapp' and name like 'enviadas/%' and public.has_module_permission('clientes'));
  create policy "whatsapp_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'whatsapp' and name like 'enviadas/%' and public.has_module_permission('clientes'));
end
$whatsapp$;
