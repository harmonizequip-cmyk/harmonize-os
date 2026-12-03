-- 03/12/2026, pedido do dono: profissão da cliente (biomédica, dentista, médica...) e
-- especialidade, no formulário do app (/cadastro/<token>), na ficha e no portal
-- (quem já tem cadastro completa ao entrar). Rótulos e regras em lib/profissao.ts.

-- 1. Colunas
alter table public.clients
  add column if not exists profissao text,
  add column if not exists especialidade text;
alter table public.clients drop constraint if exists clients_profissao_valida;
alter table public.clients add constraint clients_profissao_valida
  check (profissao is null or profissao in ('biomedica','dentista','medica','esteticista','fisioterapeuta','enfermeira','farmaceutica','outra'));
alter table public.clients drop constraint if exists clients_especialidade_tamanho;
alter table public.clients add constraint clients_especialidade_tamanho
  check (especialidade is null or char_length(especialidade) <= 80);
comment on column public.clients.profissao is
  'Profissão da cliente (código: biomedica, dentista, medica, esteticista, fisioterapeuta, enfermeira, farmaceutica, outra). Rótulos em lib/profissao.ts.';
comment on column public.clients.especialidade is
  'Especialidade (médica ou dentista) ou o nome da profissão quando profissao = outra. Até 80 caracteres.';

-- 2. Texto livre para código
-- Profissão escrita à mão para o código (igual a profissaoDoTexto em lib/profissao.ts).
create or replace function public.profissao_do_texto(p_texto text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when t = '' then null
    when t like '%biom%' then 'biomedica'
    when t like '%dentist%' or t like '%odont%' then 'dentista'
    when t like '%fisio%' then 'fisioterapeuta'
    when t like '%enferm%' then 'enfermeira'
    when t like '%farmac%' then 'farmaceutica'
    when t like '%estet%' then 'esteticista'
    when t like '%medic%' or t like '%dermato%' or t like '%plastic%' then 'medica'
    else 'outra' end
  from (select lower(btrim(translate(coalesce(p_texto, ''),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
    'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'))) as t) x;
$$;
revoke execute on function public.profissao_do_texto(text) from public, anon;
grant execute on function public.profissao_do_texto(text) to authenticated, service_role;

-- 3. Formulário do app: abre já com a profissão e grava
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
                              'city', city, 'state', state, 'profissao', profissao, 'especialidade', especialidade)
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
      -- A resposta dela vale quando a ficha ainda não tinha origem (ou só "formulário").
      origem = case when origem is null or origem = 'formulario' then coalesce(v_origem, origem) else origem end
    where id = v_client;
  else
    v_novo := true;
    insert into clients (name, treatment, display_name, whatsapp, email, document, clinic_name, address, city, state, profissao, especialidade, origem, stage)
    values (v_nome, v_trat, v_exib, v_whats, v_email, v_doc, v_clinica, v_end, v_cidade, v_uf, v_prof, v_esp, coalesce(v_origem, 'formulario'), 'lead')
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

-- 4. Formulário Google (Cadastros recebidos)
create or replace function public.confirmar_cadastro_recebido(p_id uuid, p_client_id uuid, p_campos jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cad cadastros_recebidos%rowtype;
  v_cliente uuid := p_client_id;
  v_c jsonb := coalesce(p_campos, '{}'::jsonb);
  v_nota text := nullif(btrim(v_c ->> 'notes_add'), '');
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para cadastrar clientes.';
  end if;

  select * into v_cad from cadastros_recebidos where id = p_id for update;
  if not found then raise exception 'Cadastro não encontrado.'; end if;
  if v_cad.status <> 'pendente' then raise exception 'Este cadastro já foi resolvido.'; end if;

  if v_cliente is null then
    if nullif(btrim(v_c ->> 'name'), '') is null then
      raise exception 'Informe o nome.';
    end if;
    insert into clients (name, treatment, display_name, whatsapp, email, clinic_name, city, state, notes, origem, stage, created_by)
    values (
      upper(btrim(v_c ->> 'name')),
      nullif(v_c ->> 'treatment', ''),
      nullif(btrim(v_c ->> 'display_name'), ''),
      nullif(btrim(v_c ->> 'whatsapp'), ''),
      nullif(lower(btrim(v_c ->> 'email')), ''),
      nullif(upper(btrim(v_c ->> 'clinic_name')), ''),
      nullif(upper(btrim(v_c ->> 'city')), ''),
      nullif(upper(btrim(v_c ->> 'state')), ''),
      v_nota,
      'formulario',
      'lead',
      auth.uid()
    )
    returning id into v_cliente;
    perform registrar_movimentacao('criado', 'cliente', v_cliente,
      'Lead criado pelo formulário de cadastro: ' || upper(btrim(v_c ->> 'name')), jsonb_build_object('cadastro_id', p_id));
  else
    if not exists (select 1 from clients where id = v_cliente) then
      raise exception 'Cliente não encontrado.';
    end if;
    update clients set
      name         = case when v_c ? 'name' and nullif(btrim(v_c ->> 'name'), '') is not null then upper(btrim(v_c ->> 'name')) else name end,
      treatment    = case when v_c ? 'treatment' then nullif(v_c ->> 'treatment', '') else treatment end,
      display_name = case when v_c ? 'display_name' then nullif(btrim(v_c ->> 'display_name'), '') else display_name end,
      whatsapp     = case when v_c ? 'whatsapp' then nullif(btrim(v_c ->> 'whatsapp'), '') else whatsapp end,
      email        = case when v_c ? 'email' then nullif(lower(btrim(v_c ->> 'email')), '') else email end,
      clinic_name  = case when v_c ? 'clinic_name' then nullif(upper(btrim(v_c ->> 'clinic_name')), '') else clinic_name end,
      city         = case when v_c ? 'city' then nullif(upper(btrim(v_c ->> 'city')), '') else city end,
      state        = case when v_c ? 'state' then nullif(upper(btrim(v_c ->> 'state')), '') else state end,
      notes        = case when v_nota is null then notes
                          when nullif(btrim(notes), '') is null then v_nota
                          else notes || E'\n' || v_nota end
    where id = v_cliente;
    perform registrar_movimentacao('editado', 'cliente', v_cliente,
      'Dados atualizados pelo formulário de cadastro', jsonb_build_object('cadastro_id', p_id, 'campos', v_c));
  end if;

  -- Profissão escrita no formulário Google vira o código da lista, só se a ficha está sem (03/12/2026).
  update clients set profissao = profissao_do_texto(v_cad.profissao)
   where id = v_cliente and profissao is null and profissao_do_texto(v_cad.profissao) is not null;

  update cadastros_recebidos
     set status = 'importado', client_id = v_cliente, resolvido_em = now(), resolvido_por = auth.uid()
   where id = p_id;
  return v_cliente;
end;
$$;

revoke execute on function public.confirmar_cadastro_recebido(uuid, uuid, jsonb) from public, anon;
grant execute on function public.confirmar_cadastro_recebido(uuid, uuid, jsonb) to authenticated, service_role;

-- 5. Portal
-- Portal: a cliente vê e atualiza a própria profissão (cartão "Complete seu cadastro").
create or replace function public.meu_cadastro()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('profissao', c.profissao, 'especialidade', c.especialidade)
    from clients c
   where c.id = public.cliente_do_usuario();
$$;
revoke execute on function public.meu_cadastro() from public, anon;
grant execute on function public.meu_cadastro() to authenticated, service_role;

create or replace function public.atualizar_meu_cadastro(p_profissao text, p_especialidade text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client uuid := public.cliente_do_usuario();
  v_prof text := lower(nullif(btrim(p_profissao), ''));
  v_esp text := left(nullif(btrim(p_especialidade), ''), 80);
  v_antes jsonb;
begin
  if v_client is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  if v_prof is null or v_prof not in ('biomedica','dentista','medica','esteticista','fisioterapeuta','enfermeira','farmaceutica','outra') then
    raise exception 'Escolha a sua profissão.';
  end if;
  if v_prof not in ('medica','dentista','outra') then v_esp := null; end if;
  if v_prof = 'outra' and v_esp is null then raise exception 'Escreva qual é a sua profissão.'; end if;
  select jsonb_build_object('profissao', profissao, 'especialidade', especialidade) into v_antes from clients where id = v_client;
  update clients set profissao = v_prof, especialidade = v_esp where id = v_client;
  perform registrar_movimentacao('editado', 'cliente', v_client, 'Profissão atualizada pela cliente (portal)',
    jsonb_build_object('antes', v_antes, 'depois', jsonb_build_object('profissao', v_prof, 'especialidade', v_esp)));
end;
$$;
revoke execute on function public.atualizar_meu_cadastro(text, text) from public, anon;
grant execute on function public.atualizar_meu_cadastro(text, text) to authenticated, service_role;

-- 6. Fichas que já vieram do formulário Google
-- Quem já veio do formulário Google: a profissão escrita lá vira o código (só ficha sem profissão).
update clients c set profissao = profissao_do_texto(cr.profissao)
  from (select distinct on (client_id) client_id, profissao from cadastros_recebidos
         where client_id is not null and nullif(btrim(profissao), '') is not null
         order by client_id, recebido_em desc) cr
 where cr.client_id = c.id and c.profissao is null;
