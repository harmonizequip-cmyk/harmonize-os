-- 03/12/2026, pedido do dono: a cliente que atende em mais de uma cidade (ex.: Vitória de
-- Santo Antão e Santa Cruz do Capibaribe) informa os outros endereços no formulário; ficam
-- na ficha, e cada reserva guarda em qual deles vai ser. Regras em lib/enderecos-cliente.ts.
-- Não altera dado existente.

-- 1. Colunas
alter table public.clients
  add column if not exists enderecos_extras jsonb not null default '[]'::jsonb;
alter table public.clients drop constraint if exists clients_enderecos_extras_lista;
alter table public.clients add constraint clients_enderecos_extras_lista
  check (jsonb_typeof(enderecos_extras) = 'array' and jsonb_array_length(enderecos_extras) <= 3);
comment on column public.clients.enderecos_extras is
  'Outros endereços onde a cliente atende: lista de {endereco, cidade, uf} (até 3; o principal continua em address/city/state). Gatilho trg_clients_enderecos_extras limpa e junta as cidades em cidades_extras. Regras em lib/enderecos-cliente.ts.';

alter table public.calendar_events
  add column if not exists local_atendimento jsonb;
alter table public.calendar_events drop constraint if exists calendar_events_local_atendimento_objeto;
alter table public.calendar_events add constraint calendar_events_local_atendimento_objeto
  check (local_atendimento is null or (jsonb_typeof(local_atendimento) = 'object' and nullif(btrim(local_atendimento ->> 'cidade'), '') is not null));
comment on column public.calendar_events.local_atendimento is
  'Onde vai ser o atendimento quando a cliente atende em mais de um endereço: retrato {endereco, cidade, uf}. Nulo = endereço principal do cadastro.';

-- 2. Gatilho que limpa a lista e completa as cidades extras
-- Limpa a lista (maiúsculas, sem vazios nem repetidos, no máximo 3, sem o endereço principal)
-- e junta as cidades em cidades_extras, que o Encaixe e as Melhores datas já leem.
create or replace function public.clients_enderecos_extras()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_item jsonb;
  v_lista jsonb := '[]'::jsonb;
  v_cid text;
  v_end text;
  v_uf text;
begin
  for v_item in select value from jsonb_array_elements(case when jsonb_typeof(new.enderecos_extras) = 'array' then new.enderecos_extras else '[]'::jsonb end) loop
    continue when jsonb_typeof(v_item) <> 'object';
    v_cid := upper(left(nullif(btrim(regexp_replace(coalesce(v_item ->> 'cidade', ''), '\s+', ' ', 'g')), ''), 80));
    continue when v_cid is null;
    v_end := upper(left(nullif(btrim(regexp_replace(coalesce(v_item ->> 'endereco', ''), '\s+', ' ', 'g')), ''), 200));
    v_uf := upper(left(nullif(btrim(v_item ->> 'uf'), ''), 2));
    -- Igual ao principal ou a um que já entrou: fica de fora.
    continue when normalizar_cidade(v_cid) = normalizar_cidade(new.city)
      and regexp_replace(upper(coalesce(v_end, '')), '\W', '', 'g') = regexp_replace(upper(coalesce(new.address, '')), '\W', '', 'g');
    continue when exists (select 1 from jsonb_array_elements(v_lista) x
      where normalizar_cidade(x ->> 'cidade') = normalizar_cidade(v_cid)
        and regexp_replace(upper(coalesce(x ->> 'endereco', '')), '\W', '', 'g') = regexp_replace(coalesce(v_end, ''), '\W', '', 'g'));
    exit when jsonb_array_length(v_lista) >= 3;
    v_lista := v_lista || jsonb_build_array(jsonb_build_object('endereco', v_end, 'cidade', v_cid, 'uf', v_uf));
    if normalizar_cidade(v_cid) <> normalizar_cidade(coalesce(new.city, ''))
       and not exists (select 1 from unnest(coalesce(new.cidades_extras, '{}')) c where normalizar_cidade(c) = normalizar_cidade(v_cid)) then
      new.cidades_extras := coalesce(new.cidades_extras, '{}') || v_cid;
    end if;
  end loop;
  new.enderecos_extras := v_lista;
  return new;
end;
$$;
revoke execute on function public.clients_enderecos_extras() from public, anon, authenticated;

drop trigger if exists trg_clients_enderecos_extras on public.clients;
create trigger trg_clients_enderecos_extras
  before insert or update of enderecos_extras, city, address on public.clients
  for each row execute function public.clients_enderecos_extras();

-- 3. Formulário do app: abre já com os endereços e grava os novos
create or replace function public.convite_cadastro_abrir(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case
    when cv.id is null then jsonb_build_object('valido', false, 'motivo', 'Link inválido.')
    when cv.preenchido_em is not null then jsonb_build_object('valido', false, 'motivo', 'Este cadastro já foi enviado. Fale com a Harmonize se precisar mudar algo.')
    when cv.expira_em <= now() and cv.indicador_id is not null then jsonb_build_object('valido', false, 'motivo', 'O prazo de 7 dias para garantir o desconto da indicação acabou. Fale com a Harmonize.')
    when cv.expira_em <= now() then jsonb_build_object('valido', false, 'motivo', 'Este link venceu. Peça um novo para a Harmonize.')
    else jsonb_build_object('valido', true,
           'tratamento', c.treatment, 'nome_exibicao', c.display_name, 'whatsapp', c.whatsapp, 'email', c.email,
           -- O resto da ficha, para o formulário já vir preenchido (02/11/2026).
           'nome_completo', c.name, 'documento', c.document, 'clinica', c.clinic_name,
           'endereco', c.address, 'cidade', c.city, 'uf', c.state,
           -- Profissão e especialidade (03/12/2026).
           'profissao', c.profissao, 'especialidade', c.especialidade,
           -- Outros endereços de atendimento (03/12/2026).
           'enderecos_extras', coalesce(c.enderecos_extras, '[]'::jsonb),
           -- Link de indicação de uma cliente (programa de indicação, 02/11/2026).
           'indicacao', cv.indicador_id is not null,
           'indicador_nome', nome_curto_cliente(cv.indicador_id),
           'expira_em', cv.expira_em)
  end
  from (select 1) x
  left join convites_cadastro cv on cv.token = p_token
  left join clients c on c.id = cv.client_id;
$$;

revoke execute on function public.convite_cadastro_abrir(text) from public, anon, authenticated;
grant execute on function public.convite_cadastro_abrir(text) to service_role;

create or replace function public.convite_cadastro_receber(p_token text, p_dados jsonb, p_email_login text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cv convites_cadastro%rowtype;
  v_nome text := upper(nullif(btrim(p_dados ->> 'nome_completo'), ''));
  v_trat text := nullif(btrim(p_dados ->> 'tratamento'), '');
  v_exib text := nullif(btrim(p_dados ->> 'nome_exibicao'), '');
  v_whats text := regexp_replace(coalesce(p_dados ->> 'whatsapp', ''), '\D', '', 'g');
  v_email text := lower(nullif(btrim(p_dados ->> 'email'), ''));
  v_doc text := nullif(btrim(p_dados ->> 'documento'), '');
  v_clinica text := upper(nullif(btrim(p_dados ->> 'clinica'), ''));
  v_end text := upper(nullif(btrim(p_dados ->> 'endereco'), ''));
  v_cidade text := upper(nullif(btrim(p_dados ->> 'cidade'), ''));
  v_uf text := upper(nullif(btrim(p_dados ->> 'uf'), ''));
  -- Profissão (código da lista fixa) e especialidade (texto livre), 03/12/2026.
  v_prof text := lower(nullif(btrim(p_dados ->> 'profissao'), ''));
  v_esp text := left(nullif(btrim(p_dados ->> 'especialidade'), ''), 80);
  -- Outros endereços de atendimento (lista; o gatilho de clients limpa e completa as cidades extras).
  v_extras jsonb := case when jsonb_typeof(p_dados -> 'enderecos_extras') = 'array' then p_dados -> 'enderecos_extras' else '[]'::jsonb end;
  -- Como conheceu a Harmonize (código da lista de origens) e, se foi indicação, quem indicou.
  v_origem text := lower(nullif(btrim(p_dados ->> 'como_conheceu'), ''));
  v_origem_rotulo text := left(nullif(btrim(p_dados ->> 'como_conheceu_rotulo'), ''), 40);
  v_indicou text := left(nullif(btrim(p_dados ->> 'indicado_por'), ''), 120);
  v_indicou_id uuid;
  v_nota text;
  v_indicador uuid;
  v_qtd_ind int;
  v_client uuid;
  v_antes jsonb;
  v_novo boolean := false;
  v_qtd int;
begin
  select * into v_cv from convites_cadastro where token = p_token for update;
  if v_cv.id is null then raise exception 'Link inválido.'; end if;
  if v_cv.preenchido_em is not null then raise exception 'Este cadastro já foi enviado.'; end if;
  if v_cv.expira_em <= now() then raise exception 'Este link venceu.'; end if;
  if v_nome is null or length(v_whats) < 10 or v_email is null then
    raise exception 'Preencha nome completo, WhatsApp com DDD e e-mail.';
  end if;
  if v_trat is not null and v_trat not in ('Dr.', 'Dra.') then v_trat := null; end if;
  if v_prof is not null and v_prof not in ('biomedica','dentista','medica','esteticista','fisioterapeuta','enfermeira','farmaceutica','outra') then
    v_prof := null;
  end if;
  if v_prof is null or v_prof not in ('medica','dentista','outra') then v_esp := null; end if;
  if v_origem is not null and v_origem !~ '^[a-z0-9_]{1,40}$' then v_origem := null; v_origem_rotulo := null; end if;
  if v_origem is distinct from 'indicacao' then v_indicou := null; end if;

  -- Quem é: a cliente do link; senão, o mesmo WhatsApp (11 ou 10 dígitos finais; 8 se só um bater).
  v_indicador := v_cv.indicador_id;
  -- Pelo link de indicação, a origem é sempre "indicacao" e quem indicou é a dona do link.
  if v_indicador is not null then
    v_origem := 'indicacao';
    v_origem_rotulo := coalesce(v_origem_rotulo, 'Indicação');
    v_indicou := null;
  end if;

  v_client := v_cv.client_id;
  if v_client is null then
    select id into v_client from clients
     where not is_test and right(regexp_replace(coalesce(whatsapp, ''), '\D', '', 'g'), 10) = right(v_whats, 10)
     order by became_client_at desc nulls last, created_at limit 1;
  end if;
  if v_client is null then
    select count(*), min(id::text)::uuid into v_qtd, v_client from clients
     where not is_test and length(regexp_replace(coalesce(whatsapp, ''), '\D', '', 'g')) >= 8
       and right(regexp_replace(coalesce(whatsapp, ''), '\D', '', 'g'), 8) = right(v_whats, 8);
    if v_qtd <> 1 then v_client := null; end if;
  end if;

  if v_client is not null then
    select jsonb_build_object('name', name, 'treatment', treatment, 'display_name', display_name, 'whatsapp', whatsapp,
                              'email', email, 'document', document, 'clinic_name', clinic_name, 'address', address,
                              'city', city, 'state', state, 'profissao', profissao, 'especialidade', especialidade,
                              'enderecos_extras', enderecos_extras)
      into v_antes from clients where id = v_client;
    update clients set
      name = v_nome,
      treatment = coalesce(v_trat, treatment),
      display_name = coalesce(v_exib, display_name),
      whatsapp = v_whats,
      email = v_email,
      document = coalesce(v_doc, document),
      clinic_name = coalesce(v_clinica, clinic_name),
      address = coalesce(v_end, address),
      city = coalesce(v_cidade, city),
      state = coalesce(v_uf, state),
      profissao = coalesce(v_prof, profissao),
      especialidade = case when v_prof is null then especialidade else v_esp end,
      -- O que ela mandou soma aos que já existiam (o gatilho tira os repetidos).
      enderecos_extras = case when jsonb_array_length(v_extras) = 0 then enderecos_extras
                              else coalesce(enderecos_extras, '[]'::jsonb) || v_extras end,
      -- A resposta dela vale quando a ficha ainda não tinha origem (ou só "formulário").
      origem = case when origem is null or origem = 'formulario' then coalesce(v_origem, origem) else origem end
    where id = v_client;
  else
    v_novo := true;
    insert into clients (name, treatment, display_name, whatsapp, email, document, clinic_name, address, city, state, profissao, especialidade, enderecos_extras, origem, stage)
    values (v_nome, v_trat, v_exib, v_whats, v_email, v_doc, v_clinica, v_end, v_cidade, v_uf, v_prof, v_esp, v_extras, coalesce(v_origem, 'formulario'), 'lead')
    returning id into v_client;
  end if;

  -- Link de indicação: amarra direto em quem indicou (o gatilho cria o desconto da indicada).
  if v_indicador is not null and v_indicador <> v_client then
    update clients set indicado_por = v_indicador, indicacao_nome = null
     where id = v_client and indicado_por is null;
  end if;
  -- Quem indicou, digitado no formulário: liga à ficha só quando um único cadastro tem
  -- exatamente esse nome; senão (nenhum ou mais de um) guarda o nome para o dono ligar.
  if v_indicou is not null then
    select count(*), min(id::text)::uuid into v_qtd_ind, v_indicou_id from clients
     where not is_test and id <> v_client
       and (normalizar_nome_paciente(name) = normalizar_nome_paciente(v_indicou)
            or normalizar_nome_paciente(display_name) = normalizar_nome_paciente(v_indicou));
    if v_qtd_ind = 1 then
      update clients set indicado_por = v_indicou_id, indicacao_nome = null where id = v_client and indicado_por is null;
    else
      update clients set indicacao_nome = v_indicou where id = v_client and indicado_por is null;
    end if;
  end if;
  if v_origem is not null then
    v_nota := case when v_indicador is not null
      then 'Pelo link de indicação de ' || coalesce(nome_curto_cliente(v_indicador), 'uma cliente') || ' (10% de desconto na primeira locação).'
      else 'Pelo formulário: conheceu a Harmonize por '
        || case when v_indicou is not null then 'indicação de ' || v_indicou
                else coalesce(v_origem_rotulo, v_origem) end || '.' end;
    insert into cliente_anotacoes (client_id, texto, origem) values (v_client, v_nota, 'formulario');
  end if;

  update convites_cadastro set
    preenchido_em = now(), dados = p_dados, antes = v_antes, resultado_client_id = v_client,
    cadastro_novo = v_novo, email_login = lower(nullif(btrim(p_email_login), ''))
  where id = v_cv.id;

  perform registrar_movimentacao(case when v_novo then 'criado' else 'editado' end, 'cliente', v_client,
    'Cadastro preenchido pela cliente (formulário do Planejador)',
    jsonb_build_object('antes', v_antes, 'depois', p_dados - 'senha', 'convite_id', v_cv.id));

  return jsonb_build_object('client_id', v_client, 'nome', coalesce(v_exib, v_nome), 'tratamento', v_trat, 'novo', v_novo,
    'como_conheceu', coalesce(v_origem_rotulo, v_origem), 'indicado_por', v_indicou);
end;
$$;

revoke execute on function public.convite_cadastro_receber(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.convite_cadastro_receber(text, jsonb, text) to service_role;
