-- Triagem pelo link faz o primeiro cadastro do paciente (pedido do dono,
-- 30/11/2026): quando a ficha do paciente ainda não tem WhatsApp ou data de
-- nascimento, a página /triagem/<token> pede nome completo, data de nascimento
-- e WhatsApp. Ao assinar, a resposta preenche a ficha (pacientes) só no que
-- está vazio; o nome passa a ser o completo quando ele só completa o que
-- estava escrito (ex.: "Maria" vira "Maria Souza"). Nada que o dono já
-- escreveu é apagado. O que o paciente digitou fica também no link.

-- 1. O link guarda o que o paciente informou.
alter table public.triagens_link add column if not exists nascimento date;
alter table public.triagens_link add column if not exists whatsapp text
  check (whatsapp is null or whatsapp ~ '^[0-9]{10,13}$');

-- 2. A página sabe se precisa pedir o cadastro (ficha sem WhatsApp ou sem nascimento).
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
  v_pac pacientes%rowtype;
  v_clinica text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'motivo', 'invalido'); end if;
  select * into v from triagens_link where token = p_token;
  if v.id is null then return jsonb_build_object('ok', false, 'motivo', 'invalido'); end if;
  if v.respondida_em is not null then return jsonb_build_object('ok', false, 'motivo', 'respondida', 'em', v.respondida_em); end if;
  if v.expira_em < now() then return jsonb_build_object('ok', false, 'motivo', 'vencido'); end if;
  select * into v_plano from planejamentos where id = v.planejamento_id;
  if v_plano.paciente_id is not null then select * into v_pac from pacientes where id = v_plano.paciente_id; end if;
  select coalesce(nullif(btrim(clinic_name), ''), nullif(btrim(display_name), ''), name) into v_clinica
    from clients where id = v_plano.client_id;
  return jsonb_build_object(
    'ok', true,
    -- id e planejamento: só a Edge Function usa (caminho da imagem); não vão para a página.
    'id', v.id,
    'planejamento_id', v.planejamento_id,
    'paciente', coalesce(v_pac.nome, v_plano.paciente, ''),
    'sessao', v.sessao,
    'sessoes', coalesce(nullif(v_plano.estado ->> 'sessoesTotal', '')::int, 1),
    'procedimento', coalesce(v_plano.procedimento, v_plano.estado ->> 'procNome', ''),
    'profissional', coalesce(v_plano.estado ->> 'profissional', ''),
    'data', v_plano.data,
    'clinica', v_clinica,
    -- Primeiro cadastro: pedir nome completo, nascimento e WhatsApp.
    'pede_cadastro', (v_pac.id is null or v_pac.whatsapp is null or v_pac.nascimento is null)
  );
end;
$$;
revoke execute on function public.triagem_link_abrir(text) from public, anon, authenticated;
grant execute on function public.triagem_link_abrir(text) to service_role;

-- 3. Gravar a resposta e completar a ficha do paciente. A versão antiga (5 parâmetros) sai.
drop function if exists public.triagem_link_receber(text, text, jsonb, text, text);
create or replace function public.triagem_link_receber(
  p_token text,
  p_nome text,
  p_triagem jsonb,
  p_imagem text,
  p_aparelho text default null,
  p_nascimento date default null,
  p_whatsapp text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v triagens_link%rowtype;
  v_nome text := nullif(btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
  v_zap text := nullif(regexp_replace(coalesce(p_whatsapp, ''), '\D', '', 'g'), '');
  v_plano planejamentos%rowtype;
  v_pac pacientes%rowtype;
  v_novo_nome text;
  v_mudou text[] := '{}';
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
  if v_zap is not null and v_zap !~ '^[0-9]{10,13}$' then raise exception 'WhatsApp inválido: use DDD e número.'; end if;
  if p_nascimento is not null and (p_nascimento > current_date or p_nascimento < date '1900-01-01') then
    raise exception 'Data de nascimento inválida.';
  end if;

  update triagens_link
     set respondida_em = now(), nome = v_nome, triagem = p_triagem, imagem = p_imagem,
         aparelho = left(nullif(btrim(coalesce(p_aparelho, '')), ''), 300),
         nascimento = p_nascimento, whatsapp = v_zap
   where id = v.id;

  -- Ficha do paciente: só preenche o que está vazio.
  select * into v_plano from planejamentos where id = v.planejamento_id;
  if v_plano.paciente_id is not null then
    select * into v_pac from pacientes where id = v_plano.paciente_id for update;
    if v_pac.id is not null then
      -- Nome: só quando o completo começa pelo que estava escrito e não repete outro paciente da clínica.
      if normalizar_nome_paciente(v_nome) <> normalizar_nome_paciente(v_pac.nome)
         and normalizar_nome_paciente(v_nome) like normalizar_nome_paciente(v_pac.nome) || ' %'
         and not exists (select 1 from pacientes o where o.client_id is not distinct from v_pac.client_id and o.id <> v_pac.id
                          and normalizar_nome_paciente(o.nome) = normalizar_nome_paciente(v_nome)) then
        v_novo_nome := v_nome;
        v_mudou := array_append(v_mudou, 'nome');
      end if;
      if v_pac.whatsapp is null and v_zap is not null then v_mudou := array_append(v_mudou, 'whatsapp'); end if;
      if v_pac.nascimento is null and p_nascimento is not null then v_mudou := array_append(v_mudou, 'nascimento'); end if;
      if array_length(v_mudou, 1) > 0 then
        update pacientes set
          nome = coalesce(v_novo_nome, nome),
          whatsapp = coalesce(whatsapp, v_zap),
          nascimento = coalesce(nascimento, p_nascimento),
          updated_at = now()
         where id = v_pac.id;
        if v_novo_nome is not null then
          update planejamentos set paciente = v_novo_nome, estado = estado || jsonb_build_object('paciente', v_novo_nome)
           where paciente_id = v_pac.id;
        end if;
        perform registrar_movimentacao('editado', 'paciente', v_pac.id,
          format('Ficha de %s completada pelo próprio paciente no link da triagem', coalesce(v_novo_nome, v_pac.nome)),
          jsonb_build_object('campos', to_jsonb(v_mudou), 'planejamento_id', v.planejamento_id));
      end if;
    end if;
  end if;

  perform registrar_movimentacao('editado', 'assinatura_sessao', v.id,
    format('%s respondeu a triagem e assinou o termo da Sessão %s pelo link', v_nome, v.sessao),
    jsonb_build_object('planejamento_id', v.planejamento_id, 'sessao', v.sessao, 'tipo', 'link_triagem', 'situacao', p_triagem ->> 'situacao'));
  return jsonb_build_object('ok', true, 'planejamento_id', v.planejamento_id, 'paciente', coalesce(v_novo_nome, v_plano.paciente), 'sessao', v.sessao);
end;
$$;
revoke execute on function public.triagem_link_receber(text, text, jsonb, text, text, date, text) from public, anon, authenticated;
grant execute on function public.triagem_link_receber(text, text, jsonb, text, text, date, text) to service_role;
