-- ============================================================
-- HARMONIZE OS — Schema consolidado (estado atual)
-- Alvo: Supabase (Postgres + Auth + RLS)
-- Gerado em: 2026-09-25
-- ============================================================
-- O QUE É ESTE ARQUIVO
-- Este arquivo substitui a versão "Fase 1" original: aquela nunca mais
-- foi re-rodada desde 21/09/2026, e toda mudança depois disso virou uma
-- migration incremental própria (pasta migrations/, 21 arquivos entre
-- 21/09 e 25/09). Isso deixou o schema.sql documentando um estado que a
-- base de produção não tem mais há dias.
--
-- Este arquivo é o resultado de mesclar o schema.sql original com as 21
-- migrations, mantendo só a versão FINAL de cada tabela, coluna,
-- constraint, função, trigger, índice, view e policy — ou seja, ele
-- descreve o estado atual da produção, não o histórico de como se
-- chegou até ele (esse histórico continua em migrations/, arquivo por
-- arquivo, cada um com o "porquê" da mudança).
--
-- COMO USAR
-- Serve para dois propósitos, não um só:
--   1. Documentação: é para onde olhar para saber "como é a tabela X
--      hoje", sem precisar somar 21 arquivos de migration na cabeça.
--   2. Setup do zero: também RODA de ponta a ponta num projeto Supabase
--      novo e vazio, criando o sistema já no estado atual (sem precisar
--      rodar os 21 arquivos de migration em sequência depois). Foi
--      escrito e testado localmente (Postgres 16) para isso.
--
-- O QUE FICOU DE FORA DE PROPÓSITO
-- Três migrations do histórico não têm efeito nenhum de schema, só
-- mexem em dado de uma base já existente, então não fazem sentido aqui
-- (rodar num banco novo e vazio não teria o que corrigir):
--   - 2026-09-22-limpeza-dados-teste.sql (apaga dado de teste específico)
--   - 2026-09-24-acerto-parceiros-e-taxas.sql (marca clientes específicos
--     — CLAUDETE, FERNANDA MAIA, LASER DREAM etc. — como parceiro/teste,
--     e desfaz taxas pendentes que não seriam cobradas)
--   - 2026-09-24-rodar-tudo-c3c-c4.sql (arquivo-embrulho que só junta
--     leva-c3c + leva-c4 num só para rodar de uma vez; o conteúdo dele
--     já está mesclado aqui a partir dos dois arquivos originais)
-- Pelo mesmo motivo, o backfill de rentals.pago/pago_em (leva C3a) e o
-- de calendar_events.taxa_status (leva C3c) — que corrigiam dado
-- histórico específico da base de produção no momento de cada migration
-- — também não entram aqui: são ajustes de dado, não de estrutura.
--
-- Como sempre, depois de rodar isto num projeto novo: crie seu usuário
-- em Authentication > Users e rode o UPDATE no fim do arquivo para
-- virar admin.
-- ============================================================

create extension if not exists "pgcrypto";
create extension if not exists "btree_gist";

-- "Hoje" no fuso do negócio, não em UTC. O Supabase roda em UTC:
-- current_date sozinho já vira amanhã a partir das 21h no horário do
-- Brasil (UTC-3 o ano todo, sem horário de verão desde 2019). Espelha
-- lib/period.ts (hojeLocal) do frontend — usar esta função em vez de
-- current_date sempre que o valor representa a data de hoje para quem
-- está usando o sistema (leva Q).
create or replace function public.hoje_local()
returns date
language sql
stable
as $$
  select (now() at time zone 'America/Sao_Paulo')::date;
$$;


-- ------------------------------------------------------------
-- ENUMS
-- ------------------------------------------------------------
create type entry_type as enum ('entrada', 'saida');
create type scope_type as enum ('harmonize', 'pessoal');
create type payment_method_type as enum ('pix', 'dinheiro', 'debito', 'credito', 'transferencia', 'outros');
create type event_status_type as enum ('pre_reserva', 'confirmada', 'realizada', 'cancelada');
create type calendar_event_type as enum ('hipro_1', 'hipro_2', 'mentoria', 'outros');
create type equipment_code_type as enum ('hipro_1', 'hipro_2');

-- ------------------------------------------------------------
-- PROFILES (estende auth.users do Supabase)
-- permissions guarda um flag booleano por módulo do menu
-- ------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null,
  is_admin boolean not null default false,
  active boolean not null default true,
  permissions jsonb not null default '{
    "dashboard": true, "financeiro": true, "clientes": true,
    "agenda": true, "equipamentos": true, "relatorios": true,
    "exportacao": true, "configuracoes": false
  }'::jsonb,
  created_at timestamptz not null default now()
);

-- Porta de entrada de toda política de RLS do sistema. Versão corrigida
-- (leva H, 25/09/2026): "active" vale para todo mundo, admin incluso —
-- a versão original tinha "is_admin or (active and ...)", o que fazia
-- um admin desativado (active=false) continuar com acesso total.
create or replace function public.has_module_permission(module text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(
    (select active and (is_admin or coalesce((permissions ->> module)::boolean, false))
       from profiles where id = auth.uid()),
    false
  );
$function$;

comment on function public.has_module_permission(text) is
  'Porta de entrada de toda política de RLS do sistema: true só se o perfil logado está active E (é admin OU tem o módulo liberado em permissions). active bloqueia mesmo administrador (leva H) — antes desta correção, is_admin ignorava active.';

-- Trava is_admin/active/permissions contra autoedição (leva J, item 1 de
-- uma auditoria externa): sem isto, qualquer usuário logado conseguia
-- chamar a API do Supabase direto e fazer
-- update profiles set is_admin = true where id = auth.uid(), porque a
-- RLS só restringe QUAL LINHA pode mudar, não QUAIS COLUNAS. Só quem já
-- tem "configuracoes" consegue mudar esses três campos, de si mesmo ou
-- de outro perfil.
create or replace function public.profiles_lock_privileged_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('configuracoes') then
    new.is_admin := old.is_admin;
    new.active := old.active;
    new.permissions := old.permissions;
  end if;
  return new;
end;
$$;

create trigger trg_profiles_lock_privileged_fields
  before update on public.profiles
  for each row execute function public.profiles_lock_privileged_fields();

comment on function public.profiles_lock_privileged_fields is
  'Trava is_admin/active/permissions contra autoedição (leva J, item 1 da auditoria externa): só quem já tem a permissão "configuracoes" consegue mudar esses três campos, de si mesmo ou de outro perfil.';

-- ------------------------------------------------------------
-- CLIENTES
-- ------------------------------------------------------------
create table public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  clinic_name text,
  whatsapp text,
  email text,
  city text,
  address text,
  notes text,
  -- Funil de vendas: todo cliente carrega uma etapa. Cadastros feitos
  -- direto em "Clientes" entram como 'cliente' (já convertido); leads
  -- criados no Funil entram como 'lead' e avançam a partir daí.
  stage text not null default 'cliente' check (stage in ('lead','contato','nutricao','desqualificado','em_contato','qualificado','agendado','cliente')),
  -- reservation_fee_status (guardava UMA taxa de reserva por cliente)
  -- removida na leva Q: já estava substituída pela view clientes_taxas
  -- (leva C4), que lê a taxa por agendamento, e nada no código da
  -- aplicação lia mais esta coluna.
  data_evento date,
  -- Tags vivem em tabelas próprias (ver "tags" e "client_tags" logo
  -- abaixo de equipments), não mais como array nesta tabela.
  origem text,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  -- Modo teste (ver settings.test_mode / apply_test_mode): registro
  -- marcado assim some de toda tela e relatório, sem apagar nada.
  is_test boolean not null default false,
  -- Parceiro conhecido: reserva data sem pagar a taxa de compromisso.
  -- Agendamentos deste cliente nascem com taxa_status = nao_aplica.
  parceiro boolean not null default false,
  -- Isenta da taxa de reserva sem ser parceiro (clientes antigos que nunca
  -- pagaram). Migration 2026-10-17-cliente-isento-taxa.sql.
  isento_taxa boolean not null default false,
  -- Item 7: cliente que indicou este cadastro (opcional). Só registro por
  -- enquanto; o benefício ao indicador ainda será definido.
  indicado_por uuid references public.clients(id) on delete set null,
  -- true = nunca conta como faturamento (rentals_contabilizaveis /
  -- transactions_contabilizaveis), mesmo sem ser cadastro de teste. Para
  -- uso interno que nunca gera receita de verdade (ex: LASER DREAM JP,
  -- controle de agenda da própria clínica). Diferente de parceiro
  -- (isenta só a taxa, ainda é negócio real) e de is_test (some de toda
  -- tela).
  excluir_financeiro boolean not null default false,
  -- Tratamento (Dr./Dra.) e nome de exibição: usados nas mensagens ao
  -- cliente, separados de "name" porque esse campo às vezes vem com
  -- tudo misturado. Nulo = cadastro incompleto para fins de mensagem.
  treatment text check (treatment is null or treatment in ('Dr.', 'Dra.')),
  display_name text,
  -- Uma vez cliente, sempre cliente: true assim que stage chega a
  -- "cliente" (gatilho marcar_is_client) e nunca mais volta para false
  -- sozinho quando a etapa muda — mover um Cliente de volta para
  -- "Agendamento" numa segunda venda não desfaz a conversão.
  is_client boolean not null default false,
  -- Estado (UF) do cliente e tags antigas (texto livre, anteriores à tabela
  -- tags). Existiam no banco e faltavam aqui (achado no teste de restauração
  -- do backup, 06/10/2026).
  state text,
  tags_legacy text[] not null default '{}',
  -- Data em que virou cliente; preenchida pelos gatilhos keep_client_forever
  -- e set_became_client_at (fim deste arquivo). Existia no banco e faltava aqui.
  became_client_at timestamptz,
  -- Leva W: CPF ou CNPJ do contratante, usado na geração do contrato
  -- de locação. Texto livre, sem validação rígida de formato.
  document text,
  -- Leva X: nome/razão social e endereço alternativos para contrato e
  -- NF-e, quando diferentes do cadastro (ex: quem assina/paga é uma
  -- empresa, não a pessoa física cadastrada). Nulos = usa name/address.
  contrato_nome text,
  contrato_endereco text
);

alter table public.clients
  add constraint clients_indicado_por_nao_proprio check (indicado_por is null or indicado_por <> id);
create index clients_indicado_por_idx on public.clients (indicado_por) where indicado_por is not null;
comment on column public.clients.indicado_por is
  'Cliente que indicou este cadastro (opcional). Base para contar indicações e, no futuro, conceder benefício (item 7).';

comment on column public.clients.document is
  'CPF ou CNPJ do contratante, texto livre sem validação rígida de formato (leva W). Usado como padrão na geração do contrato de locação e na NF-e (leva X) — editável a cada geração sem alterar o cadastro.';
comment on column public.clients.contrato_nome is
  'Nome/razão social a usar no contrato de locação e na NF-e quando for diferente do nome cadastrado (leva X). Nulo = usa clients.name. Editável também na hora de gerar cada contrato, sem alterar este padrão.';
comment on column public.clients.contrato_endereco is
  'Endereço a usar no contrato de locação e na NF-e quando for diferente do endereço cadastrado (leva X). Nulo = usa clients.address. Editável também na hora de gerar cada contrato, sem alterar este padrão.';
comment on column public.clients.parceiro is
  'Parceiro conhecido: reserva data sem pagar a taxa de compromisso. Agendamentos deste cliente nascem com taxa_status = nao_aplica.';
comment on column public.clients.excluir_financeiro is
  'true = nunca conta como faturamento (rentals_contabilizaveis / transactions_contabilizaveis), mesmo sem ser cadastro de teste. Para uso interno que nunca gera receita de verdade (ex: LASER DREAM JP, controle de agenda da própria clínica). Diferente de parceiro (isenta só a taxa, ainda é negócio real) e de is_test (some de toda tela).';
comment on column public.clients.treatment is
  'Dr./Dra., usado nas mensagens ao cliente. Nulo = cadastro incompleto para fins de mensagem.';
comment on column public.clients.display_name is
  'Nome curto para comunicação (ex: "Camila Lima"), separado do campo name que pode vir com informação misturada. Nulo = cadastro incompleto para fins de mensagem.';
comment on column public.clients.is_client is
  'Uma vez cliente, sempre cliente: true assim que stage chega a "cliente" e nunca mais volta para false sozinho quando a etapa muda. Só uma ação dedicada de "reverter para lead" (se existir) pode desligar isso, atualizando esta coluna sem mexer em stage.';

-- ------------------------------------------------------------
-- EQUIPAMENTOS (seed: HIPRO 1 e HIPRO 2)
-- ------------------------------------------------------------
create table public.equipments (
  id uuid primary key default gen_random_uuid(),
  code equipment_code_type not null unique,
  name text not null,
  status text not null default 'ativo' check (status in ('ativo', 'manutencao')),
  -- Leva T: motivo e desde-quando da manutenção, escritos só por
  -- definir_status_equipamento. Nulos quando status = ativo.
  status_motivo text,
  status_desde timestamptz,
  -- Leva U: previsão de retorno, opcional. Usada pelo aviso de 2 dias
  -- antes e pelo retorno automático (aplicar_previsoes_manutencao_vencidas).
  status_previsto_fim date,
  created_at timestamptz not null default now(),
  -- Leva W: número de série físico do aparelho e registro ANVISA,
  -- usados na geração do contrato de locação. Diferentes de "code"
  -- (identidade lógica fixa hipro_1/hipro_2) — estes são atributos do
  -- aparelho físico de verdade, podem mudar se ele for trocado.
  serial_number text,
  anvisa_registro text
);

comment on column public.equipments.serial_number is
  'Número de série físico do aparelho (leva W), usado na geração do contrato de locação. Diferente de equipments.code (hipro_1/hipro_2, identidade lógica fixa) — este é o número gravado no aparelho de verdade, pode mudar se o aparelho for trocado.';
comment on column public.equipments.anvisa_registro is
  'Número de registro ANVISA do equipamento (leva W), usado na geração do contrato de locação.';
comment on column public.equipments.status_motivo is
  'Motivo da manutenção, preenchido por definir_status_equipamento (leva T). Null quando status = ativo.';
comment on column public.equipments.status_desde is
  'Quando o status mudou pela última vez (leva T).';
comment on column public.equipments.status_previsto_fim is
  'Data prevista de retorno da manutenção (leva U). Opcional; null quando não informada ou quando ativo.';

insert into equipments (code, name) values
  ('hipro_1', 'HIPRO 1'),
  ('hipro_2', 'HIPRO 2');

-- ------------------------------------------------------------
-- SETTINGS: linha única de configuração do sistema. id boolean + check
-- garante que só existe uma linha.
-- ------------------------------------------------------------
create table public.settings (
  id boolean primary key default true check (id),
  flat_package_limit integer not null default 20000,
  flat_package_value numeric(10,2) not null default 2500.00,
  tier2_limit integer not null default 80000,
  tier2_rate numeric(6,4) not null default 0.10,
  tier3_rate numeric(6,4) not null default 0.07,
  reservation_fee numeric(10,2) not null default 250.00,
  inactive_days_threshold integer not null default 60,
  updated_at timestamptz not null default now(),
  updated_by uuid references profiles(id),
  -- Modo teste: chave geral, ligada/desligada em Configurações. Enquanto
  -- ligada, tudo que for criado nasce marcado como teste (ver
  -- apply_test_mode), inclusive o que nasce em cascata.
  test_mode boolean not null default false,
  -- Preço de mentoria: cobrança por PACIENTE MODELO, modelo totalmente
  -- diferente do HIPRO Day (que é por disparo). Confirmado 25/09/2026:
  -- R$1.500/paciente quando o pagamento é parcelado no crédito (até
  -- 10x), ou R$1.200/paciente em qualquer outra forma de pagamento.
  mentoria_valor_avista numeric(10,2) not null default 1200.00,
  mentoria_valor_parcelado numeric(10,2) not null default 1500.00,
  -- Funil de clientes: dias sem locação até cair em "Reativar" e intervalo
  -- da tarefa automática de recontato.
  dias_ate_reativar integer not null default 45,
  recontato_intervalo_dias integer not null default 10,
  recontato_automatico boolean not null default true,
  -- Item 2: tarefas automáticas da agenda.
  tarefa_confirmacao_ativa boolean not null default true,
  dias_antes_confirmacao integer not null default 2,
  tarefa_pos_locacao_ativa boolean not null default true,
  dias_pos_locacao integer not null default 1,
  tarefa_taxa_ativa boolean not null default true,
  dias_cobranca_taxa integer not null default 3,
  constraint settings_tarefas_agenda_check
    check (dias_antes_confirmacao between 0 and 30
       and dias_pos_locacao between 0 and 30
       and dias_cobranca_taxa between 1 and 30),
  constraint settings_automacao_dias_check
    check (dias_ate_reativar between 1 and 3650 and recontato_intervalo_dias between 1 and 365),
  -- Contas fixas do mês (2026-10-06), editadas em Configurações: base do
  -- quadro "Este mês" do Dashboard. [{"nome","valor","tipo": negocio|pessoal}]
  despesas_fixas jsonb not null default '[]'::jsonb,
  constraint settings_despesas_fixas_lista check (jsonb_typeof(despesas_fixas) = 'array'),
  -- Preferências de Configurações (2026-10-24): metas, relacionamento, encaixe,
  -- deslocamento, listas, dashboard, planejador e recibo. Padrões em lib/preferencias.ts.
  preferencias jsonb not null default '{}'::jsonb,
  constraint settings_preferencias_objeto check (jsonb_typeof(preferencias) = 'object')
);

comment on column public.settings.mentoria_valor_avista is
  'Valor cobrado por paciente modelo numa mentoria, em qualquer forma de pagamento exceto crédito parcelado (ver mentoria_valor_parcelado).';
comment on column public.settings.mentoria_valor_parcelado is
  'Valor cobrado por paciente modelo numa mentoria quando o pagamento é no crédito, parcelado em até 10x.';

insert into settings (id) values (true);

-- ------------------------------------------------------------
-- TAGS: tabela própria com cor. is_automatic fica reservado para tags
-- aplicadas automaticamente por gatilho (follow-up).
-- ------------------------------------------------------------
create table public.tags (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  color text not null default '#3DBFB8',
  is_automatic boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.client_tags (
  client_id uuid not null references clients(id) on delete cascade,
  tag_id uuid not null references tags(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (client_id, tag_id)
);

-- ------------------------------------------------------------
-- CATEGORIAS (padrão + extensíveis em Configurações)
-- ------------------------------------------------------------
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  type entry_type not null,
  scope scope_type not null default 'harmonize',
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  -- Categorias editáveis em Configurações (2026-10-24): cadeado nas que o
  -- sistema procura pelo nome, arquivar e ordem. Marcação e funções no fim
  -- deste arquivo (migration 2026-10-24-categorias-editaveis.sql).
  sistema boolean not null default false,
  arquivada boolean not null default false,
  ordem integer not null default 0
);

insert into categories (name, type, is_default) values
  ('Locação', 'entrada', true),
  ('Taxa de reserva', 'entrada', true),
  ('Deslocamento', 'entrada', true),
  ('Mentoria', 'entrada', true),
  ('Outros', 'entrada', true),
  ('Combustível', 'saida', true),
  ('Estacionamento', 'saida', true),
  ('Hospedagem', 'saida', true),
  ('Alimentação', 'saida', true),
  ('Insumos', 'saida', true),
  ('Retiradas', 'saida', true),
  ('Parcela de equipamento', 'saida', true),
  ('Impostos', 'saida', true),
  ('Outros', 'saida', true);

-- ------------------------------------------------------------
-- LANÇAMENTOS FINANCEIROS (harmonize + pessoal no mesmo lugar,
-- separados por "scope" — pessoal nunca aparece no ambiente harmonize)
-- ------------------------------------------------------------
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  type entry_type not null,
  category_id uuid references categories(id),
  description text not null,
  amount numeric(12,2) not null check (amount > 0),
  payment_method payment_method_type not null,
  date date not null,
  notes text,
  scope scope_type not null default 'harmonize',
  client_id uuid references clients(id),
  rental_id uuid,
  mentoring_id uuid,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  is_test boolean not null default false
);

-- ------------------------------------------------------------
-- LOCAÇÕES
-- ------------------------------------------------------------
create table public.rentals (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id),
  equipment_id uuid not null references equipments(id),
  event_date date not null,
  -- Quantidade positiva: disparos numa locação HIPRO normal, ou
  -- pacientes modelo numa mentoria (ver calendar_events.is_mentoria e
  -- finalize_rental_reservation) — os dois cabem no mesmo "> 0".
  shots integer not null check (shots > 0),
  calculated_value numeric(12,2) not null,
  payment_method payment_method_type not null,
  status event_status_type not null default 'confirmada',
  -- Marcado automaticamente pela função update_rental quando a data
  -- muda em relação ao valor gravado anteriormente. Não é editado
  -- manualmente, fica registrado como fato histórico.
  rescheduled boolean not null default false,
  -- Quando aconteceu o último reagendamento (a ação, não a nova data).
  -- Gravado por reagendar_agendamento e pelo gatilho
  -- rentals_marca_reagendamento (leva AB).
  rescheduled_at timestamptz,
  transaction_id uuid references transactions(id),
  notes text,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  is_test boolean not null default false,
  -- Se o dinheiro da locação entrou. Independente de status: locação
  -- pode estar realizada e não paga, e nesse caso é receita a receber
  -- (ver view locacoes_a_receber).
  pago boolean not null default false,
  pago_em date,
  -- Leva O: deslocamento e custo por disparo negociado são preenchidos
  -- pela calculadora (leva seguinte); aqui só guardam o valor já
  -- calculado. pago/pago_em, a partir desta leva, deixam de ser setados
  -- manualmente por qualquer função — são CALCULADOS por
  -- recalcular_pagamento_locacao() a partir da soma de rental_payments
  -- (ver mais abaixo), nunca escritos direto em UPDATE fora dela.
  km_ida numeric(8,2),
  valor_deslocamento numeric(10,2) not null default 0,
  custo_disparo_manual numeric(6,4),
  -- Leva S: sincronizados automaticamente a partir de calendar_events
  -- (trigger trg_sync_rental_from_calendar_event) sempre que um
  -- cancelamento passa por cancelar_agendamento/cancelar_locacao. Nunca
  -- escritos direto aqui.
  cancellation_reason text,
  no_show boolean not null default false,
  -- Leva W: data final quando a locação cobre mais de um dia. Nulo (o
  -- padrão) = locação de um dia só, event_date cobre tudo sozinho.
  -- Espelha calendar_events.date_end do evento vinculado.
  event_date_end date,
  constraint rentals_event_date_end_check check (event_date_end is null or event_date_end >= event_date)
);

comment on column public.rentals.pago is
  'Se o dinheiro da locação entrou. Independente de status: locação pode estar realizada e não paga, e nesse caso é receita a receber. Calculado por recalcular_pagamento_locacao() a partir de rental_payments, nunca setado direto por fora dela.';
comment on column public.rentals.km_ida is
  'Distância de ida (em km) até o cliente, digitada uma vez só; a volta é assumida igual. Usada para o relatório de km rodados e para calcular valor_deslocamento (R$ 50 a cada 50 km de ida e volta, arredondando pela regra de 25 km).';
comment on column public.rentals.valor_deslocamento is
  'Valor de deslocamento já calculado e cobrado do cliente nesta locação, como ajuda de custo ligada a ela. Ver km_ida para a distância que originou o valor.';
comment on column public.rentals.custo_disparo_manual is
  'Preço por disparo negociado manualmente nesta locação (ex: 0.07), usado no lugar da tabela em faixas quando o atendimento pede um valor fora do padrão. Nulo = locação cobrada pela tabela normal.';
comment on column public.rentals.event_date_end is
  'Data final da locação quando ela cobre mais de um dia (leva W). Nulo = locação de um dia só (o padrão; event_date cobre tudo sozinho). Espelha calendar_events.date_end do evento vinculado.';

alter table transactions
  add constraint transactions_rental_fk foreign key (rental_id) references rentals(id);

-- RENTAL_PAYMENTS (leva O) é criada mais abaixo, depois de apply_test_mode
-- existir (o trigger de modo teste da tabela depende dela).

-- ------------------------------------------------------------
-- AGENDA (HIPRO 1, HIPRO 2, Mentoria, Outros — mesma tabela)
-- ------------------------------------------------------------
create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  event_type calendar_event_type not null,
  title text not null,
  client_id uuid references clients(id),
  equipment_id uuid references equipments(id),
  date_start date not null,
  date_end date not null,
  time_start time,
  time_end time,
  status event_status_type not null default 'pre_reserva',
  -- Confirmação com o cliente próximo à data, distinta do status geral
  -- da reserva. Começa como false; a Agenda destaca automaticamente
  -- quem está a menos de 7 dias e ainda não foi confirmado.
  confirmed boolean not null default false,
  value numeric(12,2),
  notes text,
  rental_id uuid references rentals(id),
  mentoring_id uuid,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  is_test boolean not null default false,
  -- Taxa de compromisso deste agendamento (R$250, valor configurável em
  -- settings.reservation_fee). paga vira crédito na locação; perdida é
  -- quando o cliente cancelou após pagar, e o valor fica como receita.
  taxa_status text not null default 'nao_aplica',
  taxa_valor numeric(12,2),
  taxa_transaction_id uuid references public.transactions(id),
  -- true = esta reserva de equipamento (hipro_1/hipro_2) é para
  -- mentoria, não para locação de cliente. Não muda event_type nem a
  -- proteção contra duplo-agendamento; na "Reservar HIPRO Day" só é um
  -- marcador (sem transação ainda), mas finalize_rental_reservation usa
  -- este campo para categorizar e calcular a cobrança por paciente
  -- modelo ao finalizar.
  is_mentoria boolean not null default false,
  -- Quando "Pedir confirmação no WhatsApp" foi clicado para ESTA
  -- reserva. Nunca é setado por "Confirmar reserva", e nunca muda
  -- calendar_events.confirmed.
  confirmation_message_sent_at timestamptz,
  -- Leva S: motivo do cancelamento e marca de não-comparecimento,
  -- gravados só por cancelar_agendamento e limpos por
  -- reativar_agendamento.
  cancellation_reason text,
  no_show boolean not null default false,
  -- Leva Z: deslocamento lançável já na pré-reserva, antes de existir
  -- uma locação — mesma dupla de campos de rentals.km_ida/
  -- valor_deslocamento, copiada para a locação recém-criada quando
  -- finalize_rental_reservation finaliza esta reserva.
  km_ida numeric(8,2),
  valor_deslocamento numeric(10,2) not null default 0,
  -- Leva AB: marca de reagendado no próprio agendamento, para valer
  -- também em pré-reserva sem locação. rescheduled_at é quando a ação
  -- aconteceu, não a nova data.
  rescheduled boolean not null default false,
  rescheduled_at timestamptz,
  -- Contagem do equipamento no dia em que foi entregue ao cliente (guardada
  -- antes de fechar a conta). A calculadora usa como contagem inicial.
  contagem_inicial bigint check (contagem_inicial is null or contagem_inicial >= 0),
  contagem_inicial_em timestamptz,
  check (date_end >= date_start)
);

comment on column public.calendar_events.contagem_inicial is
  'Contagem do equipamento no dia em que foi entregue ao cliente. Nula = ainda não registrada. Na finalização, a calculadora usa como contagem inicial.';
comment on column public.calendar_events.contagem_inicial_em is
  'Quando a contagem inicial foi registrada ou alterada pela última vez.';
comment on column public.calendar_events.cancellation_reason is
  'Motivo do cancelamento, preenchido por cancelar_agendamento (leva S). Fica null enquanto o agendamento não foi cancelado, e é limpo de novo por reativar_agendamento.';
comment on column public.calendar_events.no_show is
  'true = cancelado porque o cliente não compareceu, distinto de um cancelamento comum (leva S). Só é gravado por cancelar_agendamento.';
comment on column public.calendar_events.km_ida is
  'Km de ida até o local do procedimento, só para pré-reservas (leva Z) — igual a rentals.km_ida. Ao finalizar a reserva, este valor é copiado para a locação recém-criada.';
comment on column public.calendar_events.valor_deslocamento is
  'Ajuda de custo de deslocamento paga pelo cliente, lançável já na pré-reserva (leva Z), antes de a locação existir. Igual a rentals.valor_deslocamento, com o mesmo cálculo (R$ 50 a cada 50km de ida e volta).';

alter table public.calendar_events add constraint calendar_events_taxa_status_check
  check (taxa_status in ('nao_aplica', 'pendente', 'paga', 'perdida'));

alter table public.calendar_events add constraint calendar_events_time_order_check
  check (time_start is null or time_end is null or time_end >= time_start);

comment on column public.calendar_events.taxa_status is
  'Taxa de compromisso deste agendamento. paga vira crédito na locação; perdida é quando o cliente cancelou após pagar, e o valor fica como receita.';
comment on column public.calendar_events.is_mentoria is
  'true = esta reserva de equipamento (hipro_1/hipro_2) é para mentoria, não para locação de cliente. Não muda event_type nem a proteção contra duplo-agendamento; na "Reservar HIPRO Day" só é um marcador (sem transação ainda), mas finalize_rental_reservation usa este campo para categorizar e calcular a cobrança por paciente modelo ao finalizar.';
comment on column public.calendar_events.confirmation_message_sent_at is
  'Quando "Pedir confirmação no WhatsApp" foi clicado para ESTA reserva. Nunca é setado por "Confirmar reserva", e nunca muda calendar_events.confirmed.';

-- Impede fisicamente dois eventos sobrepostos no mesmo equipamento
-- (HIPRO 1 ou HIPRO 2), exceto eventos cancelados. is_test entra na
-- chave de exclusão para um evento de teste não bloquear uma reserva
-- real no mesmo dia (dois eventos de teste continuam conflitando entre
-- si).
alter table calendar_events
  add constraint no_equipment_double_booking
  exclude using gist (
    equipment_id with =,
    is_test with =,
    daterange(date_start, date_end, '[]') with &&
  )
  where (status <> 'cancelada' and equipment_id is not null);

-- Uma locação (rentals) tem no máximo um evento de agenda vinculado —
-- leva R, formaliza uma relação que já era 1:1 na prática (nenhuma
-- linha divergente encontrada antes de aplicar).
create unique index if not exists calendar_events_rental_uidx
  on calendar_events(rental_id) where rental_id is not null;

-- event_type e equipment_id não podem discordar entre si (leva R):
-- hipro_1/hipro_2 sempre com o equipamento correspondente, qualquer
-- outro tipo sempre sem equipamento. Feito como trigger (não como
-- check simples) porque precisa consultar equipments.code.
create or replace function public.validar_equipamento_coerente()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_equipment_code equipment_code_type;
  v_equipment_status text;
  v_previsto_fim date;
begin
  perform public.aplicar_previsoes_manutencao_vencidas();

  if new.event_type in ('hipro_1', 'hipro_2') then
    if new.equipment_id is null then
      raise exception 'Evento do tipo % precisa de um equipamento vinculado.', new.event_type;
    end if;
    select code, status, status_previsto_fim into v_equipment_code, v_equipment_status, v_previsto_fim
      from equipments where id = new.equipment_id;
    if v_equipment_code::text is distinct from new.event_type::text then
      raise exception 'Evento do tipo % não pode apontar para o equipamento %.', new.event_type, v_equipment_code;
    end if;
    if v_equipment_status = 'manutencao'
       and new.status <> 'cancelada'
       and new.equipment_id is distinct from old.equipment_id
       and (v_previsto_fim is null or new.date_start < v_previsto_fim) then
      raise exception 'Este equipamento está em manutenção%. Escolha uma data a partir da volta ou outro equipamento.',
        case when v_previsto_fim is not null then ' até ' || to_char(v_previsto_fim - 1, 'DD/MM') else '' end;
    end if;
  elsif new.equipment_id is not null then
    raise exception 'Evento do tipo % não pode ter equipamento vinculado.', new.event_type;
  end if;
  return new;
end;
$$;

create trigger trg_validar_equipamento_coerente
  before insert or update of event_type, equipment_id on calendar_events
  for each row execute function public.validar_equipamento_coerente();

-- ------------------------------------------------------------
-- MENTORIAS
-- ------------------------------------------------------------
create table public.mentoring_events (
  id uuid primary key default gen_random_uuid(),
  calendar_event_id uuid references calendar_events(id),
  mentee_name text not null,
  date date not null,
  time_start time,
  value numeric(12,2),
  payment_method payment_method_type,
  notes text,
  transaction_id uuid references transactions(id),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  is_test boolean not null default false
);

alter table calendar_events
  add constraint calendar_mentoring_fk foreign key (mentoring_id) references mentoring_events(id);
alter table transactions
  add constraint transactions_mentoring_fk foreign key (mentoring_id) references mentoring_events(id);

-- ------------------------------------------------------------
-- LIMITES DE GASTO
-- ------------------------------------------------------------
create table public.expense_limits (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id),
  scope scope_type not null default 'harmonize',
  month_limit numeric(12,2) not null check (month_limit > 0),
  created_at timestamptz not null default now(),
  -- Existia no banco e faltava aqui (achado no teste de restauração do backup).
  created_by uuid references profiles(id)
);

-- ------------------------------------------------------------
-- TAREFAS: uma por cliente, criada automaticamente ao entrar em
-- "Tentativa de contato" e a cada tentativa sem resposta. Também aceita
-- tarefas manuais (type = 'manual'), criadas pela pessoa pelo botão "+"
-- ou pela ficha do cliente — por isso client_id é opcional (tarefa
-- solta, sem cliente vinculado).
-- ------------------------------------------------------------
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references clients(id) on delete cascade,
  type text not null default 'contato_inicial' check (type in ('contato_inicial', 'followup', 'manual', 'recontato', 'confirmacao', 'pos_locacao', 'cobranca_taxa')),
  follow_up_number integer,
  title text not null,
  due_date date not null default public.hoje_local(),
  status text not null default 'pendente' check (status in ('pendente', 'concluida')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  is_test boolean not null default false,
  -- Tarefas automáticas da agenda (confirmação, pós-locação, cobrança de
  -- taxa) apontam para o agendamento que as originou.
  event_id uuid references calendar_events(id) on delete cascade
);

create index tasks_client_id_idx on tasks(client_id);
create index tasks_status_due_date_idx on tasks(status, due_date);
-- Recontato automático: no máximo uma tarefa pendente por cliente.
-- Uma tarefa automática por agendamento e tipo, para sempre.
create unique index tasks_evento_tipo_uniq on tasks(event_id, type)
  where event_id is not null;
create unique index tasks_recontato_pendente_uniq on tasks(client_id)
  where type = 'recontato' and status = 'pendente';

-- ------------------------------------------------------------
-- MOVIMENTAÇÕES: histórico de quem fez o quê e quando. usuario_nome e
-- descricao são guardados já escritos, de propósito — um histórico que
-- depende de join com o registro apagado fica ilegível justamente nas
-- linhas que mais importam, que são as de exclusão. Sem chave
-- estrangeira em entidade_id de propósito: na linha de exclusão este id
-- aponta para algo que não existe mais.
-- ------------------------------------------------------------
create table public.movimentacoes (
  id uuid primary key default gen_random_uuid(),
  ocorrido_em timestamptz not null default now(),
  usuario_id uuid references public.profiles(id) on delete set null,
  usuario_nome text not null,
  acao text not null check (acao in (
    'criado', 'editado', 'confirmado', 'desconfirmado',
    'reagendado', 'cancelado', 'excluido',
    'realizado', 'realizacao_desfeita',
    'pago', 'pagamento_desfeito',
    'taxa_paga', 'taxa_perdida', 'taxa_isenta', 'taxa_pendente',
    'pedido_confirmacao_enviado',
    'manutencao_iniciada', 'manutencao_finalizada'
  )),
  entidade text not null,
  entidade_id uuid,
  descricao text not null,
  detalhes jsonb not null default '{}'::jsonb
);

create index movimentacoes_ocorrido_em_idx
  on public.movimentacoes (ocorrido_em desc);
create index movimentacoes_entidade_idx
  on public.movimentacoes (entidade, entidade_id);

comment on table public.movimentacoes is
  'Histórico de movimentações: quem fez o quê e quando. Só as funções security definer escrevem aqui; não há policy de insert/update/delete de propósito, para o histórico não poder ser reescrito.';

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================
alter table profiles enable row level security;
alter table clients enable row level security;
alter table equipments enable row level security;
alter table settings enable row level security;
alter table tags enable row level security;
alter table client_tags enable row level security;
alter table categories enable row level security;
alter table transactions enable row level security;
alter table rentals enable row level security;
alter table calendar_events enable row level security;
alter table mentoring_events enable row level security;
alter table expense_limits enable row level security;
alter table tasks enable row level security;
alter table movimentacoes enable row level security;

-- profiles: cada um vê o próprio; admin vê todos
create policy "profiles_self_select" on profiles for select using (id = auth.uid() or has_module_permission('configuracoes'));
create policy "profiles_self_update" on profiles for update using (id = auth.uid() or has_module_permission('configuracoes'));

-- clientes: select/insert/update por permissão de módulo; SEM policy de
-- delete (leva E) — exclusão só pelo caminho de delete_record_forever
-- (security definer, exige admin), nunca direto pela API.
create policy "clients_select" on clients for select using (has_module_permission('clientes'));
create policy "clients_insert" on clients for insert with check (has_module_permission('clientes'));
create policy "clients_update" on clients for update
  using (has_module_permission('clientes'))
  with check (has_module_permission('clientes'));

-- settings: leitura ampla (preço é usado em qualquer locação), escrita só em configurações
create policy "settings_select" on settings for select using (auth.uid() is not null);
create policy "settings_update" on settings for update using (has_module_permission('configuracoes'));

-- tags: leitura ampla; criar é ação do dia a dia (clientes ou agenda/funil),
-- renomear/mudar cor/apagar afeta todo mundo que já usa a tag, fica em
-- configurações. Exclusão direta continua liberada por design (fora da
-- trava da leva E: catálogo/associação, não entra no histórico de
-- movimentações, e a tela de tags/etiquetas já apaga direto).
create policy "tags_select" on tags for select using (auth.uid() is not null);
create policy "tags_insert" on tags for insert
  with check (has_module_permission('clientes') or has_module_permission('agenda') or has_module_permission('configuracoes'));
create policy "tags_update" on tags for update using (has_module_permission('configuracoes'));
create policy "tags_delete" on tags for delete using (has_module_permission('configuracoes'));

create policy "client_tags_rw" on client_tags for all
  using (has_module_permission('clientes'))
  with check (has_module_permission('clientes'));

-- equipamentos: leitura ampla, escrita restrita a configurações
create policy "equipments_select" on equipments for select using (auth.uid() is not null);
create policy "equipments_write" on equipments for insert with check (has_module_permission('configuracoes'));
create policy "equipments_update" on equipments for update using (has_module_permission('configuracoes'));

-- categorias: leitura ampla (usada em formulários), escrita em configurações
-- Categorias: leitura para financeiro/pessoal/configurações; gravação só
-- pelas funções salvar_categoria, arquivar_categoria e excluir_categoria (2026-10-24).
create policy "categories_select" on categories for select
  using (has_module_permission('financeiro') or has_module_permission('configuracoes') or has_module_permission('pessoal'));

-- transações: harmonize exige permissão de financeiro; pessoal só o
-- dono vê. Sem policy de delete (leva E).
create policy "transactions_select_harmonize" on transactions for select
  using (scope = 'harmonize' and has_module_permission('financeiro'));
create policy "transactions_insert_harmonize" on transactions for insert
  with check (scope = 'harmonize' and has_module_permission('financeiro'));
create policy "transactions_update_harmonize" on transactions for update
  using (scope = 'harmonize' and has_module_permission('financeiro'))
  with check (scope = 'harmonize' and has_module_permission('financeiro'));

create policy "transactions_select_pessoal" on transactions for select
  using (scope = 'pessoal' and created_by = auth.uid());
create policy "transactions_insert_pessoal" on transactions for insert
  with check (scope = 'pessoal' and created_by = auth.uid());
create policy "transactions_update_pessoal" on transactions for update
  using (scope = 'pessoal' and created_by = auth.uid())
  with check (scope = 'pessoal' and created_by = auth.uid());

-- locações: fluxo de agenda. Sem policy de delete (leva E).
create policy "rentals_select" on rentals for select using (has_module_permission('agenda'));
create policy "rentals_insert" on rentals for insert with check (has_module_permission('agenda'));
create policy "rentals_update" on rentals for update
  using (has_module_permission('agenda'))
  with check (has_module_permission('agenda'));

-- agenda. Sem policy de delete (leva E).
create policy "calendar_select" on calendar_events for select using (has_module_permission('agenda'));
create policy "calendar_insert" on calendar_events for insert with check (has_module_permission('agenda'));
create policy "calendar_update" on calendar_events for update
  using (has_module_permission('agenda'))
  with check (has_module_permission('agenda'));

-- mentorias. Sem policy de delete (leva E).
create policy "mentoring_select" on mentoring_events for select using (has_module_permission('agenda'));
create policy "mentoring_insert" on mentoring_events for insert with check (has_module_permission('agenda'));
create policy "mentoring_update" on mentoring_events for update
  using (has_module_permission('agenda'))
  with check (has_module_permission('agenda'));

-- limites: harmonize por financeiro, pessoal por dono (via join implícito na app)
create policy "limits_rw_harmonize" on expense_limits for all
  using (scope = 'harmonize' and has_module_permission('financeiro'))
  with check (scope = 'harmonize' and has_module_permission('financeiro'));
create policy "limits_rw_pessoal" on expense_limits for all
  using (scope = 'pessoal')
  with check (scope = 'pessoal');

-- tarefas. Sem policy de delete (leva E).
create policy "tasks_select" on tasks for select using (has_module_permission('clientes'));
create policy "tasks_insert" on tasks for insert with check (has_module_permission('clientes'));
create policy "tasks_update" on tasks for update
  using (has_module_permission('clientes'))
  with check (has_module_permission('clientes'));

-- movimentações: leitura por módulo (leva I) — cada entidade só é
-- visível para quem tem o módulo correspondente liberado (ou é admin).
-- Sem policy de insert/update/delete: só as funções security definer
-- escrevem aqui.
create policy movimentacoes_leitura on public.movimentacoes
  for select to authenticated
  using (
    case entidade
      when 'calendar_events'  then has_module_permission('agenda')
      when 'rentals'          then has_module_permission('agenda')
      when 'mentoring_events' then has_module_permission('agenda')
      when 'clients'          then has_module_permission('clientes')
      when 'tasks'            then has_module_permission('clientes')
      when 'transactions'     then has_module_permission('financeiro')
      else has_module_permission('configuracoes')
    end
  );

comment on policy movimentacoes_leitura on public.movimentacoes is
  'Leitura por módulo (leva I): cada entidade só é visível para quem tem o módulo correspondente liberado (ou é admin, que passa em qualquer módulo).';

grant select on public.movimentacoes to authenticated;

-- ============================================================
-- MODO TESTE: infraestrutura de suporte
-- ============================================================

-- Guarda de admin, reaproveitada por várias funções abaixo.
create or replace function public.require_admin()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and is_admin and active
  ) then
    raise exception 'Apenas administradores ativos podem executar esta ação.';
  end if;
end;
$$;

comment on function public.require_admin() is
  'Porta de entrada das ações de administrador (limpeza de dados de teste, exclusão definitiva). active bloqueia mesmo administrador, igual a has_module_permission (leva H) — antes da leva Q, is_admin bastava mesmo com a conta desativada.';

-- Herança automática da chave geral (settings.test_mode): se quem
-- inseriu não disse nada sobre is_test, o registro herda o estado da
-- chave geral. Se alguém pediu is_test = true explicitamente, respeita.
-- Faz o modo teste pegar também nos registros criados em cascata pelas
-- funções create_rental, update_rental e finalize_rental_reservation,
-- sem precisar mexer em nenhuma delas.
create or replace function public.apply_test_mode()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_test is not true then
    new.is_test := coalesce((select s.test_mode from public.settings s limit 1), false);
  end if;
  return new;
end;
$$;

create trigger clients_apply_test_mode
  before insert on public.clients
  for each row execute function public.apply_test_mode();
create trigger transactions_apply_test_mode
  before insert on public.transactions
  for each row execute function public.apply_test_mode();
create trigger rentals_apply_test_mode
  before insert on public.rentals
  for each row execute function public.apply_test_mode();
create trigger calendar_events_apply_test_mode
  before insert on public.calendar_events
  for each row execute function public.apply_test_mode();
create trigger mentoring_events_apply_test_mode
  before insert on public.mentoring_events
  for each row execute function public.apply_test_mode();
create trigger tasks_apply_test_mode
  before insert on public.tasks
  for each row execute function public.apply_test_mode();

create index clients_is_test_idx          on public.clients(id)          where is_test;
create index transactions_is_test_idx     on public.transactions(id)     where is_test;
create index rentals_is_test_idx          on public.rentals(id)          where is_test;
create index calendar_events_is_test_idx  on public.calendar_events(id)  where is_test;
create index mentoring_events_is_test_idx on public.mentoring_events(id) where is_test;
create index tasks_is_test_idx            on public.tasks(id)            where is_test;

-- ------------------------------------------------------------
-- RENTAL_PAYMENTS (leva O): um pagamento por linha. Uma locação pode ter
-- várias (parcelas, formas diferentes, ou pagamento parcial em aberto).
-- rentals.pago/pago_em são recalculados automaticamente a partir daqui
-- (ver recalcular_pagamento_locacao e o trigger rental_payments_recalcula,
-- na seção de pagamentos múltiplos/parciais) — nunca setados manualmente
-- por fora. Criada só aqui, depois de apply_test_mode existir, porque o
-- trigger de modo teste da tabela depende dela.
-- ------------------------------------------------------------
create table public.rental_payments (
  id uuid primary key default gen_random_uuid(),
  rental_id uuid not null references public.rentals(id) on delete cascade,
  forma payment_method_type not null,
  valor numeric(12,2) not null check (valor > 0),
  data date not null default public.hoje_local(),
  -- Só preenchido quando forma = 'pix': em qual conta o dinheiro caiu.
  -- Aponta para contas_pix.codigo (chave estrangeira criada no fim deste
  -- arquivo, migration 2026-10-24-contas-pix.sql).
  pix_conta text,
  transaction_id uuid references public.transactions(id) on delete cascade,
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  is_test boolean not null default false,
  check ((forma = 'pix' and pix_conta is not null) or (forma <> 'pix' and pix_conta is null))
);

comment on table public.rental_payments is
  'Pagamentos de uma locação, um por linha (permite dividir entre PIX e dinheiro, ou registrar parcial). rentals.pago/pago_em são recalculados automaticamente sempre que uma linha daqui muda (ver trigger rental_payments_recalcula), somando estes valores e descontando o crédito de taxa de reserva já paga.';
comment on column public.rental_payments.pix_conta is
  'Conta PIX que recebeu (contas_pix.codigo: eder, harmonize, laser_dream e as que o dono cadastrar). Obrigatório quando forma = pix, e só faz sentido nesse caso.';
comment on column public.rental_payments.transaction_id is
  'Lançamento no caixa gerado por este pagamento. on delete cascade: se o lançamento for apagado por qualquer caminho (inclusive a cascata de exclusão da locação), este registro de pagamento some junto, para nunca sobrar pagamento órfão sem lançamento.';

create index rental_payments_rental_id_idx on public.rental_payments(rental_id);

alter table public.rental_payments enable row level security;

create policy "rental_payments_select" on rental_payments for select using (has_module_permission('financeiro'));
create policy "rental_payments_insert" on rental_payments for insert with check (has_module_permission('financeiro'));
create policy "rental_payments_update" on rental_payments for update
  using (has_module_permission('financeiro'))
  with check (has_module_permission('financeiro'));
-- Sem policy de delete (mesmo padrão das demais tabelas financeiras):
-- remover um pagamento é só pelo caminho de remover_pagamento_locacao
-- (security definer).

create trigger rental_payments_apply_test_mode
  before insert on public.rental_payments
  for each row execute function public.apply_test_mode();

-- Converter um registro: teste <-> real. Lista branca de tabelas evita
-- que o nome vindo da tela vire porta de injeção de SQL no format().
create or replace function public.set_record_test_flag(
  p_table text,
  p_id uuid,
  p_is_test boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_admin();

  if p_table not in ('clients','transactions','rentals','calendar_events','mentoring_events','tasks','rental_payments') then
    raise exception 'Tabela não permitida: %', p_table;
  end if;

  execute format('update public.%I set is_test = $1 where id = $2', p_table)
    using p_is_test, p_id;
end;
$$;

-- Converter um cliente e tudo que está pendurado nele.
create or replace function public.set_client_test_flag_cascade(
  p_client_id uuid,
  p_is_test boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_transactions int;
  v_rentals int;
  v_events int;
  v_tasks int;
  v_mentoring int;
  v_rental_payments int;
begin
  perform public.require_admin();

  update public.clients set is_test = p_is_test where id = p_client_id;

  with u as (update public.transactions set is_test = p_is_test where client_id = p_client_id returning 1)
    select count(*) into v_transactions from u;
  with u as (update public.rentals set is_test = p_is_test where client_id = p_client_id returning 1)
    select count(*) into v_rentals from u;
  with u as (update public.calendar_events set is_test = p_is_test where client_id = p_client_id returning 1)
    select count(*) into v_events from u;
  with u as (update public.tasks set is_test = p_is_test where client_id = p_client_id returning 1)
    select count(*) into v_tasks from u;
  -- rental_payments não tem client_id direto: chega pela locação do cliente.
  with u as (
    update public.rental_payments set is_test = p_is_test
    where rental_id in (select id from public.rentals where client_id = p_client_id)
    returning 1
  )
    select count(*) into v_rental_payments from u;

  -- Mentorias não têm client_id: chegam pelo evento de agenda do cliente.
  with u as (
    update public.mentoring_events m set is_test = p_is_test
    where exists (
      select 1 from public.calendar_events e
      where e.id = m.calendar_event_id and e.client_id = p_client_id
    )
    returning 1
  )
  select count(*) into v_mentoring from u;

return jsonb_build_object(
    'transactions',     v_transactions,
    'rentals',          v_rentals,
    'calendar_events',  v_events,
    'tasks',            v_tasks,
    'mentoring_events', v_mentoring,
    'rental_payments',  v_rental_payments
  );
end;
$$;create or replace function public.count_test_data()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'clients',          (select count(*) from public.clients          where is_test),
    'transactions',     (select count(*) from public.transactions     where is_test),
    'rentals',          (select count(*) from public.rentals          where is_test),
    'calendar_events',  (select count(*) from public.calendar_events  where is_test),
    'mentoring_events', (select count(*) from public.mentoring_events where is_test),
    'tasks',            (select count(*) from public.tasks            where is_test),
    'rental_payments',  (select count(*) from public.rental_payments  where is_test)
  );
end;
$$;

create or replace function public.purge_test_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_clients_kept int;
  v_deleted jsonb;
begin
  perform public.require_admin();

  update public.rentals          set transaction_id = null
    where transaction_id in (select id from public.transactions where is_test);
  update public.mentoring_events set transaction_id = null
    where transaction_id in (select id from public.transactions where is_test);
  update public.calendar_events  set taxa_transaction_id = null
    where taxa_transaction_id in (select id from public.transactions where is_test);
  update public.calendar_events  set rental_id = null
    where rental_id in (select id from public.rentals where is_test);
  update public.calendar_events  set mentoring_id = null
    where mentoring_id in (select id from public.mentoring_events where is_test);
  update public.transactions     set rental_id = null
    where rental_id in (select id from public.rentals where is_test);
  update public.transactions     set mentoring_id = null
    where mentoring_id in (select id from public.mentoring_events where is_test);
  update public.mentoring_events set calendar_event_id = null
    where calendar_event_id in (select id from public.calendar_events where is_test);

  with
    d_tasks as (
      delete from public.tasks where is_test returning 1
    ),
    d_transactions as (
      delete from public.transactions where is_test returning 1
    ),
    d_calendar as (
      delete from public.calendar_events where is_test returning 1
    ),
    d_mentoring as (
      delete from public.mentoring_events where is_test returning 1
    ),
    d_rentals as (
      delete from public.rentals where is_test returning 1
    )
  select jsonb_build_object(
    'tasks',            (select count(*) from d_tasks),
    'transactions',     (select count(*) from d_transactions),
    'calendar_events',  (select count(*) from d_calendar),
    'mentoring_events', (select count(*) from d_mentoring),
    'rentals',          (select count(*) from d_rentals)
  ) into v_deleted;

  select count(*) into v_clients_kept
  from public.clients c
  where c.is_test
    and (
      exists (select 1 from public.transactions    t where t.client_id = c.id)
      or exists (select 1 from public.rentals      r where r.client_id = c.id)
      or exists (select 1 from public.calendar_events e where e.client_id = c.id)
    );

  delete from public.client_tags
  where client_id in (
    select c.id from public.clients c
    where c.is_test
      and not exists (select 1 from public.transactions    t where t.client_id = c.id)
      and not exists (select 1 from public.rentals         r where r.client_id = c.id)
      and not exists (select 1 from public.calendar_events e where e.client_id = c.id)
  );

  with d_clients as (
    delete from public.clients c
    where c.is_test
      and not exists (select 1 from public.transactions    t where t.client_id = c.id)
      and not exists (select 1 from public.rentals         r where r.client_id = c.id)
      and not exists (select 1 from public.calendar_events e where e.client_id = c.id)
    returning 1
  )
  select v_deleted || jsonb_build_object(
    'clients',              (select count(*) from d_clients),
    'clientes_preservados', v_clients_kept
  ) into v_result;

  return v_result;
end;
$$;

-- ============================================================
-- HISTÓRICO / AUDITORIA: funções de apoio
-- ============================================================

-- Dinheiro no formato brasileiro. O to_char do Postgres usa os
-- separadores do locale do servidor (americano no Supabase), então a
-- troca abaixo inverte ponto e vírgula com um marcador temporário.
create or replace function public.formatar_reais(p_valor numeric)
returns text
language sql
immutable
as $$
  select 'R$ ' || replace(replace(replace(
           to_char(coalesce(p_valor, 0), 'FM999,999,990.00'),
           ',', '#'), '.', ','), '#', '.');
$$;

-- Escreve no histórico. usuario_nome é resolvido e gravado na hora, não
-- por referência, para o histórico continuar legível mesmo depois que o
-- perfil for removido.
create or replace function public.registrar_movimentacao(
  p_acao text,
  p_entidade text,
  p_entidade_id uuid,
  p_descricao text,
  p_detalhes jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
begin
  select name into v_nome from public.profiles where id = auth.uid();

  insert into public.movimentacoes (
    usuario_id, usuario_nome, acao, entidade, entidade_id, descricao, detalhes
  )
  values (
    auth.uid(),
    coalesce(nullif(trim(v_nome), ''), 'Usuário desconhecido'),
    p_acao,
    p_entidade,
    p_entidade_id,
    p_descricao,
    coalesce(p_detalhes, '{}'::jsonb)
  );
end;
$$;

-- Descreve um registro em uma linha legível, usada para o histórico
-- continuar fazendo sentido depois que o registro descrito não existe mais.
create or replace function public.descrever_registro(
  p_table text,
  p_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_texto text;
begin
  if p_table = 'rentals' then
    select 'Locação ' || coalesce(e.name, 'equipamento') ||
           ' de ' || coalesce(c.name, 'cliente') ||
           ' em ' || to_char(r.event_date, 'DD/MM/YYYY') ||
           ', ' || public.formatar_reais(r.calculated_value) ||
           ' (' || r.shots || ' disparos)'
      into v_texto
      from rentals r
      left join clients c on c.id = r.client_id
      left join equipments e on e.id = r.equipment_id
     where r.id = p_id;

  elsif p_table = 'transactions' then
    select 'Lançamento ' || t.type || ' "' || coalesce(t.description, 'sem descrição') || '"' ||
           ', ' || public.formatar_reais(t.amount) ||
           ' em ' || to_char(t.date, 'DD/MM/YYYY')
      into v_texto
      from transactions t
     where t.id = p_id;

  elsif p_table = 'calendar_events' then
    select 'Evento "' || coalesce(ev.title, 'sem título') || '"' ||
           coalesce(' de ' || c.name, '') ||
           ' em ' || to_char(ev.date_start, 'DD/MM/YYYY')
      into v_texto
      from calendar_events ev
      left join clients c on c.id = ev.client_id
     where ev.id = p_id;

  elsif p_table = 'clients' then
    select 'Cliente ' || coalesce(c.name, 'sem nome') ||
           coalesce(' (' || c.clinic_name || ')', '')
      into v_texto
      from clients c
     where c.id = p_id;

  elsif p_table = 'tasks' then
    select 'Tarefa "' || coalesce(tk.title, 'sem título') || '"' ||
           coalesce(' de ' || c.name, '')
      into v_texto
      from tasks tk
      left join clients c on c.id = tk.client_id
     where tk.id = p_id;

  elsif p_table = 'mentoring_events' then
    select 'Mentoria de ' || coalesce(m.mentee_name, 'sem nome') ||
           ' em ' || to_char(m.date, 'DD/MM/YYYY') ||
           ', ' || public.formatar_reais(m.value)
      into v_texto
      from mentoring_events m
     where m.id = p_id;
  end if;

  return coalesce(v_texto, p_table || ' ' || coalesce(p_id::text, '?'));
end;
$$;

-- Prevê o que uma exclusão vai levar junto, incluindo taxa de
-- compromisso (que vive num lançamento sem rental_id, de propósito —
-- ver comentário da própria função na migration leva-c3a).
create or replace function public.preview_exclusao(
  p_table text,
  p_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_mentoria_id uuid;
  v_tipo entry_type;
  v_evento_taxa uuid;
  v_locacoes int := 0;
  v_lancamentos int := 0;
  v_eventos int := 0;
  v_tarefas int := 0;
  v_taxas int := 0;
  v_valor_taxas numeric := 0;
  v_valor_locacoes numeric := 0;
  v_valor_lancamentos numeric := 0;
  v_itens text[] := '{}';
  v_aviso text := null;
  v_alvo text;
begin
  perform public.require_admin();

  v_alvo := public.descrever_registro(p_table, p_id);

  if p_table = 'rentals' then
    v_locacoes := 1;
    select coalesce(calculated_value, 0) into v_valor_locacoes
      from rentals where id = p_id;
    select count(*), coalesce(sum(amount), 0) into v_lancamentos, v_valor_lancamentos
      from transactions where rental_id = p_id;
    select count(*) into v_eventos from calendar_events where rental_id = p_id;
    select count(*), coalesce(sum(t.amount), 0) into v_taxas, v_valor_taxas
      from calendar_events ev
      join transactions t on t.id = ev.taxa_transaction_id
     where ev.rental_id = p_id;

  elsif p_table = 'transactions' then
    select rental_id, mentoring_id, type into v_rental_id, v_mentoria_id, v_tipo
      from transactions where id = p_id;

    -- Despesa (saída) ligada a uma locação é um lançamento próprio: sai
    -- sozinha, sem levar a locação junto. Só a ENTRADA da locação (o
    -- valor cobrado e seus pagamentos) faz a exclusão subir para ela.
    if v_rental_id is not null and v_tipo <> 'saida' then
      return public.preview_exclusao('rentals', v_rental_id)
             || jsonb_build_object('aviso',
                'Este lançamento pertence a uma locação. Apagar vai apagar a locação inteira, junto com o evento da agenda.');
    elsif v_mentoria_id is not null then
      return public.preview_exclusao('mentoring_events', v_mentoria_id)
             || jsonb_build_object('aviso',
                'Este lançamento pertence a uma mentoria. Apagar vai apagar a mentoria inteira.');
    end if;

    select id into v_evento_taxa from calendar_events where taxa_transaction_id = p_id limit 1;

    v_lancamentos := 1;
    select coalesce(amount, 0) into v_valor_lancamentos from transactions where id = p_id;

    if v_evento_taxa is not null then
      v_aviso := 'Este lançamento é a taxa de compromisso de um agendamento. Apagar vai deixar a taxa daquele agendamento como pendente de novo.';
    end if;
    if v_rental_id is not null and v_tipo = 'saida' then
      v_aviso := 'Esta despesa está ligada a uma locação. Apagar remove só a despesa; a locação continua como está.';
    end if;

  elsif p_table = 'calendar_events' then
    select rental_id, mentoring_id into v_rental_id, v_mentoria_id
      from calendar_events where id = p_id;

    if v_rental_id is not null then
      return public.preview_exclusao('rentals', v_rental_id)
             || jsonb_build_object('aviso',
                'Este evento pertence a uma locação. Apagar vai apagar a locação inteira, junto com o lançamento financeiro.');
    elsif v_mentoria_id is not null then
      return public.preview_exclusao('mentoring_events', v_mentoria_id)
             || jsonb_build_object('aviso',
                'Este evento pertence a uma mentoria. Apagar vai apagar a mentoria inteira.');
    end if;

    v_eventos := 1;
    select count(*), coalesce(sum(t.amount), 0) into v_taxas, v_valor_taxas
      from calendar_events ev
      join transactions t on t.id = ev.taxa_transaction_id
     where ev.id = p_id;

  elsif p_table = 'mentoring_events' then
    select count(*), coalesce(sum(amount), 0) into v_lancamentos, v_valor_lancamentos
      from transactions
     where mentoring_id = p_id
        or id = (select transaction_id from mentoring_events where id = p_id);
    select count(*) into v_eventos
      from calendar_events
     where mentoring_id = p_id
        or id = (select calendar_event_id from mentoring_events where id = p_id);

  elsif p_table = 'clients' then
    select count(*), coalesce(sum(calculated_value), 0) into v_locacoes, v_valor_locacoes
      from rentals where client_id = p_id;
    select count(*) into v_eventos from calendar_events where client_id = p_id;
    select count(*) into v_tarefas from tasks where client_id = p_id;
    select count(*), coalesce(sum(amount), 0) into v_lancamentos, v_valor_lancamentos
      from transactions
     where client_id = p_id
        or rental_id in (select id from rentals where client_id = p_id);
    select count(*), coalesce(sum(t.amount), 0) into v_taxas, v_valor_taxas
      from calendar_events ev
      join transactions t on t.id = ev.taxa_transaction_id
     where ev.client_id = p_id
       and coalesce(t.client_id, '00000000-0000-0000-0000-000000000000'::uuid) <> p_id
       and t.rental_id is null;

  elsif p_table = 'tasks' then
    v_tarefas := 1;

  else
    raise exception 'Tabela não permitida: %', p_table;
  end if;

  v_lancamentos := v_lancamentos + coalesce(v_taxas, 0);
  v_valor_lancamentos := coalesce(v_valor_lancamentos, 0) + coalesce(v_valor_taxas, 0);

  if v_locacoes > 0 then
    v_itens := v_itens || (v_locacoes || (case when v_locacoes = 1 then ' locação' else ' locações' end));
  end if;
  if v_eventos > 0 then
    v_itens := v_itens || (v_eventos || (case when v_eventos = 1 then ' evento da agenda' else ' eventos da agenda' end));
  end if;
  if v_lancamentos > 0 then
    v_itens := v_itens || (v_lancamentos || (case when v_lancamentos = 1 then ' lançamento financeiro' else ' lançamentos financeiros' end));
  end if;
  if v_taxas > 0 then
    v_itens := v_itens || ('incluindo ' || public.formatar_reais(v_valor_taxas) || ' de taxa de compromisso');
  end if;
  if v_tarefas > 0 then
    v_itens := v_itens || (v_tarefas || (case when v_tarefas = 1 then ' tarefa' else ' tarefas' end));
  end if;

  return jsonb_build_object(
    'tabela', p_table,
    'id', p_id,
    'alvo', v_alvo,
    'locacoes', v_locacoes,
    'eventos', v_eventos,
    'lancamentos', v_lancamentos,
    'tarefas', v_tarefas,
    'taxas', v_taxas,
    'valor_taxas', round(coalesce(v_valor_taxas, 0), 2),
    'valor_locacoes', round(coalesce(v_valor_locacoes, 0), 2),
    'valor_lancamentos', round(coalesce(v_valor_lancamentos, 0), 2),
    'itens', to_jsonb(v_itens),
    'aviso', v_aviso
  );
end;
$$;

grant execute on function public.preview_exclusao to authenticated;
-- Cascata de uma locação: quebra os ciclos de chave estrangeira (com a
-- transação, com a taxa) antes de apagar, na ordem que o banco permite.
create or replace function public.excluir_locacao_cascata(p_rental_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_taxas uuid[];
begin
  perform public.require_admin();

  update rentals set transaction_id = null where id = p_rental_id;

  select array_agg(taxa_transaction_id) into v_taxas
    from calendar_events
   where rental_id = p_rental_id and taxa_transaction_id is not null;

  update calendar_events set taxa_transaction_id = null where rental_id = p_rental_id;

  update mentoring_events set calendar_event_id = null
   where calendar_event_id in (select id from calendar_events where rental_id = p_rental_id);
  update mentoring_events set transaction_id = null
   where transaction_id in (select id from transactions where rental_id = p_rental_id);

  delete from calendar_events where rental_id = p_rental_id;
  delete from transactions    where rental_id = p_rental_id;
  if v_taxas is not null then
    delete from transactions where id = any(v_taxas);
  end if;
  delete from rentals where id = p_rental_id;
end;
$$;

-- Cascata de uma mentoria.
create or replace function public.excluir_mentoria_cascata(p_mentoria_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_evento_id uuid;
  v_transacao_id uuid;
begin
  perform public.require_admin();

  select calendar_event_id, transaction_id into v_evento_id, v_transacao_id
    from mentoring_events where id = p_mentoria_id;

  -- Quebra os dois ciclos da mentoria antes de apagar qualquer coisa.
  update mentoring_events set calendar_event_id = null, transaction_id = null
   where id = p_mentoria_id;
  update calendar_events set mentoring_id = null where mentoring_id = p_mentoria_id;
  update transactions    set mentoring_id = null where mentoring_id = p_mentoria_id;

  delete from calendar_events where id = v_evento_id;
  delete from transactions    where id = v_transacao_id;
  delete from mentoring_events where id = p_mentoria_id;
end;
$$;

-- A exclusão em si: cascata real, só admin, com registro no histórico.
-- Trata a taxa de compromisso nos três casos em que ela pode aparecer:
-- apagar o lançamento dela sozinho (volta a pendente), apagar o
-- agendamento (o lançamento vai junto), ou apagar o cliente (idem, em
-- lote).
-- Cliente com movimentos (locação, lançamento, agendamento, mentoria,
-- crédito, contrato, planejamento ou login de cliente) não se exclui;
-- cliente de modo teste só com movimentos de teste (decisão do dono,
-- 26/10/2026; migration 2026-10-26-bloquear-exclusao-cliente-com-movimentos.sql).
create or replace function public.delete_record_forever(
  p_table text,
  p_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_descricao text;
  v_detalhes jsonb;
  v_rental_id uuid;
  v_mentoria_id uuid;
  v_tipo entry_type;
  v_evento_taxa uuid;
  v_taxas uuid[];
  v_cliente_teste boolean;
  v_n_locacoes int;
  v_n_lancamentos int;
  v_n_agendamentos int;
  v_n_mentorias int;
  v_n_creditos int;
  v_n_contratos int;
  v_n_planejamentos int;
  v_n_logins int;
  v_partes text[] := '{}';
begin
  perform public.require_admin();

  v_descricao := public.descrever_registro(p_table, p_id);
  v_detalhes  := public.preview_exclusao(p_table, p_id);

  if p_table = 'rentals' then
    perform public.excluir_locacao_cascata(p_id);

  elsif p_table = 'transactions' then
    select rental_id, mentoring_id, type into v_rental_id, v_mentoria_id, v_tipo
      from transactions where id = p_id;

    -- Despesa (saída) ligada a uma locação sai sozinha; só a entrada da
    -- locação leva a locação inteira junto (mesma regra do preview).
    if v_rental_id is not null and v_tipo <> 'saida' then
      perform public.excluir_locacao_cascata(v_rental_id);
    elsif v_mentoria_id is not null then
      perform public.excluir_mentoria_cascata(v_mentoria_id);
    else
      select id into v_evento_taxa from calendar_events where taxa_transaction_id = p_id limit 1;
      if v_evento_taxa is not null then
        update calendar_events
           set taxa_transaction_id = null,
               taxa_status = 'pendente',
               taxa_valor = coalesce(taxa_valor, public.valor_taxa_atual())
         where id = v_evento_taxa;
      end if;

      update rentals          set transaction_id = null where transaction_id = p_id;
      update mentoring_events set transaction_id = null where transaction_id = p_id;
      delete from transactions where id = p_id;
    end if;

  elsif p_table = 'calendar_events' then
    select rental_id, mentoring_id into v_rental_id, v_mentoria_id
      from calendar_events where id = p_id;

    if v_rental_id is not null then
      perform public.excluir_locacao_cascata(v_rental_id);
    elsif v_mentoria_id is not null then
      perform public.excluir_mentoria_cascata(v_mentoria_id);
    else
      update mentoring_events set calendar_event_id = null where calendar_event_id = p_id;
      select taxa_transaction_id into v_evento_taxa from calendar_events where id = p_id;
      update calendar_events set taxa_transaction_id = null where id = p_id;
      delete from calendar_events where id = p_id;
      if v_evento_taxa is not null then
        delete from transactions where id = v_evento_taxa;
      end if;
    end if;

  elsif p_table = 'mentoring_events' then
    perform public.excluir_mentoria_cascata(p_id);

  elsif p_table = 'tasks' then
    delete from tasks where id = p_id;

  elsif p_table = 'clients' then
    -- Trava (decisão do dono, 26/10/2026): cliente com movimentos não se
    -- exclui. Cliente real: conta tudo. Cliente de teste: conta só o que
    -- for real (o de teste sai junto, como sempre saiu).
    select coalesce(is_test, false) into v_cliente_teste from clients where id = p_id;
    v_cliente_teste := coalesce(v_cliente_teste, false);

    select count(*) into v_n_locacoes
      from rentals r
     where r.client_id = p_id
       and (not v_cliente_teste or not r.is_test);

    select count(*) into v_n_lancamentos
      from transactions t
     where (t.client_id = p_id
            or t.rental_id in (select id from rentals where client_id = p_id)
            or t.id in (select taxa_transaction_id from calendar_events
                         where client_id = p_id and taxa_transaction_id is not null))
       and (not v_cliente_teste or not t.is_test);

    select count(*) into v_n_agendamentos
      from calendar_events e
     where e.client_id = p_id
       and (not v_cliente_teste or not e.is_test);

    select count(*) into v_n_mentorias
      from mentoring_events m
     where (m.calendar_event_id in (select id from calendar_events where client_id = p_id)
            or m.id in (select mentoring_id from calendar_events
                         where client_id = p_id and mentoring_id is not null)
            or m.transaction_id in (select id from transactions where client_id = p_id)
            or m.id in (select mentoring_id from transactions
                         where client_id = p_id and mentoring_id is not null))
       and (not v_cliente_teste or not m.is_test);

    select count(*) into v_n_creditos
      from creditos_cliente c
     where c.client_id = p_id
       and (not v_cliente_teste
            or not (exists (select 1 from rentals r where r.id = c.rental_id and r.is_test)
                    or exists (select 1 from transactions t where t.id = c.transaction_id and t.is_test)));

    select count(*) into v_n_contratos
      from contratos_emitidos ce
     where ce.client_id = p_id
       and (not v_cliente_teste or not ce.is_test);

    select count(*) into v_n_planejamentos
      from planejamentos pl
     where pl.client_id = p_id
       and (not v_cliente_teste
            or not exists (select 1 from calendar_events e
                            where e.id = pl.calendar_event_id and e.is_test));

    select count(*) into v_n_logins
      from profiles pr
     where pr.cliente_id = p_id;

    if v_n_locacoes > 0 then
      v_partes := v_partes || format('%s %s', v_n_locacoes, case when v_n_locacoes = 1 then 'locação' else 'locações' end);
    end if;
    if v_n_lancamentos > 0 then
      v_partes := v_partes || format('%s %s', v_n_lancamentos, case when v_n_lancamentos = 1 then 'lançamento' else 'lançamentos' end);
    end if;
    if v_n_agendamentos > 0 then
      v_partes := v_partes || format('%s %s', v_n_agendamentos, case when v_n_agendamentos = 1 then 'agendamento' else 'agendamentos' end);
    end if;
    if v_n_mentorias > 0 then
      v_partes := v_partes || format('%s %s', v_n_mentorias, case when v_n_mentorias = 1 then 'mentoria' else 'mentorias' end);
    end if;
    if v_n_creditos > 0 then
      v_partes := v_partes || format('%s %s', v_n_creditos, case when v_n_creditos = 1 then 'movimento de crédito' else 'movimentos de crédito' end);
    end if;
    if v_n_contratos > 0 then
      v_partes := v_partes || format('%s %s', v_n_contratos, case when v_n_contratos = 1 then 'contrato emitido' else 'contratos emitidos' end);
    end if;
    if v_n_planejamentos > 0 then
      v_partes := v_partes || format('%s %s', v_n_planejamentos, case when v_n_planejamentos = 1 then 'planejamento' else 'planejamentos' end);
    end if;
    if v_n_logins > 0 then
      v_partes := v_partes || 'login de acesso ao Planejador'::text;
    end if;

    if cardinality(v_partes) > 0 then
      if v_cliente_teste then
        raise exception 'Este cliente de teste tem movimentos reais (%) e não pode ser excluído. Resolva os movimentos reais antes, ou deixe o cadastro como está.',
          array_to_string(v_partes, ', ');
      else
        raise exception 'Este cliente tem movimentos (%) e não pode ser excluído. Cancele ou resolva os movimentos antes, ou deixe o cadastro como está.',
          array_to_string(v_partes, ', ');
      end if;
    end if;

    -- Daqui para baixo só chega lead puro ou cliente de teste com
    -- movimentos só de teste. Contrato e planejamento (de teste) saem
    -- antes: o contrato prende a locação e o cliente.
    delete from contratos_emitidos where client_id = p_id;
    delete from planejamentos      where client_id = p_id;

    update rentals set transaction_id = null where client_id = p_id;

    update mentoring_events set calendar_event_id = null
     where calendar_event_id in (select id from calendar_events where client_id = p_id);
    update mentoring_events set transaction_id = null
     where transaction_id in (
       select id from transactions
        where client_id = p_id
           or rental_id in (select id from rentals where client_id = p_id)
     );

    select array_agg(taxa_transaction_id) into v_taxas
      from calendar_events
     where client_id = p_id and taxa_transaction_id is not null;

    update calendar_events set taxa_transaction_id = null where client_id = p_id;

    delete from calendar_events where client_id = p_id;
    delete from transactions
     where client_id = p_id
        or rental_id in (select id from rentals where client_id = p_id)
        or id = any(coalesce(v_taxas, '{}'::uuid[]));
    delete from rentals     where client_id = p_id;
    delete from client_tags where client_id = p_id;
    delete from tasks       where client_id = p_id;
    delete from clients     where id = p_id;

  else
    raise exception 'Tabela não permitida: %', p_table;
  end if;

  perform public.registrar_movimentacao(
    'excluido', p_table, p_id, v_descricao, v_detalhes
  );
end;
$$;

revoke execute on function public.delete_record_forever(text, uuid) from public, anon;
grant execute on function public.delete_record_forever(text, uuid) to authenticated, service_role;

-- ============================================================
-- CICLO DE STATUS DO AGENDAMENTO
-- ============================================================
create or replace function public.confirmar_agendamento(
  p_event_id uuid,
  p_confirmado boolean default true
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status event_status_type;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar agendamentos.';
  end if;

  select status into v_status from calendar_events where id = p_event_id;

  if v_status is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Este agendamento está cancelado. Reative-o antes de confirmar.';
  end if;

  update calendar_events set confirmed = p_confirmado where id = p_event_id;

  perform public.registrar_movimentacao(
    case when p_confirmado then 'confirmado' else 'desconfirmado' end,
    'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    '{}'::jsonb
  );
end;
$$;

grant execute on function public.confirmar_agendamento to authenticated;

-- Reagendar: tira da data antiga e põe na nova. Move a locação vinculada
-- junto (e o lançamento financeiro, se existir), para agenda e
-- financeiro não divergirem. A checagem amigável roda antes da
-- constraint de exclusão (rede de segurança final), para a mensagem
-- dizer de quem é a data em vez do código cru do Postgres.
drop function if exists public.reagendar_agendamento(uuid, date);

create or replace function public.reagendar_agendamento(
  p_event_id uuid,
  p_nova_data date,
  p_nova_data_fim date default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_data_antiga date;
  v_fim_antigo date;
  v_nova_fim date;
  v_equipment_id uuid;
  v_rental_id uuid;
  v_status event_status_type;
  v_ocupante text;
  v_ocupante_de date;
  v_ocupante_ate date;
  v_mudou_inicio boolean;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para reagendar.';
  end if;

  select date_start, date_end, equipment_id, rental_id, status
    into v_data_antiga, v_fim_antigo, v_equipment_id, v_rental_id, v_status
    from calendar_events where id = p_event_id;

  if v_data_antiga is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Este agendamento está cancelado e não pode ser reagendado.';
  end if;

  -- Sem data final informada, o período se mantém com a mesma duração.
  v_nova_fim := coalesce(p_nova_data_fim, p_nova_data + (v_fim_antigo - v_data_antiga));
  if v_nova_fim < p_nova_data then
    raise exception 'A data final do período não pode ser antes da data inicial.';
  end if;
  if p_nova_data = v_data_antiga and v_nova_fim = v_fim_antigo then
    raise exception 'A data nova é igual à atual.';
  end if;
  v_mudou_inicio := p_nova_data <> v_data_antiga;

  if v_equipment_id is not null then
    select coalesce(c.name, ev.title), ev.date_start, ev.date_end
      into v_ocupante, v_ocupante_de, v_ocupante_ate
      from calendar_events ev
      left join clients c on c.id = ev.client_id
     where ev.equipment_id = v_equipment_id
       and ev.status <> 'cancelada'
       and ev.id <> p_event_id
       and daterange(ev.date_start, ev.date_end, '[]') && daterange(p_nova_data, v_nova_fim, '[]')
     limit 1;

    if v_ocupante is not null then
      raise exception 'O equipamento já está reservado de % a % para %.',
        to_char(v_ocupante_de, 'DD/MM/YYYY'), to_char(v_ocupante_ate, 'DD/MM/YYYY'), v_ocupante;
    end if;
  end if;

  -- A locação é atualizada ANTES do evento: o gatilho que copia a data do
  -- evento para a locação rodaria com a data final antiga e a restrição
  -- (data final >= data inicial) barraria o reagendamento de um período.
  -- A marca de reagendado só vale quando o início mudou (mudar só a data
  -- final é ajustar o período, não reagendar).
  if v_rental_id is not null then
    update rentals
       set event_date = p_nova_data,
           event_date_end = case when v_nova_fim > p_nova_data then v_nova_fim else null end,
           rescheduled = rescheduled or v_mudou_inicio,
           rescheduled_at = case when v_mudou_inicio then now() else rescheduled_at end
     where id = v_rental_id;

    -- Só o lançamento de deslocamento acompanha a data do evento. Pagamentos
    -- guardam o dia em que o dinheiro entrou e despesas têm a própria data:
    -- reagendar não mexe nelas.
    if v_mudou_inicio then
      update transactions
         set date = p_nova_data
       where id = (select deslocamento_transaction_id from rentals where id = v_rental_id);
    end if;
  end if;

  update calendar_events
     set date_start = p_nova_data,
         date_end   = v_nova_fim,
         rescheduled = rescheduled or v_mudou_inicio,
         rescheduled_at = case when v_mudou_inicio then now() else rescheduled_at end
   where id = p_event_id;

  perform public.registrar_movimentacao(
    case when v_mudou_inicio then 'reagendado' else 'editado' end,
    'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    jsonb_build_object(
      'acao_detalhada', case when v_mudou_inicio then 'reagendado' else 'período alterado' end,
      'data_antiga', to_char(v_data_antiga, 'DD/MM/YYYY'),
      'data_nova',   to_char(p_nova_data, 'DD/MM/YYYY'),
      'fim_antigo',  to_char(v_fim_antigo, 'DD/MM/YYYY'),
      'fim_novo',    to_char(v_nova_fim, 'DD/MM/YYYY')
    )
  );

exception
  when exclusion_violation then
    raise exception 'O equipamento já está reservado no período de % a %.',
      to_char(p_nova_data, 'DD/MM/YYYY'), to_char(v_nova_fim, 'DD/MM/YYYY');
end;
$$;

grant execute on function public.reagendar_agendamento to authenticated;

-- Qualquer caminho que mude a data de uma locação (hoje: update_rental,
-- pela tela "Editar locação") passa a deixar gravado quando isso
-- aconteceu. Se quem fez a mudança já gravou rescheduled_at na mesma
-- operação (reagendar_agendamento), o gatilho não mexe.
create or replace function public.trg_rentals_marca_reagendamento()
returns trigger
language plpgsql
as $$
begin
  if new.event_date is distinct from old.event_date
     and new.rescheduled_at is not distinct from old.rescheduled_at then
    new.rescheduled := true;
    new.rescheduled_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists rentals_marca_reagendamento on public.rentals;
create trigger rentals_marca_reagendamento
  before update of event_date on public.rentals
  for each row execute function public.trg_rentals_marca_reagendamento();

-- Marcar como realizado (o procedimento aconteceu) e desfazer. Não diz
-- nada sobre pagamento — ver marcar_locacao_paga/rentals.pago, é essa a
-- separação que permite uma locação ficar "a receber".
create or replace function public.marcar_realizada(
  p_rental_id uuid,
  p_realizada boolean default true
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status event_status_type;
  v_data date;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar locações.';
  end if;

  select status, event_date into v_status, v_data from rentals where id = p_rental_id;

  if v_status is null then
    raise exception 'Locação não encontrada.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Esta locação está cancelada.';
  end if;

  if p_realizada and v_data > public.hoje_local() then
    raise exception 'Esta locação é do dia %. Não dá para marcar como realizada antes de acontecer.',
      to_char(v_data, 'DD/MM/YYYY');
  end if;

  update rentals
     set status = case when p_realizada then 'realizada' else 'confirmada' end::event_status_type
   where id = p_rental_id;

  update calendar_events
     set status = case when p_realizada then 'realizada' else 'confirmada' end::event_status_type
   where rental_id = p_rental_id;

  perform public.registrar_movimentacao(
    case when p_realizada then 'realizado' else 'realizacao_desfeita' end,
    'rentals', p_rental_id,
    public.descrever_registro('rentals', p_rental_id),
    jsonb_build_object('status_novo', case when p_realizada then 'realizada' else 'confirmada' end)
  );
end;
$$;

grant execute on function public.marcar_realizada to authenticated;

-- Cancelar um agendamento. Recusa se a locação vinculada já foi paga
-- (desfaça o pagamento antes, para o caixa não ficar com receita de
-- algo cancelado). Taxa paga vira perdida: o valor fica com a casa e
-- não gera crédito. Guarda o status de antes do cancelamento dentro do
-- próprio registro de movimentação (status_anterior), para
-- reativar_agendamento saber para onde voltar (leva E parte 2).
create or replace function public.cancelar_agendamento(
  p_event_id uuid,
  p_motivo text default null,
  p_no_show boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_status event_status_type;
  v_taxa text;
  v_descricao text;
  v_pago boolean;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para cancelar agendamentos.';
  end if;

  select rental_id, status, taxa_status into v_rental_id, v_status, v_taxa
    from calendar_events where id = p_event_id;

  if v_status is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Este agendamento já está cancelado.';
  end if;

  if v_rental_id is not null then
    select pago into v_pago from rentals where id = v_rental_id;
    if v_pago then
      raise exception 'Esta locação já foi paga. Desfaça o pagamento antes de cancelar, para o caixa não ficar com receita de algo cancelado.';
    end if;
  end if;

  v_descricao := public.descrever_registro('calendar_events', p_event_id);

  update calendar_events
     set status = 'cancelada',
         cancellation_reason = nullif(trim(p_motivo), ''),
         no_show = coalesce(p_no_show, false)
   where id = p_event_id;
  -- rentals.status/cancellation_reason/no_show são sincronizados sozinhos
  -- pelo trigger trg_sync_rental_from_calendar_event (leva R + S).

  if v_taxa = 'paga' then
    update calendar_events set taxa_status = 'perdida' where id = p_event_id;
    perform public.registrar_movimentacao(
      'taxa_perdida', 'calendar_events', p_event_id, v_descricao,
      jsonb_build_object('motivo', 'agendamento cancelado após a taxa ter sido paga')
    );
  end if;

  -- Leva O: taxa perdida deixa de contar como crédito, então o saldo da
  -- locação (se houver) precisa ser recalculado.
  if v_rental_id is not null then
    perform public.recalcular_pagamento_locacao(v_rental_id);
  end if;

  perform public.registrar_movimentacao(
    'cancelado', 'calendar_events', p_event_id, v_descricao,
    jsonb_build_object(
      'motivo', coalesce(nullif(trim(p_motivo), ''), 'não informado'),
      'no_show', coalesce(p_no_show, false),
      'taxa', coalesce(v_taxa, 'nao_aplica'),
      'status_anterior', v_status
    )
  );
end;
$$;

grant execute on function public.cancelar_agendamento to authenticated;

-- Leva S: atalho para quem só tem o id da locação (EditarLocacaoModal),
-- acha o evento de agenda vinculado (rental_id é único desde a leva R) e
-- delega para cancelar_agendamento, sem duplicar nenhuma regra de
-- negócio.
create or replace function public.cancelar_locacao(
  p_rental_id uuid,
  p_motivo text default null,
  p_no_show boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event_id uuid;
begin
  select id into v_event_id from calendar_events where rental_id = p_rental_id;
  if v_event_id is null then
    raise exception 'Locação sem evento de agenda vinculado (id %).', p_rental_id;
  end if;
  perform public.cancelar_agendamento(v_event_id, p_motivo, p_no_show);
end;
$$;

grant execute on function public.cancelar_locacao to authenticated;

-- Reativar um agendamento cancelado. Devolve o status de antes do
-- cancelamento (lido da movimentação mais recente, leva E parte 2) em
-- vez de sempre 'confirmada' — um agendamento já realizado que foi
-- cancelado por engano volta a 'realizada', não regride no tempo. Só
-- devolve a taxa perdida para paga se o lançamento dela ainda existir.
create or replace function public.reativar_agendamento(p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_equipment_id uuid;
  v_equipment_status text;
  v_data date;
  v_ocupante text;
  v_taxa text;
  v_taxa_transacao uuid;
  v_status_anterior event_status_type;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para reativar agendamentos.';
  end if;

  select rental_id, equipment_id, date_start, taxa_status, taxa_transaction_id
    into v_rental_id, v_equipment_id, v_data, v_taxa, v_taxa_transacao
    from calendar_events where id = p_event_id and status = 'cancelada';

  if v_data is null then
    raise exception 'Agendamento não encontrado ou não está cancelado.';
  end if;

  if v_equipment_id is not null then
    -- Leva T: o equipamento podia estar ativo quando foi cancelado e
    -- ter ido para manutenção depois — não deixa reativar nesse caso.
    select status into v_equipment_status from equipments where id = v_equipment_id;
    if v_equipment_status = 'manutencao' then
      raise exception 'Não dá para reativar: o equipamento está em manutenção no momento.';
    end if;

    select coalesce(c.name, ev.title) into v_ocupante
      from calendar_events ev
      left join clients c on c.id = ev.client_id
     where ev.equipment_id = v_equipment_id
       and ev.status <> 'cancelada'
       and ev.id <> p_event_id
       and daterange(ev.date_start, ev.date_end, '[]') && daterange(v_data, v_data, '[]')
     limit 1;

    if v_ocupante is not null then
      raise exception 'Não dá para reativar: o equipamento já foi reservado em % para %. Reagende para outra data.',
        to_char(v_data, 'DD/MM/YYYY'), v_ocupante;
    end if;
  end if;

  select (detalhes->>'status_anterior')::event_status_type
    into v_status_anterior
    from movimentacoes
   where entidade = 'calendar_events' and entidade_id = p_event_id and acao = 'cancelado'
   order by ocorrido_em desc
   limit 1;

  if v_status_anterior is null or v_status_anterior = 'cancelada' then
    v_status_anterior := 'confirmada';
  end if;

  update calendar_events
     set status = v_status_anterior,
         confirmed = false,
         cancellation_reason = null,
         no_show = false
   where id = p_event_id;
  if v_rental_id is not null then
    update rentals
       set status = v_status_anterior,
           cancellation_reason = null,
           no_show = false
     where id = v_rental_id;
  end if;

  if v_taxa = 'perdida' and v_taxa_transacao is not null then
    update calendar_events set taxa_status = 'paga' where id = p_event_id;
    perform public.registrar_movimentacao(
      'taxa_paga', 'calendar_events', p_event_id,
      public.descrever_registro('calendar_events', p_event_id),
      jsonb_build_object('motivo', 'agendamento reativado; a taxa paga volta a valer como crédito')
    );
  end if;

  -- Leva O: taxa que voltou a valer como crédito muda o saldo da locação.
  if v_rental_id is not null then
    perform public.recalcular_pagamento_locacao(v_rental_id);
  end if;

  perform public.registrar_movimentacao(
    'editado', 'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('acao_detalhada', 'agendamento reativado', 'status_restaurado', v_status_anterior)
  );
end;
$$;

grant execute on function public.reativar_agendamento to authenticated;

-- Leva T (E3): troca o status de um equipamento (ativo/manutencao) e
-- registra em movimentacoes. É a única função que escreve em
-- equipments.status — sem ela, não havia nenhuma UI para mudar esse
-- valor, e a manutenção nunca bloqueava nada de verdade.
create or replace function public.definir_status_equipamento(
  p_equipment_id uuid,
  p_status text,
  p_motivo text default null,
  p_previsto_fim date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_status_atual text;
  v_detalhes jsonb;
  v_hoje date := public.hoje_local();
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar o status de equipamentos.';
  end if;

  if p_status not in ('ativo', 'manutencao') then
    raise exception 'Status inválido: %. Use ''ativo'' ou ''manutencao''.', p_status;
  end if;

  if p_status = 'manutencao' and p_previsto_fim is not null and p_previsto_fim < current_date then
    raise exception 'A previsão de retorno não pode ser uma data no passado.';
  end if;

  select name, status into v_nome, v_status_atual from equipments where id = p_equipment_id;
  if v_nome is null then
    raise exception 'Equipamento não encontrado (id %).', p_equipment_id;
  end if;

  if p_status = 'ativo' then
    delete from bloqueios_equipamento
     where equipment_id = p_equipment_id and tipo = 'manutencao'
       and data_inicio = v_hoje;
    update bloqueios_equipamento set data_fim = v_hoje - 1
     where equipment_id = p_equipment_id and tipo = 'manutencao'
       and data_inicio < v_hoje and data_fim >= v_hoje;
  end if;

  if v_status_atual = p_status then
    return;
  end if;

  update equipments
     set status = p_status,
         status_motivo = case when p_status = 'manutencao' then nullif(trim(p_motivo), '') else null end,
         status_desde = now(),
         status_previsto_fim = case when p_status = 'manutencao' then p_previsto_fim else null end
   where id = p_equipment_id;

  v_detalhes := jsonb_build_object('motivo', coalesce(nullif(trim(p_motivo), ''), 'não informado'));
  if p_status = 'manutencao' and p_previsto_fim is not null then
    v_detalhes := v_detalhes || jsonb_build_object('previsto_fim', to_char(p_previsto_fim, 'DD/MM/YYYY'));
  end if;

  perform public.registrar_movimentacao(
    case p_status when 'manutencao' then 'manutencao_iniciada' else 'manutencao_finalizada' end,
    'equipments', p_equipment_id, 'Equipamento ' || v_nome,
    v_detalhes
  );
end;
$$;

grant execute on function public.definir_status_equipamento to authenticated;

-- Leva U: devolve para 'ativo' todo equipamento cuja previsão de
-- retorno já venceu. Chamada tanto pelo trigger de coerência (Agenda)
-- quanto pela tela de Equipamentos, já que não há job agendado nesse
-- projeto — este é o "cron sob demanda".
create or replace function public.aplicar_previsoes_manutencao_vencidas()
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_equip record;
begin
  if not (public.has_module_permission('equipamentos') or public.has_module_permission('agenda')) then
    return;
  end if;

  for v_equip in
    select id, name from equipments
     where status = 'manutencao'
       and status_previsto_fim is not null
       and status_previsto_fim <= public.hoje_local()
  loop
    update equipments
       set status = 'ativo',
           status_motivo = null,
           status_desde = now(),
           status_previsto_fim = null
     where id = v_equip.id;

    perform public.registrar_movimentacao(
      'manutencao_finalizada', 'equipments', v_equip.id, 'Equipamento ' || v_equip.name,
      jsonb_build_object('motivo', 'retorno automático: a previsão de volta foi atingida')
    );
  end loop;

  for v_equip in select id from equipments loop
    perform public.sincronizar_manutencao_por_bloqueio(v_equip.id);
  end loop;
end;
$$;

grant execute on function public.aplicar_previsoes_manutencao_vencidas to authenticated;

-- Leva U: botão "Adiar" do aviso que aparece 2 dias antes da previsão.
create or replace function public.adiar_previsao_manutencao(
  p_equipment_id uuid,
  p_nova_previsao date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_status_atual text;
  v_hoje date := public.hoje_local();
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar a previsão de manutenção.';
  end if;

  if p_nova_previsao < current_date then
    raise exception 'A nova previsão não pode ser uma data no passado.';
  end if;

  select name, status into v_nome, v_status_atual from equipments where id = p_equipment_id;
  if v_nome is null then
    raise exception 'Equipamento não encontrado (id %).', p_equipment_id;
  end if;
  if v_status_atual <> 'manutencao' then
    raise exception 'Este equipamento não está em manutenção no momento.';
  end if;

  update bloqueios_equipamento set data_fim = greatest(p_nova_previsao - 1, data_inicio)
   where equipment_id = p_equipment_id and tipo = 'manutencao'
     and data_inicio <= v_hoje and data_fim >= v_hoje;

  update equipments set status_previsto_fim = p_nova_previsao where id = p_equipment_id;

  perform public.registrar_movimentacao(
    'editado', 'equipments', p_equipment_id, 'Equipamento ' || v_nome,
    jsonb_build_object('acao_detalhada', 'Previsão de retorno adiada para ' || to_char(p_nova_previsao, 'DD/MM/YYYY'))
  );
end;
$$;

grant execute on function public.adiar_previsao_manutencao to authenticated;

-- Agendamentos de um cliente, para a ficha do lead: tudo que a tela
-- precisa para desenhar os botões, numa função só.
drop function if exists public.agendamentos_do_cliente(uuid);

create or replace function public.agendamentos_do_cliente(p_client_id uuid)
returns table(
  event_id uuid, rental_id uuid, equipamento text, data date, status text,
  confirmado boolean, valor numeric, disparos integer, situacao text,
  taxa_status text, taxa_valor numeric, pago boolean, pago_em date,
  cancellation_reason text, no_show boolean, reagendado boolean
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select
    ev.id,
    ev.rental_id,
    coalesce(eq.name, ev.title),
    ev.date_start,
    ev.status::text,
    ev.confirmed,
    coalesce(r.calculated_value, ev.value),
    r.shots,
    case
      when ev.status = 'cancelada'  then 'cancelado'
      when ev.status = 'realizada'  then 'realizado'
      when ev.confirmed             then 'confirmado'
      else 'agendado'
    end,
    ev.taxa_status,
    ev.taxa_valor,
    coalesce(r.pago, false),
    r.pago_em,
    ev.cancellation_reason,
    ev.no_show,
    coalesce(ev.rescheduled, false) or coalesce(r.rescheduled, false)
  from calendar_events ev
  left join equipments eq on eq.id = ev.equipment_id
  left join rentals r on r.id = ev.rental_id
  where public.has_module_permission('clientes')
    and ev.client_id = p_client_id
  order by ev.date_start desc;
$$;

grant execute on function public.agendamentos_do_cliente to authenticated;

-- ============================================================
-- TAXA DE COMPROMISSO
-- ============================================================

-- Valor da taxa configurado (settings.reservation_fee, com fallback).
create or replace function public.valor_taxa_atual()
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select reservation_fee from settings where id = true), 250.00);
$$;

-- Definir a taxa de um agendamento. Marcar como paga cria o lançamento
-- da taxa. Voltar para pendente ou nao_aplica apaga esse lançamento,
-- porque dinheiro que não entrou não pode ficar no caixa. Perdida
-- mantém o lançamento de propósito: o cliente pagou, cancelou, e o
-- valor é seu.
create or replace function public.definir_taxa_agendamento(
  p_event_id uuid,
  p_status text,
  p_payment_method payment_method_type default 'pix',
  p_data date default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status_atual text;
  v_transacao_id uuid;
  v_client_id uuid;
  v_client_name text;
  v_data_evento date;
  v_data_pagamento date := coalesce(p_data, public.hoje_local());
  v_categoria uuid;
  v_valor numeric;
  v_rental_id uuid;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar a taxa.';
  end if;

  if p_status not in ('nao_aplica', 'pendente', 'paga', 'perdida') then
    raise exception 'Estado de taxa inválido: %', p_status;
  end if;

  select ev.taxa_status, ev.taxa_transaction_id, ev.client_id, ev.date_start, c.name, ev.rental_id
    into v_status_atual, v_transacao_id, v_client_id, v_data_evento, v_client_name, v_rental_id
    from calendar_events ev
    left join clients c on c.id = ev.client_id
   where ev.id = p_event_id;

  if v_data_evento is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if p_status = 'perdida' and v_status_atual <> 'paga' then
    raise exception 'Só faz sentido marcar como perdida uma taxa que estava paga.';
  end if;

  v_valor := public.valor_taxa_atual();

  if p_status = 'paga' and v_transacao_id is null then
    select id into v_categoria
      from categories
     where type = 'entrada' and name ilike 'Taxa%'
     limit 1;

    insert into transactions (
      type, category_id, description, amount, payment_method, date, scope, client_id, created_by
    )
    values (
      'entrada', v_categoria,
      'Taxa de compromisso - ' || coalesce(v_client_name, 'cliente'),
      v_valor, p_payment_method, v_data_pagamento, 'harmonize', v_client_id, auth.uid()
    )
    returning id into v_transacao_id;

  elsif p_status in ('nao_aplica', 'pendente') and v_transacao_id is not null then
    update calendar_events set taxa_transaction_id = null where id = p_event_id;
    delete from transactions where id = v_transacao_id;
    v_transacao_id := null;
  end if;

  update calendar_events
     set taxa_status = p_status,
         taxa_valor = case when p_status in ('paga', 'perdida', 'pendente') then v_valor else null end,
         taxa_transaction_id = v_transacao_id
   where id = p_event_id;

  if v_rental_id is not null then
    perform public.recalcular_pagamento_locacao(v_rental_id);
  end if;

  perform public.registrar_movimentacao(
    case p_status
      when 'paga'     then 'taxa_paga'
      when 'perdida'  then 'taxa_perdida'
      when 'pendente' then 'taxa_pendente'
      else 'taxa_isenta'
    end,
    'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('taxa_status', p_status, 'taxa_valor', v_valor, 'data_recebimento', v_data_pagamento)
  );
end;
$$;

grant execute on function public.definir_taxa_agendamento to authenticated;

-- ============================================================
-- PAGAMENTOS MÚLTIPLOS/PARCIAIS (leva O)
--
-- Antes, "pago" era um interruptor que cada função ligava/desligava na
-- mão. Isso quebrava assim que existisse mais de um pagamento por
-- locação (parcelas, formas diferentes), e também não reagia se a taxa
-- de reserva fosse marcada paga DEPOIS da locação já estar quitada.
-- Agora cada pagamento de uma locação é uma linha própria em
-- rental_payments (ver tabela, logo após "rentals"), e rentals.pago/
-- pago_em são só a FOTO do que a soma dessas linhas diz — recalculada
-- por recalcular_pagamento_locacao() sempre que rental_payments muda
-- (trigger) ou que o crédito de taxa muda (definir_taxa_agendamento,
-- cancelar_agendamento, reativar_agendamento, acima). Nunca setados
-- diretamente por fora dela.
-- ============================================================
create or replace function public.recalcular_pagamento_locacao(p_rental_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_valor numeric;
  v_credito numeric;
  v_pago_total numeric;
  v_saldo numeric;
  v_ultima_data date;
begin
  select calculated_value into v_valor from rentals where id = p_rental_id;
  if v_valor is null then
    return; -- locação já não existe mais (apagada em cascata); nada a fazer.
  end if;

  select coalesce(sum(ev.taxa_valor), 0) into v_credito
    from calendar_events ev
   where ev.rental_id = p_rental_id and ev.taxa_status = 'paga';

  select coalesce(sum(valor), 0), max(data) into v_pago_total, v_ultima_data
    from rental_payments where rental_id = p_rental_id;

  v_saldo := round(v_valor - v_credito - v_pago_total, 2);

  update rentals
     set pago = (v_saldo <= 0),
         pago_em = case when v_saldo <= 0 then v_ultima_data else null end
   where id = p_rental_id;
end;
$$;

comment on function public.recalcular_pagamento_locacao(uuid) is
  'Recalcula rentals.pago/pago_em a partir da soma de rental_payments menos o crédito de taxa de reserva já paga. Uso interno (trigger de rental_payments e funções que mudam o crédito de taxa) — nunca exposta ao app.';

create or replace function public.trg_recalcular_pagamento_locacao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.recalcular_pagamento_locacao(coalesce(new.rental_id, old.rental_id));
  return coalesce(new, old);
end;
$$;

create trigger rental_payments_recalcula
  after insert or update or delete on public.rental_payments
  for each row execute function public.trg_recalcular_pagamento_locacao();

-- Situação de pagamento (aberto/parcial/pago) e saldo, para a tela ler
-- pronto em vez de recalcular na mão.
create or replace view public.rentals_situacao_pagamento
with (security_invoker = true) as
select
  r.id as rental_id,
  r.calculated_value,
  coalesce((
    select sum(ev.taxa_valor) from calendar_events ev
     where ev.rental_id = r.id and ev.taxa_status = 'paga'
  ), 0) as credito_taxa,
  coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) as total_pago,
  greatest(
    r.calculated_value
      - coalesce((select sum(ev.taxa_valor) from calendar_events ev where ev.rental_id = r.id and ev.taxa_status = 'paga'), 0)
      - coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0),
    0
  ) as saldo,
  case
    when coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) = 0 then 'aberto'
    when r.pago then 'pago'
    else 'parcial'
  end as situacao
from rentals r;

comment on view public.rentals_situacao_pagamento is
  'Situação de pagamento de cada locação (aberto/parcial/pago) e o saldo, já descontando o crédito de taxa de reserva paga. security_invoker=true: mantém a RLS de rentals para quem consulta.';

grant select on public.rentals_situacao_pagamento to authenticated;

-- Registrar UM pagamento (parcial ou não). Chamar de novo para dividir
-- entre formas (ex: parte em dinheiro, parte em PIX) ou completar um
-- saldo em aberto — pago/pago_em se ajustam sozinhos pelo trigger acima.
create or replace function public.registrar_pagamento_locacao(
  p_rental_id uuid,
  p_forma payment_method_type,
  p_valor numeric,
  p_data date default public.hoje_local(),
  p_pix_conta text default null,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_client_name text;
  v_status event_status_type;
  v_categoria uuid;
  v_transacao_id uuid;
  v_payment_id uuid;
  v_saldo numeric;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para registrar pagamentos.';
  end if;
  if p_valor <= 0 then
    raise exception 'O valor do pagamento precisa ser maior que zero.';
  end if;
  if p_forma = 'pix' and p_pix_conta is null then
    raise exception 'Informe em qual conta o PIX caiu.';
  end if;

  select r.client_id, r.status, c.name into v_client_id, v_status, v_client_name
    from rentals r
    left join clients c on c.id = r.client_id
   where r.id = p_rental_id;

  if v_client_id is null then
    raise exception 'Locação não encontrada.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Esta locação está cancelada. Reative o agendamento antes de registrar o pagamento.';
  end if;

  -- Leva AD: não aceita pagamento acima do que falta receber. O saldo já
  -- desconta a taxa de reserva paga. Se o cliente realmente pagou a mais,
  -- corrija antes o valor da locação em "Editar locação".
  select saldo into v_saldo from rentals_situacao_pagamento where rental_id = p_rental_id;
  if round(p_valor, 2) > round(coalesce(v_saldo, 0), 2) then
    raise exception 'O pagamento (R$ %) é maior que o saldo em aberto (R$ %). Ajuste o valor da locação antes, se o cliente pagou a mais.',
      to_char(round(p_valor, 2), 'FM999G990D00'), to_char(round(coalesce(v_saldo, 0), 2), 'FM999G990D00');
  end if;

  select id into v_categoria
    from categories
   where type = 'entrada' and is_default = true and name ilike 'Loca%'
   limit 1;

  insert into transactions (
    type, category_id, description, amount, payment_method, date, scope,
    client_id, rental_id, notes, created_by
  )
  values (
    'entrada', v_categoria,
    'Locação HIPRO - ' || coalesce(v_client_name, ''),
    p_valor, p_forma, p_data, 'harmonize', v_client_id, p_rental_id, p_notes, auth.uid()
  )
  returning id into v_transacao_id;

  insert into rental_payments (rental_id, forma, valor, data, pix_conta, transaction_id, notes, created_by)
  values (p_rental_id, p_forma, p_valor, p_data, p_pix_conta, v_transacao_id, p_notes, auth.uid())
  returning id into v_payment_id;

  perform public.registrar_movimentacao(
    'pago', 'rentals', p_rental_id,
    public.descrever_registro('rentals', p_rental_id),
    jsonb_build_object('valor_pago', round(p_valor, 2), 'forma', p_forma::text, 'pix_conta', p_pix_conta)
  );

  return v_payment_id;
end;
$$;

comment on function public.registrar_pagamento_locacao(uuid, payment_method_type, numeric, date, text, text) is
  'Registra UM pagamento de uma locação (parcial ou não). Chamar de novo para dividir entre formas ou completar um saldo em aberto — rentals.pago/pago_em se ajustam sozinhos pelo trigger de rental_payments.';

grant execute on function public.registrar_pagamento_locacao to authenticated;

create or replace function public.remover_pagamento_locacao(p_payment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_transaction_id uuid;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para alterar pagamentos.';
  end if;

  select rental_id, transaction_id into v_rental_id, v_transaction_id
    from rental_payments where id = p_payment_id;

  if v_rental_id is null then
    raise exception 'Pagamento não encontrado.';
  end if;

  -- rentals.transaction_id é só um atalho para o lançamento principal
  -- (caminho de tela única, herdado de antes desta leva); se for
  -- justamente este pagamento, zera ANTES de apagar a transação — senão
  -- a FK rentals_transaction_id_fkey barra o delete (ela não tem on
  -- delete cascade, de propósito, para nunca sumir uma transação por
  -- engano só por causa de outro caminho de exclusão).
  update rentals set transaction_id = null
   where id = v_rental_id and transaction_id = v_transaction_id;

-- Apagar a transação já casca-deleta esta linha de rental_payments
  -- (transaction_id on delete cascade); o delete abaixo cobre o caso
  -- raro de um pagamento sem transaction_id.
  if v_transaction_id is not null then
    delete from transactions where id = v_transaction_id;
  end if;
  delete from rental_payments where id = p_payment_id;

  perform public.registrar_movimentacao(
    'pagamento_desfeito', 'rentals', v_rental_id,
    public.descrever_registro('rentals', v_rental_id),
    jsonb_build_object('pagamento_removido', p_payment_id)
  );
end;
$$;grant execute on function public.remover_pagamento_locacao to authenticated;

-- Corrigir um pagamento já lançado (valor digitado errado, forma
-- trocada, conta PIX errada...), sempre com o antes/depois gravado no
-- histórico. A tela pede a senha (ou biometria) antes de chamar isto
-- (leva da calculadora); aqui só garante a permissão de módulo e a
-- auditoria.
create or replace function public.editar_pagamento_locacao(
  p_payment_id uuid,
  p_forma payment_method_type default null,
  p_valor numeric default null,
  p_data date default null,
  p_pix_conta text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_transaction_id uuid;
  v_old jsonb;
  v_forma payment_method_type;
  v_valor numeric;
  v_data date;
  v_pix_conta text;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para editar pagamentos.';
  end if;

  select rental_id, transaction_id, forma, valor, data, pix_conta
    into v_rental_id, v_transaction_id, v_forma, v_valor, v_data, v_pix_conta
    from rental_payments where id = p_payment_id;

  if v_rental_id is null then
    raise exception 'Pagamento não encontrado.';
  end if;

  v_old := jsonb_build_object('forma', v_forma, 'valor', v_valor, 'data', v_data, 'pix_conta', v_pix_conta);

  v_forma := coalesce(p_forma, v_forma);
  v_valor := coalesce(p_valor, v_valor);
  v_data := coalesce(p_data, v_data);
  v_pix_conta := case when v_forma = 'pix' then coalesce(p_pix_conta, v_pix_conta) else null end;

  if v_valor <= 0 then
    raise exception 'O valor do pagamento precisa ser maior que zero.';
  end if;
  if v_forma = 'pix' and v_pix_conta is null then
    raise exception 'Informe em qual conta o PIX caiu.';
  end if;

  update rental_payments
     set forma = v_forma, valor = v_valor, data = v_data, pix_conta = v_pix_conta
   where id = p_payment_id;

  if v_transaction_id is not null then
    update transactions
       set amount = v_valor, payment_method = v_forma, date = v_data
     where id = v_transaction_id;
  end if;

  perform public.registrar_movimentacao(
    'editado', 'rentals', v_rental_id,
    public.descrever_registro('rentals', v_rental_id),
    jsonb_build_object(
      'acao_detalhada', 'pagamento corrigido',
      'pagamento_id', p_payment_id,
      'antes', v_old,
      'depois', jsonb_build_object('forma', v_forma, 'valor', v_valor, 'data', v_data, 'pix_conta', v_pix_conta)
    )
  );
end;
$$;

grant execute on function public.editar_pagamento_locacao to authenticated;

-- Correção genérica de QUALQUER outro lançamento (despesa, taxa,
-- lançamento avulso do Financeiro...) que não seja um pagamento de
-- locação — esses usam editar_pagamento_locacao acima, para o valor do
-- pagamento e o saldo da locação nunca desencontrarem.
create or replace function public.editar_transacao(
  p_transaction_id uuid,
  p_description text default null,
  p_amount numeric default null,
  p_payment_method payment_method_type default null,
  p_date date default null,
  p_category_id uuid default null,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope scope_type;
  v_created_by uuid;
  v_old jsonb;
begin
  select scope, created_by into v_scope, v_created_by from transactions where id = p_transaction_id;
  if v_scope is null then
    raise exception 'Lançamento não encontrado.';
  end if;

  if exists (select 1 from rental_payments where transaction_id = p_transaction_id) then
    raise exception 'Este lançamento é um pagamento de locação. Use a correção de pagamento, para o valor e o saldo da locação não desencontrarem.';
  end if;

  if v_scope = 'harmonize' and not has_module_permission('financeiro') then
    raise exception 'Sem permissão para editar lançamentos.';
  end if;
  if v_scope = 'pessoal' and v_created_by is distinct from auth.uid() then
    raise exception 'Sem permissão para editar este lançamento pessoal.';
  end if;
  if p_amount is not null and p_amount <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;

  select to_jsonb(t) into v_old from transactions t where t.id = p_transaction_id;

  update transactions
     set description = coalesce(p_description, description),
         amount = coalesce(p_amount, amount),
         payment_method = coalesce(p_payment_method, payment_method),
         date = coalesce(p_date, date),
         category_id = coalesce(p_category_id, category_id),
         notes = coalesce(p_notes, notes)
   where id = p_transaction_id;

  perform public.registrar_movimentacao(
    'editado', 'transactions', p_transaction_id,
    public.descrever_registro('transactions', p_transaction_id),
    jsonb_build_object('antes', v_old)
  );
end;
$$;

grant execute on function public.editar_transacao to authenticated;

-- Despesa ligada a uma locação (combustível, hospedagem, alimentação,
-- insumos daquele atendimento específico). É só um atalho: grava um
-- lançamento de saída comum, com rental_id preenchido, para
-- rentals_lucro (mais abaixo) conseguir somar.
create or replace function public.registrar_despesa_locacao(
  p_rental_id uuid,
  p_category_id uuid,
  p_amount numeric,
  p_payment_method payment_method_type,
  p_date date default public.hoje_local(),
  p_description text default null,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_transaction_id uuid;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para lançar despesas.';
  end if;
  if p_amount <= 0 then
    raise exception 'O valor da despesa precisa ser maior que zero.';
  end if;

  select client_id into v_client_id from rentals where id = p_rental_id;
  if v_client_id is null then
    raise exception 'Locação não encontrada.';
  end if;

  insert into transactions (
    type, category_id, description, amount, payment_method, date, scope,
    client_id, rental_id, notes, created_by
  )
  values (
    'saida', p_category_id, coalesce(nullif(trim(p_description), ''), 'Despesa da locação'),
    p_amount, p_payment_method, p_date, 'harmonize', v_client_id, p_rental_id, p_notes, auth.uid()
  )
  returning id into v_transaction_id;

  perform public.registrar_movimentacao(
    'criado', 'transactions', v_transaction_id,
    public.descrever_registro('transactions', v_transaction_id),
    jsonb_build_object('acao_detalhada', 'despesa ligada à locação', 'rental_id', p_rental_id)
  );

  return v_transaction_id;
end;
$$;

grant execute on function public.registrar_despesa_locacao to authenticated;

-- Despesa lançada dentro da reserva (antes de existir a locação). O
-- lançamento guarda o agendamento a que pertence; quando a reserva é
-- finalizada com os disparos, o gatilho mais abaixo passa a despesa para a
-- locação recém-criada, e ela entra no lucro da locação (rentals_lucro).
alter table public.transactions
  add column if not exists calendar_event_id uuid references public.calendar_events(id) on delete set null;

create index if not exists transactions_calendar_event_id_idx
  on public.transactions(calendar_event_id) where calendar_event_id is not null;

comment on column public.transactions.calendar_event_id is
  'Agendamento (reserva) a que a despesa pertence, quando lançada antes de existir a locação. Ao finalizar a reserva, o gatilho calendar_events_amarra_despesas preenche rental_id com a locação criada.';

create or replace function public.registrar_despesa_reserva(
  p_event_id uuid,
  p_category_id uuid,
  p_amount numeric,
  p_payment_method payment_method_type,
  p_date date default public.hoje_local(),
  p_description text default null,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_rental_id uuid;
  v_status event_status_type;
  v_achou boolean;
  v_transaction_id uuid;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para lançar despesas.';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'O valor da despesa precisa ser maior que zero.';
  end if;

  select true, client_id, rental_id, status
    into v_achou, v_client_id, v_rental_id, v_status
    from calendar_events where id = p_event_id;
  if v_achou is not true then
    raise exception 'Reserva não encontrada.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Esta reserva está cancelada. Reative-a antes de lançar despesa.';
  end if;

  insert into transactions (
    type, category_id, description, amount, payment_method, date, scope,
    client_id, rental_id, calendar_event_id, notes, created_by
  )
  values (
    'saida', p_category_id, coalesce(nullif(trim(p_description), ''), 'Despesa da reserva'),
    p_amount, p_payment_method, p_date, 'harmonize', v_client_id, v_rental_id, p_event_id, p_notes, auth.uid()
  )
  returning id into v_transaction_id;

  perform public.registrar_movimentacao(
    'criado', 'transactions', v_transaction_id,
    public.descrever_registro('transactions', v_transaction_id),
    jsonb_build_object('acao_detalhada', 'despesa lançada na reserva', 'calendar_event_id', p_event_id)
  );

  return v_transaction_id;
end;
$$;

grant execute on function public.registrar_despesa_reserva to authenticated;

-- Quando a reserva ganha uma locação (finalizar com disparos), as despesas
-- lançadas nela passam a pertencer à locação.
create or replace function public.trg_amarrar_despesas_da_reserva()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.rental_id is not null and new.rental_id is distinct from old.rental_id then
    update transactions
       set rental_id = new.rental_id
     where calendar_event_id = new.id
       and type = 'saida'
       and rental_id is null;
  end if;
  return new;
end;
$$;

drop trigger if exists calendar_events_amarra_despesas on public.calendar_events;
create trigger calendar_events_amarra_despesas
  after update of rental_id on public.calendar_events
  for each row execute function public.trg_amarrar_despesas_da_reserva();

-- Leva AC: ajuda de custo como lançamento no financeiro (ver migrations/2026-10-01-leva-ac-ajuda-custo-financeiro.sql)
alter table public.rentals
  add column if not exists deslocamento_transaction_id uuid references public.transactions(id) on delete set null,
  add column if not exists deslocamento_incluso_no_valor boolean not null default false;

-- Deslocamento e custo por disparo negociado: gravam só o que a tela já
-- calculou (arredondamento de km, cálculo do valor por disparo
-- negociado é lógica de tela, entra na leva da calculadora).
create or replace function public.definir_deslocamento_locacao(
  p_rental_id uuid,
  p_km_ida numeric,
  p_valor_deslocamento numeric,
  p_incluso_no_valor boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_valor numeric := round(coalesce(p_valor_deslocamento, 0), 2);
  v_incluso boolean;
  v_tx_id uuid;
  v_client_id uuid;
  v_client_name text;
  v_forma payment_method_type;
  v_data date;
  v_categoria uuid;
  v_lancamento text := 'nenhum';
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar locações.';
  end if;
  if p_valor_deslocamento is not null and p_valor_deslocamento < 0 then
    raise exception 'O valor de deslocamento não pode ser negativo.';
  end if;

  select deslocamento_incluso_no_valor, deslocamento_transaction_id, client_id, payment_method, event_date
    into v_incluso, v_tx_id, v_client_id, v_forma, v_data
    from rentals where id = p_rental_id;

  if not found then
    raise exception 'Locação não encontrada.';
  end if;

  if p_incluso_no_valor is not null then
    v_incluso := p_incluso_no_valor;
  end if;

  update rentals
     set km_ida = p_km_ida,
         valor_deslocamento = v_valor,
         deslocamento_incluso_no_valor = v_incluso
   where id = p_rental_id;

  if v_incluso or v_valor = 0 then
    -- Já está no valor da locação (ou foi zerado): não pode existir
    -- lançamento próprio.
    if v_tx_id is not null then
      if not has_module_permission('financeiro') then
        raise exception 'Sem permissão para alterar o lançamento financeiro da ajuda de custo.';
      end if;
      update rentals set deslocamento_transaction_id = null where id = p_rental_id;
      delete from transactions where id = v_tx_id;
      v_lancamento := 'removido';
    end if;
  else
    if not has_module_permission('financeiro') then
      raise exception 'Sem permissão para lançar a ajuda de custo no financeiro.';
    end if;

    if v_tx_id is not null then
      update transactions set amount = v_valor where id = v_tx_id;
      v_lancamento := 'atualizado';
    else
      select id into v_categoria
        from categories
       where type = 'entrada' and is_default = true and name ilike 'Deslocamento%'
       limit 1;
      select name into v_client_name from clients where id = v_client_id;

      insert into transactions (
        type, category_id, description, amount, payment_method, date, scope,
        client_id, rental_id, created_by
      )
      values (
        'entrada', v_categoria,
        'Ajuda de custo (deslocamento) - ' || coalesce(v_client_name, ''),
        v_valor, v_forma, v_data, 'harmonize', v_client_id, p_rental_id, auth.uid()
      )
      returning id into v_tx_id;

      update rentals set deslocamento_transaction_id = v_tx_id where id = p_rental_id;
      v_lancamento := 'criado';
    end if;
  end if;

  perform public.registrar_movimentacao(
    'editado', 'rentals', p_rental_id,
    public.descrever_registro('rentals', p_rental_id),
    jsonb_build_object(
      'acao_detalhada', 'deslocamento definido',
      'km_ida', p_km_ida,
      'valor_deslocamento', v_valor,
      'incluso_no_valor', v_incluso,
      'lancamento_financeiro', v_lancamento
    )
  );
end;
$$;

grant execute on function public.definir_deslocamento_locacao to authenticated;

-- Leva Z: mesma coisa, mas para uma pré-reserva ainda sem locação
-- lançada (calendar_events, status pre_reserva) — o deslocamento pode
-- ter sido pago pelo cliente antes do procedimento acontecer.
create or replace function public.definir_deslocamento_reserva(
  p_event_id uuid,
  p_km_ida numeric,
  p_valor_deslocamento numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar agendamentos.';
  end if;
  if p_valor_deslocamento is not null and p_valor_deslocamento < 0 then
    raise exception 'O valor de deslocamento não pode ser negativo.';
  end if;

  update calendar_events
     set km_ida = p_km_ida,
         valor_deslocamento = coalesce(p_valor_deslocamento, 0)
   where id = p_event_id
     and rental_id is null
     and status = 'pre_reserva';

  if not found then
    raise exception 'Pré-reserva não encontrada (já pode ter sido finalizada ou cancelada).';
  end if;

  perform public.registrar_movimentacao(
    'editado', 'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('acao_detalhada', 'deslocamento definido (pré-reserva)', 'km_ida', p_km_ida, 'valor_deslocamento', p_valor_deslocamento)
  );
end;
$$;

grant execute on function public.definir_deslocamento_reserva to authenticated;

create or replace function public.definir_custo_disparo_manual_locacao(
  p_rental_id uuid,
  p_custo_disparo_manual numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar locações.';
  end if;
  if p_custo_disparo_manual is not null and p_custo_disparo_manual <= 0 then
    raise exception 'O custo por disparo precisa ser maior que zero.';
  end if;

  update rentals set custo_disparo_manual = p_custo_disparo_manual where id = p_rental_id;

  if not found then
    raise exception 'Locação não encontrada.';
  end if;

  perform public.registrar_movimentacao(
    'editado', 'rentals', p_rental_id,
    public.descrever_registro('rentals', p_rental_id),
    jsonb_build_object('acao_detalhada', 'custo por disparo negociado definido', 'custo_disparo_manual', p_custo_disparo_manual)
  );
end;
$$;

grant execute on function public.definir_custo_disparo_manual_locacao to authenticated;

-- Lucro por locação e por cliente: para a leva do Financeiro consumir
-- pronto, sem recalcular na tela.
create or replace view public.rentals_lucro
with (security_invoker = true) as
select
  r.id as rental_id,
  r.client_id,
  c.name as cliente,
  r.event_date,
  r.calculated_value,
  r.valor_deslocamento,
  coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) as total_pago,
  coalesce((select sum(t.amount) from transactions t where t.rental_id = r.id and t.type = 'saida'), 0) as total_despesas,
  r.calculated_value - coalesce((select sum(t.amount) from transactions t where t.rental_id = r.id and t.type = 'saida'), 0) as lucro_liquido
from rentals r
left join clients c on c.id = r.client_id
where r.status <> 'cancelada' and r.is_test = false;

comment on view public.rentals_lucro is
  'Lucro líquido por locação: valor cobrado menos as despesas (saídas) ligadas a ela via transactions.rental_id. Não desconta a taxa de reserva (já é abatida do valor a receber, não é despesa do atendimento). Ignora locação cancelada e teste.';

grant select on public.rentals_lucro to authenticated;

create or replace view public.clientes_lucro
with (security_invoker = true) as
select
  client_id,
  cliente,
  count(*) as locacoes,
  sum(calculated_value) as faturado,
  sum(total_pago) as recebido,
  sum(total_despesas) as despesas,
  sum(lucro_liquido) as lucro_liquido
from rentals_lucro
where client_id is not null
group by client_id, cliente;

comment on view public.clientes_lucro is
  'Resumo de lucro líquido por cliente, somando as locações não canceladas e não teste de rentals_lucro.';

grant select on public.clientes_lucro to authenticated;

-- ------------------------------------------------------------
-- COMPATIBILIDADE: marcar_locacao_paga / desfazer_pagamento_locacao
-- continuam com a MESMA assinatura e o MESMO comportamento visível
-- (marcam a locação inteira como paga de uma vez, com uma forma só),
-- porque a tela atual ainda chama exatamente isso. Por baixo, agora
-- também escrevem/apagam em rental_payments, para o histórico já
-- nascer no formato novo. Pagamento PIX feito por este caminho entra
-- com pix_conta = 'harmonize' (conta principal do negócio), já que a
-- tela atual não pergunta qual conta — a calculadora nova (próxima
-- leva) pergunta e passa a conta certa via registrar_pagamento_locacao.
-- ------------------------------------------------------------
create or replace function public.marcar_locacao_paga(
  p_rental_id uuid,
  p_payment_method payment_method_type default null,
  p_data date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pago boolean;
  v_valor numeric;
  v_client_id uuid;
  v_client_name text;
  v_event_date date;
  v_forma payment_method_type;
  v_status event_status_type;
  v_categoria uuid;
  v_credito numeric := 0;
  v_valor_lancamento numeric;
  v_transacao_id uuid;
  v_pix_conta text;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para registrar pagamentos.';
  end if;

  select r.pago, r.calculated_value, r.client_id, r.event_date, r.payment_method, r.status, c.name
    into v_pago, v_valor, v_client_id, v_event_date, v_forma, v_status, v_client_name
    from rentals r
    left join clients c on c.id = r.client_id
   where r.id = p_rental_id;

  if v_valor is null then
    raise exception 'Locação não encontrada.';
  end if;
  if v_pago then
    raise exception 'Esta locação já está marcada como paga.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Esta locação está cancelada. Reative o agendamento antes de registrar o pagamento, para o caixa não receber dinheiro de algo cancelado.';
  end if;

  select coalesce(sum(ev.taxa_valor), 0) into v_credito
    from calendar_events ev
   where ev.rental_id = p_rental_id and ev.taxa_status = 'paga';

  v_valor_lancamento := greatest(v_valor - v_credito, 0);
  v_forma := coalesce(p_payment_method, v_forma);
  v_pix_conta := case when v_forma = 'pix' then 'harmonize' else null end;

  select id into v_categoria
    from categories
   where type = 'entrada' and is_default = true and name ilike 'Loca%'
   limit 1;

  insert into transactions (
    type, category_id, description, amount, payment_method, date, scope,
    client_id, rental_id, created_by
  )
  values (
    'entrada', v_categoria,
    'Locação HIPRO - ' || coalesce(v_client_name, ''),
    v_valor_lancamento, v_forma, coalesce(p_data, public.hoje_local()), 'harmonize',
    v_client_id, p_rental_id, auth.uid()
  )
  returning id into v_transacao_id;

  insert into rental_payments (rental_id, forma, valor, data, pix_conta, transaction_id, created_by)
  values (p_rental_id, v_forma, v_valor_lancamento, coalesce(p_data, public.hoje_local()), v_pix_conta, v_transacao_id, auth.uid());

  update rentals
     set payment_method = v_forma,
         transaction_id = v_transacao_id
   where id = p_rental_id;
  -- pago / pago_em: recalculados sozinhos pelo trigger de rental_payments.

  perform public.registrar_movimentacao(
    'pago', 'rentals', p_rental_id,
    public.descrever_registro('rentals', p_rental_id),
    jsonb_build_object(
      'valor_locacao',  round(v_valor, 2),
      'credito_taxa',   round(v_credito, 2),
      'valor_recebido', round(v_valor_lancamento, 2),
      'forma',          v_forma::text
    )
  );
end;
$$;

grant execute on function public.marcar_locacao_paga to authenticated;

-- Desfazer o pagamento: apaga o(s) lançamento(s) e volta a locação para
-- não paga. Existe porque marcar pago por engano acontece. Desfaz TODOS
-- os pagamentos desta locação (mesmo comportamento de sempre desta
-- função); para desfazer um pagamento específico dentre vários, usar
-- remover_pagamento_locacao.
create or replace function public.desfazer_pagamento_locacao(p_rental_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pago boolean;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para alterar pagamentos.';
  end if;

  select pago into v_pago from rentals where id = p_rental_id;
  if v_pago is null then
    raise exception 'Locação não encontrada.';
  end if;
  if not v_pago then
    raise exception 'Esta locação não está marcada como paga.';
  end if;

  -- rentals.transaction_id precisa ser zerado ANTES de apagar as
  -- transações: ele referencia uma delas, e a FK rentals_transaction_id_fkey
  -- não tem on delete cascade (de propósito — só rental_payments tem).
  update rentals set transaction_id = null where id = p_rental_id;

  delete from transactions
   where id in (select transaction_id from rental_payments where rental_id = p_rental_id and transaction_id is not null);
  delete from rental_payments where rental_id = p_rental_id;
  -- pago / pago_em voltam sozinhos a false/null: a soma zerou.

  perform public.registrar_movimentacao(
    'pagamento_desfeito', 'rentals', p_rental_id,
    public.descrever_registro('rentals', p_rental_id),
    '{}'::jsonb
  );
end;
$$;

grant execute on function public.desfazer_pagamento_locacao to authenticated;

-- Faz a taxa de compromisso nascer pendente sozinha: evento de
-- equipamento, para data futura, de cliente que não é parceiro, nasce
-- com a taxa pendente no valor configurado — por qualquer caminho que
-- crie o evento (create_rental, "Reservar HIPRO Day", ou uma futura
-- tela), não só pelas funções que já gravam a taxa explicitamente.
-- current_date seria UTC no servidor; a comparação usa hoje_local()
-- (leva Q) para uma reserva feita à noite não nascer sem taxa por
-- engano de fuso.
create or replace function public.definir_taxa_ao_criar_evento()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_isenta boolean;
begin
  if new.taxa_status is distinct from 'nao_aplica' then
    return new;
  end if;

  if new.equipment_id is null then
    return new;
  end if;

  if new.date_start <= public.hoje_local() then
    return new;
  end if;

  select (parceiro or isento_taxa) into v_isenta from clients where id = new.client_id;
  if coalesce(v_isenta, false) then
    return new;
  end if;

  new.taxa_status := 'pendente';
  new.taxa_valor := public.valor_taxa_atual();
  return new;
end;
$$;

create trigger calendar_events_definir_taxa
  before insert on public.calendar_events
  for each row execute function public.definir_taxa_ao_criar_evento();

comment on function public.definir_taxa_ao_criar_evento is
  'Faz a taxa de compromisso nascer pendente em reserva de equipamento para data futura de cliente que não é parceiro, por qualquer caminho que crie o evento.';

-- Parceiro não paga taxa também nas reservas que já existiam: virar
-- parceiro, ou a reserva passar para um parceiro, tira a taxa pendente
-- (migrations/2026-10-13-parceiro-sem-taxa.sql).
create or replace function public.isentar_taxa_de_parceiro()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.parceiro and not coalesce(old.parceiro, false))
     or (new.isento_taxa and not coalesce(old.isento_taxa, false)) then
    update calendar_events
       set taxa_status = 'nao_aplica'
     where client_id = new.id
       and taxa_status = 'pendente';
    delete from tasks
     where client_id = new.id
       and type = 'cobranca_taxa'
       and status = 'pendente';
  end if;
  return new;
end;
$$;

revoke execute on function public.isentar_taxa_de_parceiro() from public, anon;
grant execute on function public.isentar_taxa_de_parceiro() to authenticated, service_role;

drop trigger if exists clients_isentar_taxa_parceiro on public.clients;
create trigger clients_isentar_taxa_parceiro
  after update of parceiro, isento_taxa on public.clients
  for each row execute function public.isentar_taxa_de_parceiro();

create or replace function public.isentar_taxa_ao_trocar_cliente()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.taxa_status = 'pendente'
     and new.client_id is distinct from old.client_id
     and exists (select 1 from clients where id = new.client_id and (parceiro or isento_taxa)) then
    new.taxa_status := 'nao_aplica';
    delete from tasks where event_id = new.id and type = 'cobranca_taxa' and status = 'pendente';
  end if;
  return new;
end;
$$;

revoke execute on function public.isentar_taxa_ao_trocar_cliente() from public, anon;
grant execute on function public.isentar_taxa_ao_trocar_cliente() to authenticated, service_role;

drop trigger if exists calendar_events_isentar_taxa_parceiro on public.calendar_events;
create trigger calendar_events_isentar_taxa_parceiro
  before update of client_id on public.calendar_events
  for each row execute function public.isentar_taxa_ao_trocar_cliente();

-- ============================================================
-- FUNÇÕES PRINCIPAIS: create_rental, update_rental,
-- finalize_rental_reservation
-- ============================================================

-- Cria a locação, a entrada financeira (se p_pago) e o evento de agenda
-- em uma única operação atômica. Se o equipamento já estiver reservado
-- no período (no_equipment_double_booking), a função inteira é revertida.
-- p_pago=false nasce sem lançamento financeiro: o dinheiro só entra
-- quando marcar_locacao_paga/registrar_pagamento_locacao for chamada
-- (locação "a receber"). p_pix_conta (leva O) é opcional e trailing —
-- quem já chama sem ele continua funcionando igual (pix cai na conta
-- 'harmonize' por padrão). p_event_date_end (leva W) é opcional e
-- também trailing: null (padrão) = locação de um dia só, exatamente
-- como antes; quando informado, calendar_events nasce com date_end
-- diferente de date_start, e a exclusion constraint já existente
-- protege o período inteiro contra duplo-agendamento, sem precisar de
-- nenhuma mudança nela.
-- Um "drop function" com uma lista de tipos fixa só cobre UMA assinatura
-- antiga específica — como esta função já mudou de assinatura mais de
-- uma vez no histórico do projeto, pode sobrar mais de uma versão velha
-- no banco, o que deixa o "grant execute" sem lista de tipos ambíguo
-- (function name "public.create_rental" is not unique). O bloco abaixo
-- descobre e apaga TODAS as versões de create_rental que existirem,
-- seja qual for a assinatura, antes de recriar a função.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'create_rental'
  loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;

create or replace function public.create_rental(
  p_client_id uuid,
  p_equipment_id uuid,
  p_event_date date,
  p_shots integer,
  p_calculated_value numeric,
  p_payment_method payment_method_type,
  p_notes text default null,
  p_pago boolean default true,
  p_pix_conta text default null,
  p_event_date_end date default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_transaction_id uuid;
  v_category_id uuid;
  v_equipment_code equipment_code_type;
  v_client_name text;
  v_created_by uuid := auth.uid();
  v_isenta boolean;
  v_taxa_status text;
  v_taxa_valor numeric;
  v_pix_conta text;
  v_date_end date;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para criar locações';
  end if;

  if p_event_date_end is not null and p_event_date_end < p_event_date then
    raise exception 'A data final do período não pode ser antes da data inicial.';
  end if;
  v_date_end := coalesce(p_event_date_end, p_event_date);

  select code into v_equipment_code from equipments where id = p_equipment_id;
  select name, (parceiro or isento_taxa) into v_client_name, v_isenta from clients where id = p_client_id;
  select id into v_category_id from categories where type = 'entrada' and is_default = true and name ilike 'Loca%' limit 1;

  if v_category_id is null then
    raise exception 'Categoria "Locação" não encontrada (foi renomeada ou removida?). Ajuste o cadastro de categorias antes de criar a locação.';
  end if;

  insert into rentals (client_id, equipment_id, event_date, event_date_end, shots, calculated_value, payment_method, notes, created_by)
  values (p_client_id, p_equipment_id, p_event_date, p_event_date_end, p_shots, p_calculated_value, p_payment_method, p_notes, v_created_by)
  returning id into v_rental_id;

  if p_pago then
    v_pix_conta := case when p_payment_method = 'pix' then coalesce(p_pix_conta, 'harmonize') else null end;

    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, rental_id, created_by)
    values ('entrada', v_category_id, 'Locação HIPRO - ' || coalesce(v_client_name, ''), p_calculated_value, p_payment_method, p_event_date, 'harmonize', p_client_id, v_rental_id, v_created_by)
    returning id into v_transaction_id;

    insert into rental_payments (rental_id, forma, valor, data, pix_conta, transaction_id, created_by)
    values (v_rental_id, p_payment_method, p_calculated_value, p_event_date, v_pix_conta, v_transaction_id, v_created_by);

    update rentals set transaction_id = v_transaction_id where id = v_rental_id;
    -- pago / pago_em: preenchidos automaticamente pelo trigger de rental_payments.
  end if;

  -- Taxa de compromisso inicial: pendente só quando há data futura a
  -- garantir e o cliente não é parceiro. definir_taxa_agendamento muda o
  -- estado depois.
  if coalesce(v_isenta, false) or p_event_date <= public.hoje_local() then
    v_taxa_status := 'nao_aplica';
    v_taxa_valor  := null;
  else
    v_taxa_status := 'pendente';
    v_taxa_valor  := public.valor_taxa_atual();
  end if;

  insert into calendar_events (event_type, title, client_id, equipment_id, date_start, date_end, status, value, rental_id, created_by, taxa_status, taxa_valor)
  values (v_equipment_code::text::calendar_event_type, 'Locação - ' || coalesce(v_client_name, ''), p_client_id, p_equipment_id, p_event_date, v_date_end, 'confirmada', p_calculated_value, v_rental_id, v_created_by,
          v_taxa_status, v_taxa_valor);

  update clients set stage = 'cliente' where id = p_client_id and stage <> 'cliente';

  return v_rental_id;
end;
$$;

grant execute on function public.create_rental(uuid, uuid, date, integer, numeric, payment_method_type, text, boolean, text, date) to authenticated;

-- Edita uma locação já existente e mantém a transação financeira e o
-- evento de agenda vinculados em sincronia. Falha alto se o id não
-- existir (leva J), em vez de rodar até o fim sem afetar nada.
-- p_event_date_end (leva W) é opcional e trailing, mesmo padrão de
-- create_rental: null = locação de um dia só. Mesmo motivo do bloco
-- acima para apagar TODAS as versões antigas antes de recriar, não só
-- uma assinatura específica.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'update_rental'
  loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;

create or replace function public.update_rental(
  p_rental_id uuid,
  p_equipment_id uuid,
  p_event_date date,
  p_shots integer,
  p_calculated_value numeric,
  p_payment_method payment_method_type,
  p_status event_status_type,
  p_notes text default null,
  p_event_date_end date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_transaction_id uuid;
  v_client_id uuid;
  v_old_date date;
  v_old_status event_status_type;
  v_old_value numeric;
  v_descricao text;
  v_equipment_code equipment_code_type;
  v_date_end date;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para editar locações';
  end if;

  if p_event_date_end is not null and p_event_date_end < p_event_date then
    raise exception 'A data final do período não pode ser antes da data inicial.';
  end if;
  v_date_end := coalesce(p_event_date_end, p_event_date);

  select transaction_id, client_id, event_date, status, calculated_value
    into v_transaction_id, v_client_id, v_old_date, v_old_status, v_old_value
    from rentals where id = p_rental_id;

  if v_client_id is null then
    raise exception 'Locação não encontrada (id %).', p_rental_id;
  end if;

  -- Leva S: cancelar por aqui pulava as regras de negócio (bloquear se
  -- já foi paga, taxa paga virar perdida, motivo/no-show). Uma locação
  -- que já estava cancelada continua podendo ser salva normalmente
  -- (outros campos), só a TRANSIÇÃO para cancelada é que é bloqueada.
  if p_status = 'cancelada' and v_old_status is distinct from 'cancelada' then
    raise exception 'Para cancelar uma locação, use o botão "Cancelar locação" (motivo e não comparecimento ficam registrados). Não é possível cancelar por aqui.';
  end if;

  select code into v_equipment_code from equipments where id = p_equipment_id;
  if v_equipment_code is null then
    raise exception 'Equipamento não encontrado (id %).', p_equipment_id;
  end if;

  update rentals
  set equipment_id = p_equipment_id,
      event_date = p_event_date,
      event_date_end = p_event_date_end,
      shots = p_shots,
      calculated_value = p_calculated_value,
      payment_method = p_payment_method,
      status = p_status,
      notes = p_notes,
      rescheduled = rescheduled or (v_old_date is not null and v_old_date <> p_event_date)
  where id = p_rental_id;

  if v_transaction_id is not null then
    update transactions
    set amount = p_calculated_value,
        date = p_event_date,
        payment_method = p_payment_method
    where id = v_transaction_id;
  end if;

  update calendar_events
  set event_type = v_equipment_code::text::calendar_event_type,
      equipment_id = p_equipment_id,
      date_start = p_event_date,
      date_end = v_date_end,
      value = p_calculated_value,
      status = p_status
  where rental_id = p_rental_id;

  v_descricao := public.descrever_registro('rentals', p_rental_id);

  if v_old_date is distinct from p_event_date then
    perform public.registrar_movimentacao(
      'reagendado', 'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'data_antiga', to_char(v_old_date, 'DD/MM/YYYY'),
        'data_nova',   to_char(p_event_date, 'DD/MM/YYYY')
      )
    );
  elsif v_old_status is distinct from p_status then
    perform public.registrar_movimentacao(
      case p_status
        when 'cancelada' then 'cancelado'
        when 'confirmada' then 'confirmado'
        else 'editado'
      end,
      'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'status_antigo', v_old_status::text,
        'status_novo',   p_status::text
      )
    );
  elsif v_old_value is distinct from p_calculated_value then
    perform public.registrar_movimentacao(
      'editado', 'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'valor_antigo', round(coalesce(v_old_value, 0), 2),
        'valor_novo',   round(coalesce(p_calculated_value, 0), 2)
      )
    );
  end if;
end;
$$;

grant execute on function public.update_rental(uuid, uuid, date, integer, numeric, payment_method_type, event_status_type, text, date) to authenticated;

-- ------------------------------------------------------------
-- LEVA X: contratos de locação emitidos
--
-- O PDF do contrato é gerado sob demanda, direto no navegador — nenhum
-- arquivo fica salvo no sistema. Esta tabela é o "controle dos
-- emitidos": guarda um retrato (snapshot) completo dos dados usados em
-- cada geração (contratante, equipamento, período, valor), para dar
-- para reabrir e baixar de novo o MESMO documento depois, mesmo que o
-- cadastro do cliente ou do equipamento mude nesse meio tempo.
-- ------------------------------------------------------------
create table public.contratos_emitidos (
  id uuid primary key default gen_random_uuid(),
  rental_id uuid references public.rentals(id),
  client_id uuid not null references public.clients(id),
  gerado_em timestamptz not null default now(),
  gerado_por uuid references public.profiles(id),
  dados jsonb not null,
  is_test boolean not null default false
);

comment on table public.contratos_emitidos is
  'Registro de cada contrato de locação gerado (leva X). O PDF em si não fica salvo no sistema — é gerado sob demanda, direto no navegador. "dados" guarda o retrato completo usado naquela geração, pra permitir baixar de novo o mesmo documento depois.';

create index contratos_emitidos_rental_id_idx on public.contratos_emitidos(rental_id);
create index contratos_emitidos_client_id_idx on public.contratos_emitidos(client_id);
create index contratos_emitidos_gerado_em_idx on public.contratos_emitidos(gerado_em desc);
create index contratos_emitidos_is_test_idx on public.contratos_emitidos(id) where is_test;

alter table public.contratos_emitidos enable row level security;

-- Mesmo padrão de movimentacoes: leitura por módulo (agenda, já que o
-- contrato nasce de uma locação), sem policy de insert/update/delete —
-- só a função abaixo (security definer) escreve aqui, pra o registro não
-- poder ser fabricado ou alterado por fora dela.
create policy "contratos_emitidos_select" on contratos_emitidos for select using (has_module_permission('agenda'));

grant select on public.contratos_emitidos to authenticated;

create trigger contratos_emitidos_apply_test_mode
  before insert on public.contratos_emitidos
  for each row execute function public.apply_test_mode();

-- ------------------------------------------------------------
-- leva Y: contrato assinado ANTES da locação, nunca depois
--
-- O rental_id acima só existe DEPOIS que a locação é lançada/finalizada
-- (disparos já contados). Mas o contrato tem que poder ser gerado e
-- assinado já na pré-reserva ("Agendar sem disparos", calendar_events
-- com status pre_reserva), antes de qualquer disparo existir — por isso
-- rental_id vira opcional e ganha um par, reservation_id, apontando pra
-- calendar_events. Cada linha nasce de UM dos dois, nunca dos dois nem
-- de nenhum (ver check abaixo).
-- ------------------------------------------------------------
alter table public.contratos_emitidos add column if not exists reservation_id uuid references public.calendar_events(id);

create index if not exists contratos_emitidos_reservation_id_idx on public.contratos_emitidos(reservation_id);

alter table public.contratos_emitidos drop constraint if exists contratos_emitidos_origem_check;
alter table public.contratos_emitidos add constraint contratos_emitidos_origem_check
  check (
    (rental_id is not null and reservation_id is null)
    or (rental_id is null and reservation_id is not null)
  );

comment on column public.contratos_emitidos.rental_id is
  'Preenchido quando o contrato nasce de uma locação já lançada (disparos/valor já combinados, mesmo que para data futura). Mutuamente exclusivo com reservation_id (leva Y).';
comment on column public.contratos_emitidos.reservation_id is
  'Preenchido quando o contrato nasce de uma pré-reserva ainda sem disparos contados (calendar_events, status pre_reserva) — o caso normal, já que o contrato é sempre assinado antes do procedimento (leva Y). Mutuamente exclusivo com rental_id.';

-- Assinatura muda (p_rental_id deixa de ser obrigatório e ganha o par
-- p_reservation_id) — apaga todas as versões existentes antes de
-- recriar, mesmo motivo/mesmo padrão já usado em create_rental/
-- update_rental (leva W): create or replace não cobre mudança de lista
-- de parâmetros, e um "drop function" com tipos fixos só cobre uma
-- assinatura específica.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'registrar_contrato_emitido'
  loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;

create or replace function public.registrar_contrato_emitido(
  p_dados jsonb,
  p_rental_id uuid default null,
  p_reservation_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_id uuid;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para gerar contratos.';
  end if;

  if p_rental_id is not null then
    select client_id into v_client_id from rentals where id = p_rental_id;
    if v_client_id is null then
      raise exception 'Locação não encontrada (id %).', p_rental_id;
    end if;
  elsif p_reservation_id is not null then
    select client_id into v_client_id from calendar_events where id = p_reservation_id;
    if v_client_id is null then
      raise exception 'Agendamento não encontrado (id %).', p_reservation_id;
    end if;
  else
    raise exception 'Informe a locação ou a pré-reserva de origem do contrato.';
  end if;

  insert into contratos_emitidos (rental_id, reservation_id, client_id, gerado_por, dados)
  values (p_rental_id, p_reservation_id, v_client_id, auth.uid(), p_dados)
  returning id into v_id;

  return v_id;
end;
$$;

grant execute on function public.registrar_contrato_emitido(jsonb, uuid, uuid) to authenticated;

-- ------------------------------------------------------------
-- leva P.2 — corrigir o cliente de uma locação já lançada
-- ------------------------------------------------------------
-- Até aqui não existia NENHUM jeito de corrigir o cliente de uma
-- locação: update_rental edita equipamento/data/disparos/valor/forma/
-- status, mas não tem parâmetro de cliente, e a tela de evento da
-- Agenda bloqueia totalmente a edição quando o evento veio de uma
-- locação, sobrando só "Ir para a locação" — que também não deixa
-- trocar o cliente. Resultado: uma locação lançada no cliente errado
-- (ex: confundiu duas pessoas na agenda) ficava presa lá para sempre,
-- sem opção de correção, só cancelar e recriar do zero.
--
-- client_id aparece em três tabelas para a mesma locação: rentals,
-- calendar_events (o evento de agenda ligado por rental_id) e
-- transactions (o(s) lançamento(s) financeiro(s) ligados por
-- rental_id) — os três precisam trocar juntos, senão financeiro e
-- agenda saem do cliente certo enquanto a locação em si mostra outro.
create or replace function public.transferir_cliente_locacao(
  p_rental_id uuid,
  p_novo_client_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_client_id uuid;
  v_old_client_name text;
  v_new_client_name text;
  v_descricao text;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar locações.';
  end if;

  select client_id into v_old_client_id from rentals where id = p_rental_id;
  if v_old_client_id is null then
    raise exception 'Locação não encontrada.';
  end if;

  select name into v_new_client_name from clients where id = p_novo_client_id;
  if v_new_client_name is null then
    raise exception 'Cliente novo não encontrado.';
  end if;

  if v_old_client_id = p_novo_client_id then
    return; -- já é o mesmo cliente, nada a fazer
  end if;

  select name into v_old_client_name from clients where id = v_old_client_id;
  v_descricao := public.descrever_registro('rentals', p_rental_id);

  update rentals set client_id = p_novo_client_id where id = p_rental_id;
  update calendar_events set client_id = p_novo_client_id where rental_id = p_rental_id;
  update transactions set client_id = p_novo_client_id where rental_id = p_rental_id;

  -- Promove o cliente novo pra etapa "Cliente" do funil, mesma regra de
  -- create_rental/finalize_rental_reservation; não mexe na etapa do
  -- cliente antigo (ele pode ter outras locações legítimas).
  update clients set stage = 'cliente' where id = p_novo_client_id and stage <> 'cliente';

  perform public.registrar_movimentacao(
    'editado', 'rentals', p_rental_id, v_descricao,
    jsonb_build_object(
      'acao_detalhada', 'cliente da locação corrigido',
      'cliente_antigo', coalesce(v_old_client_name, v_old_client_id::text),
      'cliente_novo', v_new_client_name
    )
  );
end;
$$;

grant execute on function public.transferir_cliente_locacao(uuid, uuid) to authenticated;

-- Converte uma pré-reserva de HIPRO (evento de agenda criado sem
-- disparos, status 'pre_reserva', sem rental_id) em uma locação de
-- verdade — ou, se is_mentoria estiver marcado na própria reserva
-- (lido direto de calendar_events, não de um parâmetro), numa mentoria:
-- mesmo fluxo, mas categoria "Mentoria" em vez de "Locação" e descrição
-- do lançamento diferente. p_shots é a quantidade de disparos numa
-- locação normal, ou de pacientes modelo numa mentoria; p_calculated_value
-- já vem calculado pelo front nos dois casos. p_pix_conta (leva O) é
-- opcional e trailing, mesmo padrão de create_rental.
--
-- BUG CORRIGIDO NA LEVA O: esta função criava a transação e marcava
-- rentals.transaction_id, mas nunca marcava rentals.pago = true — a
-- locação ficava com o dinheiro já lançado no caixa, mas aparecendo
-- como "não paga" pra sempre (entrava errado em locacoes_a_receber
-- assim que "Marcar como realizada" era clicado). Agora, ao gravar
-- também em rental_payments, pago/pago_em são preenchidos sozinhos pelo
-- trigger, sem precisar de nenhuma ação extra.
-- p_pago (leva P) é opcional e trailing, depois de p_pix_conta: quem já
-- chama sem ele continua funcionando igual (nasce pago no ato, como
-- sempre foi). false nasce sem lançamento financeiro, igual create_rental
-- — o dinheiro só entra quando registrar_pagamento_locacao for chamada,
-- permitindo finalizar uma pré-reserva "a receber" ou com pagamento
-- parcial (zero, um ou vários pagamentos, mesmo caminho usado por
-- create_rental na calculadora unificada).
create or replace function public.finalize_rental_reservation(
  p_calendar_event_id uuid,
  p_shots integer,
  p_calculated_value numeric,
  p_payment_method payment_method_type,
  p_notes text default null,
  p_pix_conta text default null,
  p_pago boolean default true
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_rental_id uuid;
  v_transaction_id uuid;
  v_category_id uuid;
  v_client_id uuid;
  v_equipment_id uuid;
  v_event_date date;
  v_event_date_end date;
  v_client_name text;
  v_is_mentoria boolean;
  v_km_ida numeric;
  v_valor_deslocamento numeric;
  v_created_by uuid := auth.uid();
  v_pix_conta text;
  v_desloc_tx uuid;
  v_cat_desloc uuid;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para finalizar locações';
  end if;

  select client_id, equipment_id, date_start, date_end, is_mentoria, km_ida, valor_deslocamento
    into v_client_id, v_equipment_id, v_event_date, v_event_date_end, v_is_mentoria, v_km_ida, v_valor_deslocamento
  from calendar_events
  where id = p_calendar_event_id and rental_id is null and status = 'pre_reserva';

  if v_client_id is null then
    raise exception 'Reserva não encontrada, já finalizada, ou sem cliente vinculado.';
  end if;
  if v_equipment_id is null then
    raise exception 'Esta reserva não está vinculada a um equipamento HIPRO.';
  end if;

  select name into v_client_name from clients where id = v_client_id;

  if coalesce(v_is_mentoria, false) then
    select id into v_category_id from categories where type = 'entrada' and is_default = true and name ilike 'Mentoria%' limit 1;
    if v_category_id is null then
      raise exception 'Categoria "Mentoria" não encontrada (foi renomeada ou removida?). Ajuste o cadastro de categorias antes de finalizar a mentoria.';
    end if;
  else
    select id into v_category_id from categories where type = 'entrada' and is_default = true and name ilike 'Loca%' limit 1;
    if v_category_id is null then
      raise exception 'Categoria "Locação" não encontrada (foi renomeada ou removida?). Ajuste o cadastro de categorias antes de finalizar a reserva.';
    end if;
  end if;

  -- A data final da reserva vai para a locação (nula quando é de um dia só,
  -- igual a create_rental).
  insert into rentals (client_id, equipment_id, event_date, event_date_end, shots, calculated_value, payment_method, notes, created_by, km_ida, valor_deslocamento)
  values (
    v_client_id, v_equipment_id, v_event_date,
    case when v_event_date_end > v_event_date then v_event_date_end else null end,
    p_shots, p_calculated_value, p_payment_method, p_notes, v_created_by, v_km_ida, coalesce(v_valor_deslocamento, 0)
  )
  returning id into v_rental_id;

  if coalesce(v_valor_deslocamento, 0) > 0 then
    select id into v_cat_desloc from categories
     where type = 'entrada' and is_default = true and name ilike 'Deslocamento%' limit 1;

    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, rental_id, created_by)
    values (
      'entrada', v_cat_desloc,
      'Ajuda de custo (deslocamento) - ' || coalesce(v_client_name, ''),
      v_valor_deslocamento, p_payment_method, v_event_date, 'harmonize', v_client_id, v_rental_id, v_created_by
    )
    returning id into v_desloc_tx;

    update rentals set deslocamento_transaction_id = v_desloc_tx where id = v_rental_id;
  end if;

  if p_pago then
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, rental_id, created_by)
    values (
      'entrada',
      v_category_id,
      (case when coalesce(v_is_mentoria, false) then 'Mentoria HIPRO - ' else 'Locação HIPRO - ' end) || coalesce(v_client_name, ''),
      p_calculated_value, p_payment_method, v_event_date, 'harmonize', v_client_id, v_rental_id, v_created_by
    )
    returning id into v_transaction_id;

    v_pix_conta := case when p_payment_method = 'pix' then coalesce(p_pix_conta, 'harmonize') else null end;

    insert into rental_payments (rental_id, forma, valor, data, pix_conta, transaction_id, created_by)
    values (v_rental_id, p_payment_method, p_calculated_value, v_event_date, v_pix_conta, v_transaction_id, v_created_by);

    update rentals set transaction_id = v_transaction_id where id = v_rental_id;
  end if;

  update calendar_events
  set status = 'confirmada',
      value = p_calculated_value,
      rental_id = v_rental_id,
      notes = coalesce(p_notes, notes)
  where id = p_calendar_event_id;

  update clients set stage = 'cliente' where id = v_client_id and stage <> 'cliente';

  return v_rental_id;
end;
$$;

grant execute on function public.finalize_rental_reservation(uuid, integer, numeric, payment_method_type, text, text, boolean) to authenticated;

-- ============================================================
-- FUNIL: tarefas de contato, tags automáticas, confirmação e
-- identidade do cliente
-- ============================================================

-- Ao entrar em "Tentativa de contato", cria a tarefa inicial ("já
-- entrou em contato?"), se ainda não existir uma pendente.
create or replace function public.handle_client_enter_contato()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.stage = 'contato' and (tg_op = 'INSERT' or old.stage is distinct from new.stage) then
    if not exists (
      select 1 from tasks
      where client_id = new.id and status = 'pendente' and type = 'contato_inicial'
    ) then
      insert into tasks (client_id, type, title, due_date)
      values (new.id, 'contato_inicial', 'Fazer o primeiro contato com ' || new.name, public.hoje_local());
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_client_enter_contato
  after insert or update of stage on clients
  for each row execute function public.handle_client_enter_contato();

-- Registra a resposta de uma tarefa de contato. A etiqueta de follow-up
-- anterior é sempre limpa (leva J, item 8) antes de decidir o desfecho —
-- antes disso, respondeu ou estourar o limite deixavam a etiqueta antiga
-- grudada, porque o "return" acontecia antes da limpeza. Se não
-- respondeu, troca pela próxima e cria uma nova tarefa em 2 dias; depois
-- do Follow-up 5, move o cliente para "Nutrição" em vez de criar mais uma.
create or replace function public.register_contact_attempt(
  p_task_id uuid,
  p_responded boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_client_name text;
  v_current_followup integer;
  v_next_followup integer;
  v_tag_id uuid;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para atualizar tarefas de contato';
  end if;

  select client_id, follow_up_number into v_client_id, v_current_followup
  from tasks
  where id = p_task_id and status = 'pendente';

  if v_client_id is null then
    raise exception 'Tarefa não encontrada ou já concluída.';
  end if;

  update tasks
  set status = 'concluida', completed_at = now()
  where id = p_task_id;

  delete from client_tags
  where client_id = v_client_id
    and tag_id in (select id from tags where name like 'Follow-up %');

  -- Respondeu: o lead passa para "Em contato" (conversa em andamento no
  -- WhatsApp), a não ser que já esteja mais adiante no funil.
  if p_responded then
    update clients set stage = 'em_contato'
     where id = v_client_id and stage in ('lead', 'contato', 'nutricao');
    return;
  end if;

  select name into v_client_name from clients where id = v_client_id;
  v_next_followup := coalesce(v_current_followup, 0) + 1;

  if v_next_followup > 5 then
    update clients set stage = 'nutricao' where id = v_client_id;
    return;
  end if;

  select id into v_tag_id from tags where name = 'Follow-up ' || v_next_followup;
  if v_tag_id is not null then
    insert into client_tags (client_id, tag_id) values (v_client_id, v_tag_id)
    on conflict do nothing;
  end if;

  insert into tasks (client_id, type, follow_up_number, title, due_date)
  values (
    v_client_id,
    'followup',
    v_next_followup,
    'Confirmar se ' || coalesce(v_client_name, 'o cliente') || ' respondeu (Follow-up ' || v_next_followup || ')',
    public.hoje_local() + 2
  );
end;
$$;

grant execute on function public.register_contact_attempt to authenticated;

-- Leva V: desfazer a conclusão de uma tarefa marcada por engano. Tarefa
-- manual não tem efeito colateral, mas tarefa de funil pode ter criado
-- a próxima tarefa de follow-up (ou movido o cliente pra 'nutricao') —
-- só desfaz se a tarefa seguinte ainda estiver intocada, removendo-a e
-- recolocando a tag "Follow-up N" removida na conclusão. Não reverte a
-- mudança de estágio para 'nutricao' (não guardamos o estágio anterior).
create or replace function public.desfazer_conclusao_tarefa(p_task_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_type text;
  v_follow_up_number integer;
  v_status text;
  v_next_task_id uuid;
  v_next_task_status text;
  v_tag_id uuid;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para alterar tarefas.';
  end if;

  select client_id, type, follow_up_number, status
    into v_client_id, v_type, v_follow_up_number, v_status
    from tasks where id = p_task_id;

  if not found then
    raise exception 'Tarefa não encontrada.';
  end if;

  if v_status <> 'concluida' then
    raise exception 'Esta tarefa não está concluída.';
  end if;

  if v_type in ('contato_inicial', 'followup') and v_client_id is not null then
    select id, status into v_next_task_id, v_next_task_status
      from tasks
     where client_id = v_client_id
       and type = 'followup'
       and follow_up_number = coalesce(v_follow_up_number, 0) + 1
     order by created_at desc
     limit 1;

    if v_next_task_id is not null then
      if v_next_task_status <> 'pendente' then
        raise exception 'Não dá para desfazer: já existe uma tarefa de follow-up seguinte que já foi mexida. Desfaça essa primeiro.';
      end if;
      delete from tasks where id = v_next_task_id;
    end if;

    if v_follow_up_number is not null then
      select id into v_tag_id from tags where name = 'Follow-up ' || v_follow_up_number;
      if v_tag_id is not null then
        insert into client_tags (client_id, tag_id) values (v_client_id, v_tag_id)
        on conflict do nothing;
      end if;
    end if;
  end if;

  -- Recontato automático: só pode haver uma pendente por cliente. Se a
  -- rotina já gerou a próxima, a reaberta toma o lugar dela.
  if v_type = 'recontato' and v_client_id is not null then
    delete from tasks
     where client_id = v_client_id and type = 'recontato' and status = 'pendente' and id <> p_task_id;
  end if;

  update tasks set status = 'pendente', completed_at = null where id = p_task_id;

  perform public.registrar_movimentacao(
    'editado', 'tasks', p_task_id, public.descrever_registro('tasks', p_task_id),
    jsonb_build_object('acao_detalhada', 'Conclusão da tarefa desfeita (reaberta por engano)')
  );
end;
$$;

grant execute on function public.desfazer_conclusao_tarefa to authenticated;

-- calendar_events passa a ser a fonte de verdade de quando/status de
-- uma locação (leva R): ao mudar data ou status do evento vinculado a
-- uma locação, rentals é atualizado junto automaticamente, em vez de
-- depender de cada função lembrar de fazer as duas gravações.
create or replace function public.sync_rental_from_calendar_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.rental_id is not null
     and (new.date_start is distinct from old.date_start
          or new.status is distinct from old.status
          or new.cancellation_reason is distinct from old.cancellation_reason
          or new.no_show is distinct from old.no_show) then
    update rentals
       set event_date = new.date_start,
           status = new.status,
           cancellation_reason = new.cancellation_reason,
           no_show = new.no_show
     where id = new.rental_id;
  end if;
  return new;
end;
$$;

create trigger trg_sync_rental_from_calendar_event
  after update of date_start, status, cancellation_reason, no_show on calendar_events
  for each row execute function public.sync_rental_from_calendar_event();

-- Ao agendar uma locação HIPRO (evento de agenda com equipamento e
-- cliente vinculados), promove o cliente para a etapa "Agendado"
-- automaticamente. Não regride quem já virou "Cliente".
create or replace function public.handle_locacao_agendada()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.equipment_id is not null and new.client_id is not null then
    update clients
    set stage = 'agendado'
    where id = new.client_id
      and stage not in ('agendado', 'cliente');
  end if;
  return new;
end;
$$;

create trigger trg_locacao_agendada
  after insert on calendar_events
  for each row execute function public.handle_locacao_agendada();

-- Converter para Cliente é uma via de mão única a partir daqui: mover
-- no funil não desfaz uma conversão. Fica no banco (não em cada tela
-- que grava clients.stage) porque hoje já são pelo menos três caminhos
-- de código diferentes que gravam essa coluna.
create or replace function public.marcar_is_client()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.stage = 'cliente' then
    new.is_client := true;
  elsif tg_op = 'UPDATE' then
    new.is_client := old.is_client;
  end if;
  return new;
end;
$$;

create trigger trg_clients_marcar_is_client
  before insert or update of stage on public.clients
  for each row execute function public.marcar_is_client();

-- Registra que "Pedir confirmação no WhatsApp" foi clicado para esta
-- reserva. Só grava o timestamp e o histórico — nunca toca em
-- calendar_events.confirmed. É a contraparte de confirmar_agendamento,
-- que faz o oposto.
create or replace function public.registrar_pedido_confirmacao(p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status event_status_type;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar agendamentos.';
  end if;

  select status into v_status from calendar_events where id = p_event_id;
  if v_status is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Este agendamento está cancelado.';
  end if;

  update calendar_events set confirmation_message_sent_at = now() where id = p_event_id;

  perform public.registrar_movimentacao(
    'pedido_confirmacao_enviado',
    'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    '{}'::jsonb
  );
end;
$$;

grant execute on function public.registrar_pedido_confirmacao to authenticated;

-- ============================================================
-- VIEWS: fonte única de valor contabilizável
--
-- Cinco telas somavam valor cada uma com um conjunto diferente de
-- filtros, e nenhuma excluía locação cancelada (leva A). As views
-- abaixo são a única fonte de valor contabilizável — as telas leem
-- delas em vez de ler as tabelas direto, e cancelar uma locação passa a
-- tirar o valor dela de todos os totais automaticamente, sem apagar
-- linha nenhuma. security_invoker=true mantém o RLS das tabelas de
-- origem valendo para quem consulta a view.
-- ============================================================

create or replace view public.rentals_contabilizaveis
with (security_invoker = true) as
select r.*
from public.rentals r
where r.status <> 'cancelada'
  and r.is_test = false
  and not exists (
    select 1 from public.clients c
    where c.id = r.client_id and c.excluir_financeiro
  );

comment on view public.rentals_contabilizaveis is
  'Locações que contam como faturamento: exclui canceladas, modo teste, e cliente marcado excluir_financeiro (leva G). Toda soma de valor de locação deve ler daqui, nunca de rentals direto. Atenção: usa select *, então ao adicionar coluna em rentals é preciso rodar este create or replace view de novo para a coluna aparecer.';

create or replace view public.transactions_contabilizaveis
with (security_invoker = true) as
select t.*
from public.transactions t
where t.is_test = false
  and (
    t.client_id is null
    or not exists (
      select 1 from public.clients c
      where c.id = t.client_id and c.excluir_financeiro
    )
  )
  and (
    t.rental_id is null
    or exists (
      select 1
      from public.rentals r
      where r.id = t.rental_id
        and r.status <> 'cancelada'
    )
  );

comment on view public.transactions_contabilizaveis is
  'Lançamentos que contam no caixa: exclui modo teste, lançamentos presos a locação cancelada, e cliente marcado excluir_financeiro (leva G). Financeiro, Dashboard e Relatórios devem ler daqui, nunca de transactions direto. Atenção: usa select *, então ao adicionar coluna em transactions é preciso rodar este create or replace view de novo.';

grant select on public.rentals_contabilizaveis to authenticated;
grant select on public.transactions_contabilizaveis to authenticated;

-- Resumo por cliente das taxas de compromisso que estão nos
-- agendamentos (leva C4). Substitui clients.reservation_fee_status, que
-- guardava uma taxa só por cliente quando cada data reservada tem a sua.
create or replace view public.clientes_taxas
with (security_invoker = true) as
select
  c.id as client_id,
  count(*) filter (where ev.taxa_status = 'pendente')            as taxas_pendentes,
  count(*) filter (where ev.taxa_status = 'paga')                as taxas_pagas,
  coalesce(sum(coalesce(ev.taxa_valor, public.valor_taxa_atual()))
           filter (where ev.taxa_status = 'pendente'), 0) as valor_pendente,
  coalesce(sum(coalesce(ev.taxa_valor, public.valor_taxa_atual()))
           filter (where ev.taxa_status = 'paga'), 0)     as valor_pago,
  min(ev.date_start) filter (where ev.taxa_status = 'pendente')  as proxima_pendente
from public.clients c
left join public.calendar_events ev
  on ev.client_id = c.id
 and ev.status <> 'cancelada'
 and ev.equipment_id is not null
group by c.id;

comment on view public.clientes_taxas is
  'Resumo por cliente das taxas de compromisso que estão nos agendamentos. Substitui clients.reservation_fee_status, que guardava uma taxa só por cliente quando cada data reservada tem a sua.';

grant select on public.clientes_taxas to authenticated;

-- Locações realizadas e ainda não pagas, já com o crédito da taxa
-- abatido — a lista de cobrança, e não entra em faturamento nenhum.
create or replace view public.locacoes_a_receber
with (security_invoker = true) as
select
  r.id,
  r.client_id,
  c.name as cliente,
  r.event_date,
  r.calculated_value,
  coalesce((
    select sum(ev.taxa_valor) from calendar_events ev
     where ev.rental_id = r.id and ev.taxa_status = 'paga'
  ), 0) as credito_taxa,
  greatest(r.calculated_value - coalesce((
    select sum(ev.taxa_valor) from calendar_events ev
     where ev.rental_id = r.id and ev.taxa_status = 'paga'
  ), 0), 0) as valor_a_receber
from rentals r
left join clients c on c.id = r.client_id
where r.status = 'realizada'
  and r.pago = false
  and r.is_test = false;

comment on view public.locacoes_a_receber is
  'Locações que aconteceram e ainda não foram pagas, já com o crédito da taxa abatido. É a lista de cobrança, e não entra em faturamento nenhum.';

grant select on public.locacoes_a_receber to authenticated;

-- ============================================================
-- ÍNDICES DE PERFORMANCE (leva J)
-- ============================================================
create index calendar_events_date_start_idx on public.calendar_events(date_start);
create index transactions_date_scope_idx on public.transactions(date, scope);
create index transactions_client_id_idx on public.transactions(client_id);
create index rentals_client_id_idx on public.rentals(client_id);
create index calendar_events_client_id_idx on public.calendar_events(client_id);
-- leva O: rental_id em transactions passa a ser consultado o tempo todo
-- (pagamentos, despesas, rentals_lucro).
create index if not exists transactions_rental_id_idx on public.transactions(rental_id);

-- ============================================================
-- BIOMETRIA (passkey/WebAuthn) — leva O
-- Só a tabela de chaves por aparelho. A verificação da assinatura na
-- hora de liberar uma edição é lógica de backend Next.js e entra na
-- leva da tela de edição — aqui é só onde a chave pública de cada
-- aparelho cadastrado fica guardada.
-- ============================================================
create table public.webauthn_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  counter bigint not null default 0,
  device_label text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

comment on table public.webauthn_credentials is
  'Chaves de biometria (passkey/WebAuthn) cadastradas por aparelho, para liberar a edição de lançamentos sem digitar senha. Guarda só a chave pública de cada aparelho — nunca a biometria em si, que nunca sai do celular.';

create index webauthn_credentials_user_id_idx on public.webauthn_credentials(user_id);

alter table public.webauthn_credentials enable row level security;

create policy "webauthn_credentials_self" on webauthn_credentials for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================================================
-- TAGS AUTOMÁTICAS (usadas pelo fluxo de follow-up)
-- ============================================================
insert into tags (name, color, is_automatic) values
  ('Follow-up 1', '#7EC8E3', true),
  ('Follow-up 2', '#7EC8E3', true),
  ('Follow-up 3', '#B8A0D0', true),
  ('Follow-up 4', '#B8A0D0', true),
  ('Follow-up 5', '#E8789A', true)
on conflict (name) do nothing;

-- ============================================================
-- Depois de criar seu usuário em Authentication > Users,
-- rode isto trocando o e-mail, para virar admin com acesso total:
-- ============================================================
-- update profiles set is_admin = true,
--   permissions = '{"dashboard":true,"financeiro":true,"clientes":true,
--     "agenda":true,"equipamentos":true,"relatorios":true,
--     "exportacao":true,"configuracoes":true}'::jsonb
-- where email = 'seu-email@exemplo.com';

-- ============================================================
-- FUNIL DE CLIENTES, PARTE 1: última locação por cliente
-- (a etapa Reativar/Pré-reserva/Agendamento/Cliente é calculada na tela)
-- ============================================================
comment on column public.settings.dias_ate_reativar is
  'Dias sem locação concluída para o cliente sair da etapa "Cliente" e cair em "Reativar" no funil de clientes. Padrão 45.';
comment on column public.settings.recontato_intervalo_dias is
  'Intervalo, em dias, da tarefa automática de recontato de clientes nas etapas Cliente e Reativar. Padrão 10. Usado pela rotina de tarefas (Parte 2 do funil).';

create or replace view public.clientes_ultima_locacao
with (security_invoker = true) as
select
  r.client_id,
  max(r.event_date) as ultima_locacao
from public.rentals r
where r.status <> 'cancelada'
  and r.event_date <= public.hoje_local()
group by r.client_id;

comment on view public.clientes_ultima_locacao is
  'Data da última locação já ocorrida (não cancelada) de cada cliente. Base da etapa Cliente/Reativar no funil.';

grant select on public.clientes_ultima_locacao to authenticated;

-- ============================================================
-- FUNIL DE CLIENTES, PARTE 2: tarefa automática de recontato
--
-- Chamada ao abrir Funil e Tarefas (não há agendador no projeto). Para
-- cada cliente que não tem reserva futura (ou seja, está em Cliente ou
-- Reativar), mantém UMA tarefa pendente de recontato, vencendo
-- `recontato_intervalo_dias` depois da referência mais recente entre a
-- última locação concluída, o último recontato concluído e o cadastro.
-- Quem passa a ter reserva (Pré-reserva ou Agendamento) perde a tarefa
-- pendente. Não gera nada com a automação desligada ou em modo teste.
-- ============================================================
create or replace function public.gerar_tarefas_recontato()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ativo boolean;
  v_intervalo integer;
  v_teste boolean;
  v_hoje date := public.hoje_local();
  v_criadas integer := 0;
begin
  if auth.uid() is null then
    return 0;
  end if;

  select recontato_automatico, recontato_intervalo_dias, test_mode
    into v_ativo, v_intervalo, v_teste
    from settings where id;

  if not coalesce(v_ativo, false) or coalesce(v_teste, false) then
    return 0;
  end if;

  delete from tasks t
   where t.type = 'recontato' and t.status = 'pendente'
     and exists (
       select 1 from calendar_events ev
        where ev.client_id = t.client_id
          and ev.status <> 'cancelada'
          and ev.equipment_id is not null
          and not ev.is_mentoria
          and ev.date_start >= v_hoje
     );

  insert into tasks (client_id, type, title, due_date)
  select c.id, 'recontato', 'Recontato com o cliente',
         greatest(
           coalesce((select max(r.event_date) from rentals r
                      where r.client_id = c.id and r.status <> 'cancelada' and r.event_date <= v_hoje),
                    date '0001-01-01'),
           coalesce((select max((t.completed_at at time zone 'America/Sao_Paulo')::date) from tasks t
                      where t.client_id = c.id and t.type = 'recontato' and t.status = 'concluida'),
                    date '0001-01-01'),
           (c.created_at at time zone 'America/Sao_Paulo')::date
         ) + v_intervalo
    from clients c
   where c.is_client
     and not c.is_test
     and not exists (
       select 1 from calendar_events ev
        where ev.client_id = c.id
          and ev.status <> 'cancelada'
          and ev.equipment_id is not null
          and not ev.is_mentoria
          and ev.date_start >= v_hoje
     )
     and not exists (
       select 1 from tasks t where t.client_id = c.id and t.type = 'recontato' and t.status = 'pendente'
     )
  on conflict do nothing;

  get diagnostics v_criadas = row_count;
  return v_criadas;
end;
$$;

grant execute on function public.gerar_tarefas_recontato to authenticated;

-- ============================================================
-- ITEM 2: tarefas automáticas da agenda (confirmação, pós-locação,
-- cobrança da taxa). Chamada ao abrir Funil e Tarefas.
-- ============================================================
create or replace function public.gerar_tarefas_agenda()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  s settings%rowtype;
  v_hoje date := public.hoje_local();
  v_total integer := 0;
  v_n integer;
begin
  if auth.uid() is null then
    return 0;
  end if;

  select * into s from settings where id;
  if not found or coalesce(s.test_mode, false) then
    return 0;
  end if;

  -- 1) Confirmar presença: X dias antes de agendamento não confirmado.
  if s.tarefa_confirmacao_ativa then
    delete from tasks t
     using calendar_events ev
     where t.event_id = ev.id and t.type = 'confirmacao' and t.status = 'pendente'
       and (ev.confirmed or ev.status = 'cancelada' or ev.date_start < v_hoje
            or ev.date_start - s.dias_antes_confirmacao > v_hoje);

    insert into tasks (client_id, type, title, due_date, event_id)
    select ev.client_id, 'confirmacao',
           'Confirmar presença de ' || to_char(ev.date_start, 'DD/MM'),
           greatest(ev.date_start - s.dias_antes_confirmacao, v_hoje), ev.id
      from calendar_events ev
      join clients c on c.id = ev.client_id
     where ev.equipment_id is not null
       and ev.status <> 'cancelada'
       and not ev.confirmed
       and not ev.is_test and not c.is_test
       and ev.date_start >= v_hoje
       and ev.date_start - s.dias_antes_confirmacao <= v_hoje
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end if;

  -- 2) Pós-locação: X dias depois da locação (janela de 14 dias para trás,
  --    para a primeira execução não despejar o histórico antigo).
  if s.tarefa_pos_locacao_ativa then
    delete from tasks t
     using calendar_events ev
     where t.event_id = ev.id and t.type = 'pos_locacao' and t.status = 'pendente'
       and (ev.status = 'cancelada' or ev.no_show);

    insert into tasks (client_id, type, title, due_date, event_id)
    select ev.client_id, 'pos_locacao',
           'Pós-locação de ' || to_char(ev.date_start, 'DD/MM'),
           ev.date_start + s.dias_pos_locacao, ev.id
      from calendar_events ev
      join clients c on c.id = ev.client_id
     where ev.rental_id is not null
       and not ev.is_mentoria
       and ev.status <> 'cancelada'
       and not ev.no_show
       and not ev.is_test and not c.is_test
       and ev.date_start + s.dias_pos_locacao <= v_hoje
       and ev.date_start >= v_hoje - 14
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end if;

  -- 3) Cobrar taxa de reserva: pendente há X dias desde que a reserva foi criada.
  if s.tarefa_taxa_ativa then
    delete from tasks t
     using calendar_events ev
     where t.event_id = ev.id and t.type = 'cobranca_taxa' and t.status = 'pendente'
       and (ev.taxa_status <> 'pendente' or ev.status = 'cancelada' or ev.date_start < v_hoje);

    insert into tasks (client_id, type, title, due_date, event_id)
    select ev.client_id, 'cobranca_taxa',
           'Cobrar taxa de reserva (' || to_char(ev.date_start, 'DD/MM') || ')',
           (ev.created_at at time zone 'America/Sao_Paulo')::date + s.dias_cobranca_taxa, ev.id
      from calendar_events ev
      join clients c on c.id = ev.client_id
     where ev.taxa_status = 'pendente'
       and ev.status <> 'cancelada'
       and not ev.is_test and not c.is_test
       and ev.date_start >= v_hoje
       and (ev.created_at at time zone 'America/Sao_Paulo')::date + s.dias_cobranca_taxa <= v_hoje
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end if;

  return v_total;
end;
$$;

grant execute on function public.gerar_tarefas_agenda to authenticated;

-- ============================================================
-- OBJETOS QUE EXISTIAM NO BANCO E NÃO ESTAVAM NESTE ARQUIVO
-- (2026-10-05, copiados de pg_get_functiondef / pg_get_triggerdef do
-- projeto vidnlzbxaxjlmzncqhxw; as migrations de origem nunca foram
-- guardadas em migrations/)
-- ============================================================

-- Calendário público de disponibilidade: só data, código do equipamento e
-- se está reservado ou com taxa pendente, sem nome de cliente. Executável
-- por anon (privilégio padrão do Postgres, nenhum revoke no banco).
create or replace function public.disponibilidade_publica(p_inicio date, p_fim date)
returns table(data date, equipamento text, situacao text)
language sql
stable
security definer
set search_path to 'public'
as $$
  select d::date,
         e.code::text,
         case when ce.taxa_status = 'pendente' then 'pre_reserva'
              else 'agendado' end
    from calendar_events ce
    join equipments e on e.id = ce.equipment_id
    cross join lateral generate_series(ce.date_start::timestamp, ce.date_end::timestamp, interval '1 day') d
   where d::date between p_inicio and p_fim
     and ce.status <> 'cancelada'
   order by d::date, e.code;
$$;

-- Marca como cliente ao entrar na etapa "cliente" e impede tirar a marca,
-- preservando a data original (became_client_at). Convive com
-- marcar_is_client (acima), que faz parte disso de outro jeito.
create or replace function public.keep_client_forever()
returns trigger
language plpgsql
as $$
begin
  -- Marca como cliente ao entrar na etapa "cliente"
  if new.stage = 'cliente' and not coalesce(old.is_client, false) then
    new.is_client := true;
    new.became_client_at := coalesce(new.became_client_at, now());
  end if;

  -- Impede que alguém tire a marca de cliente e mantém a data original
  if tg_op = 'UPDATE' and old.is_client = true then
    new.is_client := true;
    new.became_client_at := coalesce(old.became_client_at, new.became_client_at, now());
  end if;

  return new;
end;
$$;

create trigger trg_keep_client_forever
  before insert or update on public.clients
  for each row execute function public.keep_client_forever();

-- Preenche became_client_at quando is_client vira true sem data.
create or replace function public.set_became_client_at()
returns trigger
language plpgsql
as $$
begin
  if new.is_client = true and new.became_client_at is null then
    new.became_client_at := now();
  end if;
  return new;
end;
$$;

create trigger trg_set_became_client_at
  before insert or update on public.clients
  for each row execute function public.set_became_client_at();

-- ============================================================
-- CONTAGEM INICIAL GUARDADA NA RESERVA (2026-10-05)
-- ============================================================
-- p_contagem nulo apaga a contagem registrada.
create or replace function public.definir_contagem_inicial_reserva(p_event_id uuid, p_contagem bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status event_status_type;
  v_rental uuid;
  v_equip uuid;
  v_antes bigint;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar agendamentos.';
  end if;
  if p_contagem is not null and p_contagem < 0 then
    raise exception 'A contagem não pode ser negativa.';
  end if;

  select status, rental_id, equipment_id, contagem_inicial
    into v_status, v_rental, v_equip, v_antes
    from calendar_events where id = p_event_id;

  if v_status is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_equip is null then
    raise exception 'Só reservas de equipamento têm contagem.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Este agendamento está cancelado.';
  end if;
  if v_rental is not null then
    raise exception 'Esta reserva já foi finalizada: a contagem ficou registrada na locação.';
  end if;

  update calendar_events
     set contagem_inicial = p_contagem,
         contagem_inicial_em = case when p_contagem is null then null else now() end
   where id = p_event_id;

  -- A tabela movimentacoes só aceita as ações listadas no seu CHECK; usa
  -- "editado" e diz o que mudou em acao_detalhada, como editar_pagamento_locacao.
  perform public.registrar_movimentacao(
    'editado',
    'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    jsonb_build_object(
      'acao_detalhada', 'contagem inicial do equipamento',
      'antes', v_antes,
      'depois', p_contagem
    )
  );
end;
$$;

-- ============================================================
-- EMPRÉSTIMOS A TERCEIROS (2026-10-06, migration emprestimos)
-- Empréstimo não é despesa nem receita: sai do caixa e deve voltar. Cada
-- movimento tem um lançamento espelho em transactions (categorias
-- "Empréstimo concedido" / "Devolução de empréstimo"), que as telas deixam
-- fora do Resultado e do faturamento.
-- ============================================================
insert into public.categories (name, type, scope, is_default)
select v.name, v.type::entry_type, 'harmonize', true
  from (values ('Empréstimo concedido', 'saida'), ('Devolução de empréstimo', 'entrada')) v(name, type)
 where not exists (
   select 1 from public.categories c
    where c.name = v.name and c.type = v.type::entry_type and c.scope = 'harmonize'
 );

create table if not exists public.emprestimos (
  id uuid primary key default gen_random_uuid(),
  devedor text not null check (length(trim(devedor)) > 0),
  tipo text not null check (tipo in ('concedido', 'devolucao')),
  valor numeric(12,2) not null check (valor > 0),
  data date not null default public.hoje_local(),
  descricao text,
  transaction_id uuid references public.transactions(id) on delete set null,
  is_test boolean not null default false,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

comment on table public.emprestimos is
  'Empréstimos que o dono faz a terceiros e as devoluções. Saldo por devedor = concedido - devolvido. Cada linha tem um lançamento espelho em transactions (categorias Empréstimo concedido / Devolução de empréstimo).';

create index if not exists emprestimos_devedor_idx on public.emprestimos (devedor);

alter table public.emprestimos enable row level security;

drop policy if exists "emprestimos_select" on public.emprestimos;
create policy "emprestimos_select" on public.emprestimos for select using (has_module_permission('financeiro'));
-- Sem insert/update/delete direto: só pelas funções abaixo, que mantêm o
-- lançamento do Financeiro junto.

drop trigger if exists emprestimos_apply_test_mode on public.emprestimos;
create trigger emprestimos_apply_test_mode
  before insert on public.emprestimos
  for each row execute function public.apply_test_mode();

create or replace function public.registrar_emprestimo(
  p_devedor text,
  p_tipo text,
  p_valor numeric,
  p_forma payment_method_type,
  p_data date default public.hoje_local(),
  p_descricao text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
  v_categoria uuid;
  v_transacao uuid;
  v_id uuid;
  v_saldo numeric;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para lançar empréstimos.';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  if p_tipo not in ('concedido', 'devolucao') then
    raise exception 'Tipo inválido.';
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;

  if p_tipo = 'devolucao' then
    select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0)
      into v_saldo
      from emprestimos where devedor = v_devedor;
    if round(p_valor, 2) > round(v_saldo, 2) then
      raise exception 'A devolução (%) é maior que o saldo devido por % (%).',
        public.formatar_reais(p_valor), v_devedor, public.formatar_reais(v_saldo);
    end if;
  end if;

  select id into v_categoria
    from categories
   where scope = 'harmonize'
     and name = case when p_tipo = 'concedido' then 'Empréstimo concedido' else 'Devolução de empréstimo' end
   limit 1;

  insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
  values (
    case when p_tipo = 'concedido' then 'saida' else 'entrada' end::entry_type,
    v_categoria,
    case when p_tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor,
    p_valor, p_forma, coalesce(p_data, hoje_local()), 'harmonize', nullif(trim(p_descricao), ''), auth.uid()
  )
  returning id into v_transacao;

  insert into emprestimos (devedor, tipo, valor, data, descricao, transaction_id, created_by)
  values (v_devedor, p_tipo, p_valor, coalesce(p_data, hoje_local()), nullif(trim(p_descricao), ''), v_transacao, auth.uid())
  returning id into v_id;

  perform public.registrar_movimentacao(
    'criado', 'emprestimos', v_id,
    case when p_tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_devedor
      || ' (' || public.formatar_reais(p_valor) || ')',
    jsonb_build_object('tipo', p_tipo, 'valor', round(p_valor, 2), 'devedor', v_devedor)
  );

  return v_id;
end;
$$;

create or replace function public.remover_emprestimo(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_linha emprestimos%rowtype;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;

  select * into v_linha from emprestimos where id = p_id;
  if not found then
    raise exception 'Lançamento de empréstimo não encontrado.';
  end if;

  delete from emprestimos where id = p_id;
  if v_linha.transaction_id is not null then
    delete from transactions where id = v_linha.transaction_id;
  end if;

  perform public.registrar_movimentacao(
    'excluido', 'emprestimos', p_id,
    case when v_linha.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_linha.devedor
      || ' (' || public.formatar_reais(v_linha.valor) || ')',
    jsonb_build_object('tipo', v_linha.tipo, 'valor', v_linha.valor, 'data', v_linha.data)
  );
end;
$$;

revoke execute on function public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text) from public, anon;
grant execute on function public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text) to authenticated, service_role;
revoke execute on function public.remover_emprestimo(uuid) from public, anon;
grant execute on function public.remover_emprestimo(uuid) to authenticated, service_role;

-- ============================================================
-- AVISOS NO CELULAR (2026-10-08, migration avisos-no-celular)
-- Web push: aparelhos inscritos e a função que entrega os segredos (cofre do
-- Supabase) à Edge Function "alertas". O relógio (pg_cron) fica no fim do
-- arquivo, depois dos privilégios.
-- ============================================================
create table if not exists public.push_inscricoes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  aparelho text,
  created_at timestamptz not null default now(),
  ultimo_envio timestamptz
);

comment on table public.push_inscricoes is
  'Aparelhos inscritos para receber avisos do Harmonize (web push). Uma linha por navegador/celular. A função alertas remove sozinha a inscrição que o navegador recusar (404/410).';

alter table public.push_inscricoes enable row level security;

drop policy if exists "push_inscricoes_select" on public.push_inscricoes;
drop policy if exists "push_inscricoes_insert" on public.push_inscricoes;
drop policy if exists "push_inscricoes_update" on public.push_inscricoes;
drop policy if exists "push_inscricoes_delete" on public.push_inscricoes;
create policy "push_inscricoes_select" on public.push_inscricoes for select using (user_id = auth.uid());
create policy "push_inscricoes_insert" on public.push_inscricoes for insert with check (user_id = auth.uid());
create policy "push_inscricoes_update" on public.push_inscricoes for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "push_inscricoes_delete" on public.push_inscricoes for delete using (user_id = auth.uid());

-- plpgsql (e não sql) para o corpo só ser conferido na hora de rodar: o
-- schema.sql também carrega num Postgres sem o cofre do Supabase.
create or replace function public.alertas_segredos()
returns table(vapid_private text, segredo text)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'harmonize_vapid_private'),
      (select decrypted_secret from vault.decrypted_secrets where name = 'harmonize_alertas_segredo');
end;
$$;


-- ============================================================
-- PRIVILÉGIOS DE EXECUÇÃO (2026-10-05, fecha-funcoes-sem-login e
-- fecha-calendario-publico)
--
-- Todas as funções do app ficam fechadas para quem não está logado (anon e
-- PUBLIC) e abertas para authenticated e service_role, sem exceção (o
-- calendário público disponibilidade_publica também foi fechado). Três funções
-- só são usadas por outras funções do banco (que rodam como dono), então
-- quem está logado também não as chama. Fica no fim do arquivo para valer
-- para todas as funções acima. Funções novas: depois de criar, rodar
-- "revoke execute on function <nome> from public, anon;".
-- ============================================================
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as assinatura
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public, anon', r.assinatura);
    execute format('grant execute on function %s to authenticated, service_role', r.assinatura);
  end loop;
end $$;

revoke execute on function public.registrar_movimentacao(text, text, uuid, text, jsonb) from authenticated;
revoke execute on function public.descrever_registro(text, uuid) from authenticated;
revoke execute on function public.recalcular_pagamento_locacao(uuid) from authenticated;

alter default privileges for role postgres in schema public revoke execute on functions from anon;

-- Avisos no celular: só a Edge Function (service_role) lê os segredos. Fica
-- depois do bloco geral, que liberaria para authenticated.
revoke execute on function public.alertas_segredos() from public, anon, authenticated;
grant execute on function public.alertas_segredos() to service_role;

-- Relógio dos avisos (7h30 e 18h de Brasília). Só existe no Supabase, que tem
-- pg_cron, pg_net e o cofre; num Postgres comum este bloco não faz nada.
do $relogio$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net')
     and exists (select 1 from pg_namespace where nspname = 'vault') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net with schema extensions;
    perform cron.unschedule(jobid) from cron.job where jobname in ('harmonize-alerta-manha', 'harmonize-alerta-vespera');
      
      perform cron.schedule(
        'harmonize-alerta-manha',
        '30 10 * * *',
        $job$
        select net.http_post(
          url := 'https://vidnlzbxaxjlmzncqhxw.supabase.co/functions/v1/alertas',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-alerta-segredo', (select decrypted_secret from vault.decrypted_secrets where name = 'harmonize_alertas_segredo')
          ),
          body := jsonb_build_object('tipo', 'resumo')
        );
        $job$
      );
      
      perform cron.schedule(
        'harmonize-alerta-vespera',
        '0 21 * * *',
        $job$
        select net.http_post(
          url := 'https://vidnlzbxaxjlmzncqhxw.supabase.co/functions/v1/alertas',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-alerta-segredo', (select decrypted_secret from vault.decrypted_secrets where name = 'harmonize_alertas_segredo')
          ),
          body := jsonb_build_object('tipo', 'vespera')
        );
        $job$
      );
  end if;
end
$relogio$;

-- Aviso de domingo 19h: fechamento da semana e backup (migrations/2026-10-08-aviso-de-domingo.sql).
do $domingo$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net')
     and exists (select 1 from pg_namespace where nspname = 'vault') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net with schema extensions;
    perform cron.unschedule(jobid) from cron.job where jobname = 'harmonize-alerta-domingo';
    perform cron.schedule(
      'harmonize-alerta-domingo',
      '0 22 * * 0',
      $job$
      select net.http_post(
        url := 'https://vidnlzbxaxjlmzncqhxw.supabase.co/functions/v1/alertas',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-alerta-segredo', (select decrypted_secret from vault.decrypted_secrets where name = 'harmonize_alertas_segredo')
        ),
        body := jsonb_build_object('tipo', 'domingo')
      );
      $job$
    );
  else
    raise notice 'Sem pg_cron/pg_net/vault: aviso de domingo não agendado.';
  end if;
end
$domingo$;

-- Fotos do contador e comprovantes (migrations/2026-10-08-fotos-e-comprovantes.sql):
-- pastas privadas no Storage; fotos com o módulo agenda, comprovantes com o financeiro.
do $fotos$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sem Storage do Supabase: pastas de fotos e comprovantes não criadas.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('fotos-contador', 'fotos-contador', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "fotos_contador_ler" on storage.objects;
  drop policy if exists "fotos_contador_enviar" on storage.objects;
  drop policy if exists "fotos_contador_trocar" on storage.objects;
  drop policy if exists "fotos_contador_apagar" on storage.objects;

  create policy "fotos_contador_ler" on storage.objects for select to authenticated
    using (bucket_id = 'fotos-contador' and public.has_module_permission('agenda'));
  create policy "fotos_contador_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'fotos-contador' and public.has_module_permission('agenda'));
  create policy "fotos_contador_trocar" on storage.objects for update to authenticated
    using (bucket_id = 'fotos-contador' and public.has_module_permission('agenda'))
    with check (bucket_id = 'fotos-contador' and public.has_module_permission('agenda'));
  create policy "fotos_contador_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'fotos-contador' and public.has_module_permission('agenda'));

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('comprovantes', 'comprovantes', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "comprovantes_ler" on storage.objects;
  drop policy if exists "comprovantes_enviar" on storage.objects;
  drop policy if exists "comprovantes_apagar" on storage.objects;

  create policy "comprovantes_ler" on storage.objects for select to authenticated
    using (bucket_id = 'comprovantes' and public.has_module_permission('financeiro'));
  create policy "comprovantes_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'comprovantes' and public.has_module_permission('financeiro'));
  create policy "comprovantes_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'comprovantes' and public.has_module_permission('financeiro'));
end
$fotos$;

-- ------------------------------------------------------------
-- BLOQUEIO DA AGENDA POR PERÍODO (migrations/2026-10-10-bloqueio-por-periodo.sql)
-- ------------------------------------------------------------
create table if not exists public.bloqueios_equipamento (
  id uuid primary key default gen_random_uuid(),
  equipment_id uuid not null references public.equipments(id) on delete cascade,
  tipo text not null check (tipo in ('manutencao', 'recesso', 'outro')),
  motivo text,
  data_inicio date not null,
  data_fim date not null,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  check (data_fim >= data_inicio)
);

create index if not exists bloqueios_equipamento_periodo_idx
  on public.bloqueios_equipamento (equipment_id, data_inicio, data_fim);

comment on table public.bloqueios_equipamento is
  'Períodos em que um HIPRO não pode ser reservado (manutenção programada, recesso, outro). Datas inclusivas. Escrito só pelas funções criar_bloqueio_equipamento, alterar_fim_bloqueio_equipamento e excluir_bloqueio_equipamento.';

alter table public.bloqueios_equipamento enable row level security;
drop policy if exists "bloqueios_select" on public.bloqueios_equipamento;
create policy "bloqueios_select" on public.bloqueios_equipamento
  for select using (has_module_permission('agenda') or has_module_permission('equipamentos'));

-- Rótulo do tipo, para mensagens.
create or replace function public.rotulo_bloqueio(p_tipo text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_tipo when 'manutencao' then 'manutenção' when 'recesso' then 'recesso' else 'bloqueio' end;
$$;

-- Põe o equipamento em manutenção quando um bloqueio de manutenção cobre
-- hoje (previsão de volta = dia seguinte ao último dia bloqueado), e tira
-- quando o bloqueio que o colocou deixou de cobrir hoje. Não mexe numa
-- manutenção marcada à mão sem bloqueio.
create or replace function public.sincronizar_manutencao_por_bloqueio(p_equipment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hoje date := public.hoje_local();
  v_eq record;
  v_bl record;
begin
  select id, name, status, status_previsto_fim into v_eq from equipments where id = p_equipment_id;
  if v_eq.id is null then
    return;
  end if;

  select * into v_bl from bloqueios_equipamento
   where equipment_id = p_equipment_id and tipo = 'manutencao'
     and data_inicio <= v_hoje and data_fim >= v_hoje
   order by data_fim desc
   limit 1;

  if v_bl.id is not null then
    if v_eq.status <> 'manutencao' then
      update equipments
         set status = 'manutencao',
             status_motivo = coalesce(nullif(trim(v_bl.motivo), ''), 'Manutenção programada'),
             status_desde = now(),
             status_previsto_fim = v_bl.data_fim + 1
       where id = p_equipment_id;
      perform public.registrar_movimentacao(
        'manutencao_iniciada', 'equipments', p_equipment_id, 'Equipamento ' || v_eq.name,
        jsonb_build_object('motivo', coalesce(nullif(trim(v_bl.motivo), ''), 'manutenção programada'),
                           'previsto_fim', to_char(v_bl.data_fim + 1, 'DD/MM/YYYY'))
      );
    elsif v_eq.status_previsto_fim is distinct from v_bl.data_fim + 1 then
      update equipments set status_previsto_fim = v_bl.data_fim + 1 where id = p_equipment_id;
    end if;
  end if;
end;
$$;

create or replace function public.criar_bloqueio_equipamento(
  p_equipment_id uuid,
  p_tipo text,
  p_inicio date,
  p_fim date,
  p_motivo text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_id uuid;
  v_choque record;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para bloquear a agenda.';
  end if;
  if p_tipo not in ('manutencao', 'recesso', 'outro') then
    raise exception 'Tipo de bloqueio inválido.';
  end if;
  if p_inicio is null or p_fim is null then
    raise exception 'Informe o primeiro e o último dia do bloqueio.';
  end if;
  if p_fim < p_inicio then
    raise exception 'O último dia não pode ser antes do primeiro.';
  end if;
  if p_fim < public.hoje_local() then
    raise exception 'O período já passou.';
  end if;

  select name into v_nome from equipments where id = p_equipment_id;
  if v_nome is null then
    raise exception 'Equipamento não encontrado.';
  end if;

  select * into v_choque from bloqueios_equipamento
   where equipment_id = p_equipment_id and data_inicio <= p_fim and data_fim >= p_inicio
   limit 1;
  if v_choque.id is not null then
    raise exception 'O % já tem um bloqueio (%) de % a % que encosta nesse período. Mude ou exclua aquele antes.',
      v_nome, rotulo_bloqueio(v_choque.tipo), to_char(v_choque.data_inicio, 'DD/MM'), to_char(v_choque.data_fim, 'DD/MM');
  end if;

  insert into bloqueios_equipamento (equipment_id, tipo, motivo, data_inicio, data_fim)
  values (p_equipment_id, p_tipo, nullif(trim(p_motivo), ''), p_inicio, p_fim)
  returning id into v_id;

  perform public.registrar_movimentacao(
    'criado', 'equipments', p_equipment_id, 'Equipamento ' || v_nome,
    jsonb_build_object('acao_detalhada',
      'Agenda bloqueada (' || rotulo_bloqueio(p_tipo) || ') de ' || to_char(p_inicio, 'DD/MM/YYYY') || ' a ' || to_char(p_fim, 'DD/MM/YYYY'),
      'motivo', coalesce(nullif(trim(p_motivo), ''), 'não informado'))
  );

  perform public.sincronizar_manutencao_por_bloqueio(p_equipment_id);
  return v_id;
end;
$$;

-- Muda o último dia do bloqueio (a "data de volta" é o dia seguinte).
create or replace function public.alterar_fim_bloqueio_equipamento(p_bloqueio_id uuid, p_fim date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bl record;
  v_nome text;
  v_choque record;
  v_hoje date := public.hoje_local();
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para mudar o bloqueio.';
  end if;
  select * into v_bl from bloqueios_equipamento where id = p_bloqueio_id;
  if v_bl.id is null then
    raise exception 'Bloqueio não encontrado.';
  end if;
  if p_fim is null or p_fim < v_bl.data_inicio then
    raise exception 'O último dia não pode ser antes do primeiro (%).', to_char(v_bl.data_inicio, 'DD/MM/YYYY');
  end if;
  if p_fim < v_hoje - 1 then
    raise exception 'O último dia não pode ficar no passado.';
  end if;

  select * into v_choque from bloqueios_equipamento
   where equipment_id = v_bl.equipment_id and id <> v_bl.id
     and data_inicio <= p_fim and data_fim >= v_bl.data_inicio
   limit 1;
  if v_choque.id is not null then
    raise exception 'Esse novo prazo encosta em outro bloqueio (% a %).',
      to_char(v_choque.data_inicio, 'DD/MM'), to_char(v_choque.data_fim, 'DD/MM');
  end if;

  update bloqueios_equipamento set data_fim = p_fim where id = p_bloqueio_id;
  select name into v_nome from equipments where id = v_bl.equipment_id;

  -- Manutenção em curso deste bloqueio: acompanha o novo prazo, ou termina
  -- se o bloqueio deixou de cobrir hoje.
  if v_bl.tipo = 'manutencao' then
    update equipments
       set status_previsto_fim = p_fim + 1
     where id = v_bl.equipment_id and status = 'manutencao' and status_previsto_fim = v_bl.data_fim + 1;
  end if;

  perform public.registrar_movimentacao(
    'editado', 'equipments', v_bl.equipment_id, 'Equipamento ' || v_nome,
    jsonb_build_object('acao_detalhada',
      'Bloqueio (' || rotulo_bloqueio(v_bl.tipo) || ') agora vai até ' || to_char(p_fim, 'DD/MM/YYYY'))
  );

  perform public.aplicar_previsoes_manutencao_vencidas();
end;
$$;

create or replace function public.excluir_bloqueio_equipamento(p_bloqueio_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bl record;
  v_nome text;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para excluir o bloqueio.';
  end if;
  select * into v_bl from bloqueios_equipamento where id = p_bloqueio_id;
  if v_bl.id is null then
    raise exception 'Bloqueio não encontrado.';
  end if;
  select name into v_nome from equipments where id = v_bl.equipment_id;

  delete from bloqueios_equipamento where id = p_bloqueio_id;

  -- Se era a manutenção em curso que este bloqueio abriu, devolve o equipamento.
  if v_bl.tipo = 'manutencao' then
    update equipments
       set status = 'ativo', status_motivo = null, status_desde = now(), status_previsto_fim = null
     where id = v_bl.equipment_id and status = 'manutencao' and status_previsto_fim = v_bl.data_fim + 1;
    if found then
      perform public.registrar_movimentacao(
        'manutencao_finalizada', 'equipments', v_bl.equipment_id, 'Equipamento ' || v_nome,
        jsonb_build_object('motivo', 'bloqueio de manutenção excluído')
      );
    end if;
  end if;

  perform public.registrar_movimentacao(
    'excluido', 'equipments', v_bl.equipment_id, 'Equipamento ' || v_nome,
    jsonb_build_object('acao_detalhada',
      'Bloqueio (' || rotulo_bloqueio(v_bl.tipo) || ') de ' || to_char(v_bl.data_inicio, 'DD/MM/YYYY') || ' a ' || to_char(v_bl.data_fim, 'DD/MM/YYYY') || ' excluído')
  );
end;
$$;

-- Reserva de HIPRO dentro de um período bloqueado é recusada. Só confere
-- quando a reserva nasce, muda de data ou de equipamento, ou volta de
-- cancelada: o que já existia no período continua como está.
create or replace function public.validar_bloqueio_equipamento()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bl record;
  v_nome text;
begin
  if new.equipment_id is null or new.status = 'cancelada' then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.date_start = old.date_start
     and new.date_end = old.date_end
     and new.equipment_id is not distinct from old.equipment_id
     and old.status <> 'cancelada' then
    return new;
  end if;

  select * into v_bl from bloqueios_equipamento
   where equipment_id = new.equipment_id
     and data_inicio <= new.date_end and data_fim >= new.date_start
   order by data_inicio
   limit 1;
  if v_bl.id is not null then
    select name into v_nome from equipments where id = new.equipment_id;
    raise exception '%', format(
      'O %s está bloqueado (%s) de %s a %s%s. Escolha outra data ou mude o bloqueio em Equipamentos.',
      v_nome, rotulo_bloqueio(v_bl.tipo), to_char(v_bl.data_inicio, 'DD/MM'), to_char(v_bl.data_fim, 'DD/MM'),
      case when nullif(trim(v_bl.motivo), '') is not null then ': ' || trim(v_bl.motivo) else '' end);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_validar_bloqueio_equipamento on public.calendar_events;
create trigger trg_validar_bloqueio_equipamento
  before insert or update of date_start, date_end, equipment_id, status on public.calendar_events
  for each row execute function public.validar_bloqueio_equipamento();

revoke execute on function public.rotulo_bloqueio(text) from public, anon;
revoke execute on function public.sincronizar_manutencao_por_bloqueio(uuid) from public, anon, authenticated;
revoke execute on function public.criar_bloqueio_equipamento(uuid, text, date, date, text) from public, anon;
revoke execute on function public.alterar_fim_bloqueio_equipamento(uuid, date) from public, anon;
revoke execute on function public.excluir_bloqueio_equipamento(uuid) from public, anon;
revoke execute on function public.validar_bloqueio_equipamento() from public, anon;
grant execute on function public.rotulo_bloqueio(text) to authenticated, service_role;
grant execute on function public.sincronizar_manutencao_por_bloqueio(uuid) to service_role;
grant execute on function public.criar_bloqueio_equipamento(uuid, text, date, date, text) to authenticated, service_role;
grant execute on function public.alterar_fim_bloqueio_equipamento(uuid, date) to authenticated, service_role;
grant execute on function public.excluir_bloqueio_equipamento(uuid) to authenticated, service_role;
grant select on public.bloqueios_equipamento to authenticated, service_role;

-- ------------------------------------------------------------
-- APLICADORES E DESGASTE POR DISPAROS (migrations/2026-10-12-aplicadores.sql)
-- ------------------------------------------------------------

create table if not exists public.aplicadores (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  numero_serie text,
  garantia_disparos integer check (garantia_disparos is null or garantia_disparos > 0),
  contador_base integer not null default 0 check (contador_base >= 0),
  contador_base_em date not null default public.hoje_local(),
  ativo boolean not null default true,
  created_at timestamptz not null default now()
);

comment on table public.aplicadores is
  'Aplicadores do HIPRO (a contagem de disparos é por aplicador). contador_base é a última leitura do contador, feita em contador_base_em. Escrito só por salvar_aplicador, montar_aplicador e registrar_leitura_aplicador.';

create table if not exists public.aplicador_montagens (
  id uuid primary key default gen_random_uuid(),
  aplicador_id uuid not null references public.aplicadores(id) on delete cascade,
  equipment_id uuid not null references public.equipments(id) on delete cascade,
  desde date not null,
  ate date,
  created_at timestamptz not null default now(),
  check (ate is null or ate >= desde)
);

comment on table public.aplicador_montagens is
  'Onde cada aplicador esteve montado. Intervalo [desde, ate): a locação do dia da troca conta para o aplicador que entrou. ate nulo = montado agora.';

create unique index if not exists aplicador_montagens_aplicador_aberta_idx
  on public.aplicador_montagens (aplicador_id) where ate is null;
create unique index if not exists aplicador_montagens_equipamento_aberta_idx
  on public.aplicador_montagens (equipment_id) where ate is null;

alter table public.aplicadores enable row level security;
alter table public.aplicador_montagens enable row level security;
drop policy if exists "aplicadores_select" on public.aplicadores;
create policy "aplicadores_select" on public.aplicadores
  for select using (has_module_permission('equipamentos') or has_module_permission('agenda'));
drop policy if exists "aplicador_montagens_select" on public.aplicador_montagens;
create policy "aplicador_montagens_select" on public.aplicador_montagens
  for select using (has_module_permission('equipamentos') or has_module_permission('agenda'));

create or replace view public.aplicadores_uso
with (security_invoker = true) as
select
  a.id,
  a.nome,
  a.numero_serie,
  a.garantia_disparos,
  a.contador_base,
  a.contador_base_em,
  a.ativo,
  m.equipment_id,
  m.desde as montado_desde,
  a.contador_base + coalesce((
    select sum(r.shots)
      from public.aplicador_montagens h
      join public.rentals_contabilizaveis r
        on r.equipment_id = h.equipment_id
       and r.event_date >= h.desde
       and (h.ate is null or r.event_date < h.ate)
     where h.aplicador_id = a.id
       and r.event_date > a.contador_base_em
       and not exists (
         select 1 from public.calendar_events ce
          where ce.rental_id = r.id and ce.is_mentoria
       )
  ), 0)::bigint as disparos
from public.aplicadores a
left join public.aplicador_montagens m on m.aplicador_id = a.id and m.ate is null;

comment on view public.aplicadores_uso is
  'Disparos estimados de cada aplicador: última leitura do contador + disparos das locações (fora mentoria) do HIPRO em que estava montado, depois da leitura.';

-- Cria (p_id nulo) ou altera um aplicador. Desativar tira da montagem.
create or replace function public.salvar_aplicador(
  p_id uuid,
  p_nome text,
  p_numero_serie text default null,
  p_garantia_disparos integer default null,
  p_ativo boolean default true,
  p_contador_inicial integer default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_nome text := nullif(trim(p_nome), '');
begin
  if not has_module_permission('equipamentos') then
    raise exception 'Sem permissão para mexer nos aplicadores.';
  end if;
  if v_nome is null then
    raise exception 'Dê um nome ao aplicador.';
  end if;
  if p_garantia_disparos is not null and p_garantia_disparos <= 0 then
    raise exception 'A garantia em disparos precisa ser maior que zero.';
  end if;
  if p_contador_inicial is not null and p_contador_inicial < 0 then
    raise exception 'O contador não pode ser negativo.';
  end if;

  if p_id is null then
    insert into aplicadores (nome, numero_serie, garantia_disparos, contador_base, contador_base_em, ativo)
    values (v_nome, nullif(trim(p_numero_serie), ''), p_garantia_disparos, coalesce(p_contador_inicial, 0), public.hoje_local(), coalesce(p_ativo, true))
    returning id into v_id;
    perform public.registrar_movimentacao(
      'criado', 'aplicadores', v_id, 'Aplicador ' || v_nome,
      jsonb_build_object('contador', coalesce(p_contador_inicial, 0), 'garantia', p_garantia_disparos)
    );
  else
    update aplicadores
       set nome = v_nome,
           numero_serie = nullif(trim(p_numero_serie), ''),
           garantia_disparos = p_garantia_disparos,
           ativo = coalesce(p_ativo, true)
     where id = p_id
     returning id into v_id;
    if v_id is null then
      raise exception 'Aplicador não encontrado.';
    end if;
    if not coalesce(p_ativo, true) then
      update aplicador_montagens set ate = greatest(desde, public.hoje_local())
       where aplicador_id = v_id and ate is null;
    end if;
    perform public.registrar_movimentacao(
      'editado', 'aplicadores', v_id, 'Aplicador ' || v_nome,
      jsonb_build_object('garantia', p_garantia_disparos, 'ativo', coalesce(p_ativo, true))
    );
  end if;
  return v_id;
end;
$$;

-- Monta o aplicador num HIPRO a partir de p_desde (o que estava lá vai
-- para a reserva). p_equipment_id nulo = tirar e guardar na reserva.
create or replace function public.montar_aplicador(
  p_aplicador_id uuid,
  p_equipment_id uuid,
  p_desde date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_desde date := coalesce(p_desde, public.hoje_local());
  v_ap record;
  v_eq_nome text;
  v_ultima date;
begin
  if not has_module_permission('equipamentos') then
    raise exception 'Sem permissão para mexer nos aplicadores.';
  end if;
  select id, nome, ativo into v_ap from aplicadores where id = p_aplicador_id;
  if v_ap.id is null then
    raise exception 'Aplicador não encontrado.';
  end if;
  if p_equipment_id is not null and not v_ap.ativo then
    raise exception 'Esse aplicador está desativado.';
  end if;
  if v_desde > public.hoje_local() then
    raise exception 'A troca não pode ser numa data futura.';
  end if;

  -- A data não pode voltar antes de uma montagem já registrada dos dois lados.
  select max(desde) into v_ultima from aplicador_montagens
   where aplicador_id = p_aplicador_id
      or (p_equipment_id is not null and equipment_id = p_equipment_id and ate is null);
  if v_ultima is not null and v_desde < v_ultima then
    raise exception 'Já existe uma troca registrada em %. Use uma data igual ou depois dela.', to_char(v_ultima, 'DD/MM/YYYY');
  end if;

  update aplicador_montagens set ate = v_desde
   where aplicador_id = p_aplicador_id and ate is null;

  if p_equipment_id is not null then
    select name into v_eq_nome from equipments where id = p_equipment_id;
    if v_eq_nome is null then
      raise exception 'Equipamento não encontrado.';
    end if;
    update aplicador_montagens set ate = v_desde
     where equipment_id = p_equipment_id and ate is null;
    -- Montagem que abriu e fechou no mesmo dia não conta nada: some.
    delete from aplicador_montagens where ate = desde;
    insert into aplicador_montagens (aplicador_id, equipment_id, desde)
    values (p_aplicador_id, p_equipment_id, v_desde);
  else
    delete from aplicador_montagens where ate = desde;
  end if;

  perform public.registrar_movimentacao(
    'editado', 'aplicadores', p_aplicador_id, 'Aplicador ' || v_ap.nome,
    jsonb_build_object('acao_detalhada',
      case when p_equipment_id is null then 'Guardado na reserva'
           else 'Montado no ' || v_eq_nome end || ' a partir de ' || to_char(v_desde, 'DD/MM/YYYY'))
  );
end;
$$;

-- Leitura do contador do aplicador: passa a ser a nova base.
create or replace function public.registrar_leitura_aplicador(
  p_aplicador_id uuid,
  p_contador integer,
  p_data date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_data date := coalesce(p_data, public.hoje_local());
  v_nome text;
begin
  if not has_module_permission('equipamentos') then
    raise exception 'Sem permissão para mexer nos aplicadores.';
  end if;
  if p_contador is null or p_contador < 0 then
    raise exception 'Informe o número do contador.';
  end if;
  if v_data > public.hoje_local() then
    raise exception 'A leitura não pode ser numa data futura.';
  end if;

  update aplicadores set contador_base = p_contador, contador_base_em = v_data
   where id = p_aplicador_id
   returning nome into v_nome;
  if v_nome is null then
    raise exception 'Aplicador não encontrado.';
  end if;

  perform public.registrar_movimentacao(
    'editado', 'aplicadores', p_aplicador_id, 'Aplicador ' || v_nome,
    jsonb_build_object('acao_detalhada', 'Contador lido: ' || p_contador || ' em ' || to_char(v_data, 'DD/MM/YYYY'))
  );
end;
$$;

revoke execute on function public.salvar_aplicador(uuid, text, text, integer, boolean, integer) from public, anon;
revoke execute on function public.montar_aplicador(uuid, uuid, date) from public, anon;
revoke execute on function public.registrar_leitura_aplicador(uuid, integer, date) from public, anon;
grant execute on function public.salvar_aplicador(uuid, text, text, integer, boolean, integer) to authenticated, service_role;
grant execute on function public.montar_aplicador(uuid, uuid, date) to authenticated, service_role;
grant execute on function public.registrar_leitura_aplicador(uuid, integer, date) to authenticated, service_role;

revoke all on public.aplicadores, public.aplicador_montagens, public.aplicadores_uso from anon;
grant select on public.aplicadores, public.aplicador_montagens, public.aplicadores_uso to authenticated, service_role;

-- Revisão anual do equipamento (é do HIPRO, não do aplicador).
alter table public.equipments add column if not exists ultima_revisao date;
comment on column public.equipments.ultima_revisao is
  'Data da última revisão anual. Próxima = esta data + 1 ano. Gravada só por registrar_revisao_equipamento.';

create or replace function public.registrar_revisao_equipamento(
  p_equipment_id uuid,
  p_data date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
begin
  if not has_module_permission('equipamentos') then
    raise exception 'Sem permissão para mexer nos equipamentos.';
  end if;
  if p_data is null then
    raise exception 'Informe a data da revisão.';
  end if;
  if p_data > public.hoje_local() then
    raise exception 'A revisão não pode ser numa data futura.';
  end if;

  update equipments set ultima_revisao = p_data where id = p_equipment_id returning name into v_nome;
  if v_nome is null then
    raise exception 'Equipamento não encontrado.';
  end if;

  perform public.registrar_movimentacao(
    'editado', 'equipments', p_equipment_id, 'Equipamento ' || v_nome,
    jsonb_build_object('acao_detalhada', 'Revisão anual feita em ' || to_char(p_data, 'DD/MM/YYYY')
      || '; próxima em ' || to_char(p_data + interval '1 year', 'DD/MM/YYYY'))
  );
end;
$$;

revoke execute on function public.registrar_revisao_equipamento(uuid, date) from public, anon;
grant execute on function public.registrar_revisao_equipamento(uuid, date) to authenticated, service_role;

-- ------------------------------------------------------------
-- FINANCEIRO PESSOAL E ACESSO SÓ DE VISUALIZAÇÃO (migrations/2026-10-13-financeiro-pessoal.sql)
-- Fica no fim de propósito: o gatilho trg_somente_leitura vai em toda tabela
-- que já existe. Tabela nova criada depois precisa receber o mesmo gatilho.
-- ------------------------------------------------------------

-- 1. ACESSO SÓ DE VISUALIZAÇÃO ---------------------------------------------

alter table public.profiles add column if not exists somente_leitura boolean not null default false;
comment on column public.profiles.somente_leitura is
  'Acesso só de visualização: vê o que as permissões liberam, mas nenhuma gravação passa (gatilho trg_somente_leitura em toda tabela).';

-- A trava de campos privilegiados passa a cobrir somente_leitura também.
create or replace function public.profiles_lock_privileged_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('configuracoes') then
    new.is_admin := old.is_admin;
    new.active := old.active;
    new.permissions := old.permissions;
    new.somente_leitura := old.somente_leitura;
  end if;
  return new;
end;
$$;

create or replace function public.eh_somente_leitura()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select somente_leitura from profiles where id = auth.uid()), false);
$$;

create or replace function public.bloquear_somente_leitura()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.eh_somente_leitura() then
    raise exception 'Acesso só de visualização: este usuário não pode alterar dados.';
  end if;
  return null;
end;
$$;

-- Em toda tabela do schema public (tabela nova precisa receber o mesmo gatilho).
do $sl$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('drop trigger if exists trg_somente_leitura on public.%I', t.tablename);
    execute format(
      'create trigger trg_somente_leitura before insert or update or delete on public.%I for each statement execute function public.bloquear_somente_leitura()',
      t.tablename);
  end loop;
end
$sl$;

-- Storage (comprovantes etc.): só existe no Supabase.
do $st$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  drop policy if exists "somente_leitura_nao_envia" on storage.objects;
  drop policy if exists "somente_leitura_nao_altera" on storage.objects;
  drop policy if exists "somente_leitura_nao_apaga" on storage.objects;
  create policy "somente_leitura_nao_envia" on storage.objects as restrictive for insert to authenticated
    with check (not public.eh_somente_leitura());
  create policy "somente_leitura_nao_altera" on storage.objects as restrictive for update to authenticated
    using (not public.eh_somente_leitura());
  create policy "somente_leitura_nao_apaga" on storage.objects as restrictive for delete to authenticated
    using (not public.eh_somente_leitura());
end
$st$;

-- Libera (ou religa) o acesso de visualização para um login que já existe.
create or replace function public.liberar_acesso_visualizacao(p_email text, p_nome text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_email text := lower(trim(p_email));
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador libera acessos.';
  end if;
  select id into v_id from auth.users where lower(email) = v_email;
  if v_id is null then
    raise exception 'Não achei um login com o e-mail %. Crie o login primeiro.', v_email;
  end if;
  if v_id = auth.uid() then
    raise exception 'Esse é o seu próprio login.';
  end if;
  if exists (select 1 from profiles where id = v_id and not somente_leitura and active) then
    raise exception 'Esse login já tem acesso completo. Não vou rebaixar por aqui.';
  end if;

  insert into profiles (id, name, email, is_admin, active, somente_leitura, permissions)
  values (
    v_id, coalesce(nullif(trim(p_nome), ''), v_email), v_email, false, true, true,
    '{"dashboard": true, "financeiro": true, "clientes": true, "agenda": true, "equipamentos": true,
      "relatorios": true, "exportacao": true, "configuracoes": false, "pessoal": true}'::jsonb
  )
  on conflict (id) do update
    set name = excluded.name, email = excluded.email, is_admin = false, active = true,
        somente_leitura = true, permissions = excluded.permissions;

  perform public.registrar_movimentacao(
    'editado', 'profiles', v_id, 'Usuário ' || v_email,
    jsonb_build_object('acao_detalhada', 'Acesso só de visualização liberado')
  );
  return v_id;
end;
$$;

create or replace function public.remover_acesso_visualizacao(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador remove acessos.';
  end if;
  update profiles set active = false where id = p_user_id and somente_leitura returning email into v_email;
  if v_email is null then
    raise exception 'Acesso de visualização não encontrado.';
  end if;
  perform public.registrar_movimentacao(
    'editado', 'profiles', p_user_id, 'Usuário ' || v_email,
    jsonb_build_object('acao_detalhada', 'Acesso só de visualização removido')
  );
end;
$$;

-- 2. FINANCEIRO PESSOAL ------------------------------------------------------

drop policy if exists "transactions_select_pessoal" on public.transactions;
drop policy if exists "transactions_insert_pessoal" on public.transactions;
drop policy if exists "transactions_update_pessoal" on public.transactions;
create policy "transactions_select_pessoal" on public.transactions for select
  using (scope = 'pessoal' and has_module_permission('pessoal'));
create policy "transactions_insert_pessoal" on public.transactions for insert
  with check (scope = 'pessoal' and has_module_permission('pessoal'));
create policy "transactions_update_pessoal" on public.transactions for update
  using (scope = 'pessoal' and has_module_permission('pessoal'))
  with check (scope = 'pessoal' and has_module_permission('pessoal'));

-- Limites pessoais estavam abertos para qualquer login.
drop policy if exists "limits_rw_pessoal" on public.expense_limits;
create policy "limits_rw_pessoal" on public.expense_limits for all
  using (scope = 'pessoal' and has_module_permission('pessoal'))
  with check (scope = 'pessoal' and has_module_permission('pessoal'));

insert into public.categories (name, type, scope, is_default)
select v.name, v.type::entry_type, 'pessoal', true
from (values
  ('Retirada da Harmonize', 'entrada'), ('Salário', 'entrada'), ('Saldo inicial', 'entrada'), ('Outros', 'entrada'),
  ('Moradia', 'saida'), ('Contas da casa', 'saida'), ('Mercado', 'saida'), ('Alimentação', 'saida'),
  ('Transporte', 'saida'), ('Saúde', 'saida'), ('Educação', 'saida'), ('Lazer', 'saida'),
  ('Compras', 'saida'), ('Gasto em atendimento', 'saida'), ('Outros', 'saida')
) as v(name, type)
where not exists (
  select 1 from public.categories c where c.scope = 'pessoal' and c.name = v.name and c.type = v.type::entry_type
);

-- 3 e 4. COLUNAS NOVAS EM TRANSACTIONS ---------------------------------------

alter table public.transactions add column if not exists vinculo_id uuid references public.transactions(id) on delete cascade;
alter table public.transactions add column if not exists conta_no_lucro boolean not null default false;
-- Lançamento feito pela tela passa a guardar quem lançou (o pessoal depende disso para editar).
alter table public.transactions alter column created_by set default auth.uid();
comment on column public.transactions.vinculo_id is
  'Lançamento de origem de um espelho automático (ex.: a entrada pessoal "Retirada da Harmonize" aponta para a saída "Retiradas" do caixa). Apagar a origem apaga o espelho.';
comment on column public.transactions.conta_no_lucro is
  'Despesa pessoal que é custo de um atendimento pago do bolso: entra no lucro da locação (rentals_lucro), mas o dinheiro saiu da conta pessoal.';

-- transactions_contabilizaveis usa select *: recriar para trazer as colunas novas.
create or replace view public.transactions_contabilizaveis
with (security_invoker = true) as
select t.*
from public.transactions t
where t.is_test = false
  and (
    t.client_id is null
    or not exists (
      select 1 from public.clients c
      where c.id = t.client_id and c.excluir_financeiro
    )
  )
  and (
    t.rental_id is null
    or exists (
      select 1
      from public.rentals r
      where r.id = t.rental_id
        and r.status <> 'cancelada'
    )
  );

-- Lucro da locação: despesa pessoal só conta quando é custo do atendimento.
create or replace view public.rentals_lucro
with (security_invoker = true) as
select
  r.id as rental_id,
  r.client_id,
  c.name as cliente,
  r.event_date,
  r.calculated_value,
  r.valor_deslocamento,
  coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) as total_pago,
  coalesce((select sum(t.amount) from transactions t
             where t.rental_id = r.id and t.type = 'saida' and (t.scope = 'harmonize' or t.conta_no_lucro)), 0) as total_despesas,
  r.calculated_value - coalesce((select sum(t.amount) from transactions t
             where t.rental_id = r.id and t.type = 'saida' and (t.scope = 'harmonize' or t.conta_no_lucro)), 0) as lucro_liquido
from rentals r
left join clients c on c.id = r.client_id
where r.status <> 'cancelada' and r.is_test = false;

-- Retirada do caixa vira entrada no pessoal.
create or replace function public.espelhar_retirada()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_eh_retirada boolean;
  v_cat_pessoal uuid;
  v_espelho uuid;
begin
  if new.scope <> 'harmonize' then
    return null;
  end if;
  select (c.name = 'Retiradas' and new.type = 'saida') into v_eh_retirada from categories c where c.id = new.category_id;
  v_eh_retirada := coalesce(v_eh_retirada, false);
  select id into v_espelho from transactions where vinculo_id = new.id limit 1;

  if v_eh_retirada and v_espelho is null then
    select id into v_cat_pessoal from categories where scope = 'pessoal' and type = 'entrada' and name = 'Retirada da Harmonize' limit 1;
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, created_by, is_test, vinculo_id)
    values ('entrada', v_cat_pessoal, 'Retirada da Harmonize' || coalesce(': ' || nullif(trim(new.description), ''), ''),
            new.amount, new.payment_method, new.date, 'pessoal', new.created_by, new.is_test, new.id);
  elsif v_eh_retirada then
    update transactions
       set amount = new.amount, date = new.date, payment_method = new.payment_method, is_test = new.is_test,
           description = 'Retirada da Harmonize' || coalesce(': ' || nullif(trim(new.description), ''), '')
     where id = v_espelho;
  elsif v_espelho is not null then
    delete from transactions where id = v_espelho;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_espelhar_retirada on public.transactions;
create trigger trg_espelhar_retirada
  after insert or update of amount, date, payment_method, category_id, type, description, is_test on public.transactions
  for each row execute function public.espelhar_retirada();

-- Despesa da reserva: p_pessoal = null (caixa da Harmonize), 'custo' (custo do
-- atendimento pago do bolso) ou 'meu' (gasto pessoal durante o atendimento).
drop function if exists public.registrar_despesa_reserva(uuid, uuid, numeric, payment_method_type, date, text, text);
create or replace function public.registrar_despesa_reserva(
  p_event_id uuid,
  p_category_id uuid,
  p_amount numeric,
  p_payment_method payment_method_type,
  p_date date default public.hoje_local(),
  p_description text default null,
  p_notes text default null,
  p_pessoal text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_rental_id uuid;
  v_status event_status_type;
  v_achou boolean;
  v_transaction_id uuid;
  v_scope scope_type := 'harmonize';
begin
  if p_pessoal is not null and p_pessoal not in ('custo', 'meu') then
    raise exception 'Tipo de despesa pessoal inválido.';
  end if;
  if p_pessoal is null and not has_module_permission('financeiro') then
    raise exception 'Sem permissão para lançar despesas.';
  end if;
  if p_pessoal is not null then
    if not has_module_permission('pessoal') then
      raise exception 'Sem permissão para lançar no financeiro pessoal.';
    end if;
    v_scope := 'pessoal';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'O valor da despesa precisa ser maior que zero.';
  end if;

  select true, client_id, rental_id, status
    into v_achou, v_client_id, v_rental_id, v_status
    from calendar_events where id = p_event_id;
  if v_achou is not true then
    raise exception 'Reserva não encontrada.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Esta reserva está cancelada. Reative-a antes de lançar despesa.';
  end if;

  insert into transactions (
    type, category_id, description, amount, payment_method, date, scope,
    client_id, rental_id, calendar_event_id, notes, created_by, conta_no_lucro
  )
  values (
    'saida', p_category_id, coalesce(nullif(trim(p_description), ''), 'Despesa da reserva'),
    p_amount, p_payment_method, p_date, v_scope, v_client_id, v_rental_id, p_event_id, p_notes, auth.uid(),
    coalesce(p_pessoal = 'custo', false)
  )
  returning id into v_transaction_id;

  perform public.registrar_movimentacao(
    'criado', 'transactions', v_transaction_id,
    public.descrever_registro('transactions', v_transaction_id),
    jsonb_build_object('acao_detalhada',
      case p_pessoal when 'custo' then 'despesa da reserva paga com dinheiro pessoal'
                     when 'meu' then 'gasto pessoal durante o atendimento'
                     else 'despesa lançada na reserva' end,
      'calendar_event_id', p_event_id)
  );

  return v_transaction_id;
end;
$$;

-- Contas fixas pessoais saem do quadro da Harmonize (ficam no pessoal pelo tipo).
-- Nada a mudar no banco: settings.despesas_fixas já guarda o tipo.

revoke execute on function public.eh_somente_leitura() from public, anon;
revoke execute on function public.bloquear_somente_leitura() from public, anon;
revoke execute on function public.liberar_acesso_visualizacao(text, text) from public, anon;
revoke execute on function public.remover_acesso_visualizacao(uuid) from public, anon;
revoke execute on function public.espelhar_retirada() from public, anon;
revoke execute on function public.registrar_despesa_reserva(uuid, uuid, numeric, payment_method_type, date, text, text, text) from public, anon;
grant execute on function public.eh_somente_leitura() to authenticated, service_role;
grant execute on function public.liberar_acesso_visualizacao(text, text) to authenticated, service_role;
grant execute on function public.remover_acesso_visualizacao(uuid) to authenticated, service_role;
grant execute on function public.registrar_despesa_reserva(uuid, uuid, numeric, payment_method_type, date, text, text, text) to authenticated, service_role;

-- ------------------------------------------------------------
-- CARTÃO DE CRÉDITO E FATURA (migrations/2026-10-13-cartoes.sql)
-- ------------------------------------------------------------

create table if not exists public.cartoes (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  scope scope_type not null,
  dia_fechamento smallint not null check (dia_fechamento between 1 and 31),
  dia_vencimento smallint not null check (dia_vencimento between 1 and 31),
  limite numeric(12,2) check (limite is null or limite > 0),
  ativo boolean not null default true,
  created_at timestamptz not null default now()
);

comment on table public.cartoes is
  'Cartões de crédito. Cada um é da Harmonize ou pessoal (scope). Escrito só por salvar_cartao.';

alter table public.cartoes enable row level security;
drop policy if exists "cartoes_select" on public.cartoes;
create policy "cartoes_select" on public.cartoes for select
  using ((scope = 'harmonize' and has_module_permission('financeiro')) or (scope = 'pessoal' and has_module_permission('pessoal')));

drop trigger if exists trg_somente_leitura on public.cartoes;
create trigger trg_somente_leitura before insert or update or delete on public.cartoes
  for each statement execute function public.bloquear_somente_leitura();

alter table public.transactions add column if not exists cartao_id uuid references public.cartoes(id);
alter table public.transactions add column if not exists cartao_mov text check (cartao_mov in ('compra', 'pagamento'));
alter table public.transactions add column if not exists fatura_ref text check (fatura_ref ~ '^\d{4}-\d{2}$');
alter table public.transactions add column if not exists parcela_num smallint;
alter table public.transactions add column if not exists parcelas_total smallint;
alter table public.transactions add column if not exists compra_grupo uuid;
comment on column public.transactions.cartao_mov is
  'compra = gasto no cartão (conta no resultado, não tira dinheiro da conta); pagamento = pagamento da fatura (tira dinheiro, fora do resultado).';
comment on column public.transactions.fatura_ref is 'Fatura do cartão, pelo mês do vencimento (AAAA-MM).';

create index if not exists transactions_cartao_fatura_idx on public.transactions (cartao_id, fatura_ref) where cartao_id is not null;

-- transactions_contabilizaveis usa select *: recriar para trazer as colunas novas.
create or replace view public.transactions_contabilizaveis
with (security_invoker = true) as
select t.*
from public.transactions t
where t.is_test = false
  and (
    t.client_id is null
    or not exists (
      select 1 from public.clients c
      where c.id = t.client_id and c.excluir_financeiro
    )
  )
  and (
    t.rental_id is null
    or exists (
      select 1
      from public.rentals r
      where r.id = t.rental_id
        and r.status <> 'cancelada'
    )
  );

insert into public.categories (name, type, scope, is_default)
select 'Pagamento de fatura', 'saida', s.scope::scope_type, true
from (values ('harmonize'), ('pessoal')) as s(scope)
where not exists (
  select 1 from public.categories c where c.name = 'Pagamento de fatura' and c.scope = s.scope::scope_type and c.type = 'saida'
);

-- Dia do mês limitado ao último dia daquele mês (fechamento dia 31 em fevereiro = dia 28/29).
create or replace function public.dia_no_mes(p_ano int, p_mes int, p_dia int)
returns date
language sql
immutable
set search_path = public
as $$
  select make_date(p_ano, p_mes, least(p_dia, extract(day from (make_date(p_ano, p_mes, 1) + interval '1 month - 1 day'))::int));
$$;

-- Fatura (mês do vencimento, 'AAAA-MM') em que cai uma compra feita em p_data.
create or replace function public.fatura_da_compra(p_data date, p_fechamento int, p_vencimento int)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_fecha date := public.dia_no_mes(extract(year from p_data)::int, extract(month from p_data)::int, p_fechamento);
  v_mes_fecha date;
begin
  -- Compra depois do fechamento entra na fatura que fecha no mês seguinte.
  v_mes_fecha := date_trunc('month', p_data)::date + case when p_data > v_fecha then interval '1 month' else interval '0' end;
  -- Vencimento depois do fechamento no mesmo mês; senão, no mês seguinte.
  if p_vencimento <= p_fechamento then
    v_mes_fecha := v_mes_fecha + interval '1 month';
  end if;
  return to_char(v_mes_fecha, 'YYYY-MM');
end;
$$;

create or replace function public.salvar_cartao(
  p_id uuid,
  p_nome text,
  p_scope scope_type,
  p_dia_fechamento int,
  p_dia_vencimento int,
  p_limite numeric default null,
  p_ativo boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if (p_scope = 'harmonize' and not has_module_permission('financeiro'))
     or (p_scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para mexer nos cartões.';
  end if;
  if nullif(trim(p_nome), '') is null then
    raise exception 'Dê um nome ao cartão.';
  end if;
  if p_dia_fechamento not between 1 and 31 or p_dia_vencimento not between 1 and 31 then
    raise exception 'Dia de fechamento e de vencimento vão de 1 a 31.';
  end if;

  if p_id is null then
    insert into cartoes (nome, scope, dia_fechamento, dia_vencimento, limite, ativo)
    values (trim(p_nome), p_scope, p_dia_fechamento, p_dia_vencimento, p_limite, coalesce(p_ativo, true))
    returning id into v_id;
    perform public.registrar_movimentacao('criado', 'cartoes', v_id, 'Cartão ' || trim(p_nome), '{}'::jsonb);
  else
    update cartoes
       set nome = trim(p_nome), dia_fechamento = p_dia_fechamento, dia_vencimento = p_dia_vencimento,
           limite = p_limite, ativo = coalesce(p_ativo, true)
     where id = p_id
     returning id into v_id;
    if v_id is null then
      raise exception 'Cartão não encontrado.';
    end if;
    perform public.registrar_movimentacao('editado', 'cartoes', v_id, 'Cartão ' || trim(p_nome), '{}'::jsonb);
  end if;
  return v_id;
end;
$$;

-- Compra no cartão: uma saída por parcela, cada uma no mês dela.
create or replace function public.registrar_compra_cartao(
  p_cartao_id uuid,
  p_category_id uuid,
  p_valor_total numeric,
  p_parcelas int,
  p_data date,
  p_descricao text,
  p_client_id uuid default null,
  p_rental_id uuid default null,
  p_calendar_event_id uuid default null,
  p_conta_no_lucro boolean default false,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cartao record;
  v_grupo uuid := gen_random_uuid();
  v_parcela numeric;
  v_ultima numeric;
  v_data date;
  v_desc text := coalesce(nullif(trim(p_descricao), ''), 'Compra no cartão');
  i int;
begin
  select * into v_cartao from cartoes where id = p_cartao_id;
  if v_cartao.id is null then
    raise exception 'Cartão não encontrado.';
  end if;
  if (v_cartao.scope = 'harmonize' and not has_module_permission('financeiro'))
     or (v_cartao.scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para lançar neste cartão.';
  end if;
  if p_valor_total is null or p_valor_total <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;
  if p_parcelas is null or p_parcelas < 1 or p_parcelas > 48 then
    raise exception 'Parcelas de 1 a 48.';
  end if;

  v_parcela := round(p_valor_total / p_parcelas, 2);
  v_ultima := p_valor_total - v_parcela * (p_parcelas - 1);

  for i in 1..p_parcelas loop
    v_data := (p_data + make_interval(months => i - 1))::date;
    insert into transactions (
      type, category_id, description, amount, payment_method, date, scope, client_id, rental_id,
      calendar_event_id, notes, created_by, conta_no_lucro,
      cartao_id, cartao_mov, fatura_ref, parcela_num, parcelas_total, compra_grupo
    ) values (
      'saida', p_category_id,
      v_desc || case when p_parcelas > 1 then ' (' || i || '/' || p_parcelas || ')' else '' end,
      case when i = p_parcelas then v_ultima else v_parcela end,
      'credito', v_data, v_cartao.scope, p_client_id,
      -- Todas as parcelas ficam presas à locação/reserva: o custo dela é o valor cheio.
      p_rental_id, p_calendar_event_id,
      p_notes, auth.uid(), coalesce(p_conta_no_lucro, false) and v_cartao.scope = 'pessoal',
      p_cartao_id, 'compra', public.fatura_da_compra(v_data, v_cartao.dia_fechamento, v_cartao.dia_vencimento),
      case when p_parcelas > 1 then i end, case when p_parcelas > 1 then p_parcelas end, v_grupo
    );
  end loop;

  perform public.registrar_movimentacao(
    'criado', 'cartoes', p_cartao_id, 'Compra no cartão ' || v_cartao.nome,
    jsonb_build_object('descricao', v_desc, 'valor', p_valor_total, 'parcelas', p_parcelas)
  );
  return v_grupo;
end;
$$;

-- Pagamento da fatura: tira o dinheiro da conta, fora do resultado.
create or replace function public.pagar_fatura_cartao(
  p_cartao_id uuid,
  p_fatura_ref text,
  p_valor numeric,
  p_data date default public.hoje_local(),
  p_forma payment_method_type default 'pix'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cartao record;
  v_cat uuid;
  v_id uuid;
begin
  select * into v_cartao from cartoes where id = p_cartao_id;
  if v_cartao.id is null then
    raise exception 'Cartão não encontrado.';
  end if;
  if (v_cartao.scope = 'harmonize' and not has_module_permission('financeiro'))
     or (v_cartao.scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para pagar esta fatura.';
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;
  if p_fatura_ref !~ '^\d{4}-\d{2}$' then
    raise exception 'Fatura inválida.';
  end if;
  select id into v_cat from categories where name = 'Pagamento de fatura' and scope = v_cartao.scope and type = 'saida' limit 1;

  insert into transactions (type, category_id, description, amount, payment_method, date, scope, created_by, cartao_id, cartao_mov, fatura_ref)
  values ('saida', v_cat, 'Fatura ' || v_cartao.nome || ' ' || substr(p_fatura_ref, 6, 2) || '/' || substr(p_fatura_ref, 1, 4),
          p_valor, p_forma, p_data, v_cartao.scope, auth.uid(), p_cartao_id, 'pagamento', p_fatura_ref)
  returning id into v_id;

  perform public.registrar_movimentacao(
    'pago', 'cartoes', p_cartao_id, 'Fatura ' || v_cartao.nome || ' ' || p_fatura_ref,
    jsonb_build_object('valor', p_valor)
  );
  return v_id;
end;
$$;

-- Apaga uma compra inteira (todas as parcelas).
create or replace function public.excluir_compra_cartao(p_compra_grupo uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope scope_type;
  v_desc text;
begin
  select scope, description into v_scope, v_desc from transactions where compra_grupo = p_compra_grupo and cartao_mov = 'compra' limit 1;
  if v_scope is null then
    raise exception 'Compra não encontrada.';
  end if;
  if (v_scope = 'harmonize' and not has_module_permission('financeiro'))
     or (v_scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para apagar esta compra.';
  end if;
  delete from transactions where compra_grupo = p_compra_grupo and cartao_mov = 'compra';
  perform public.registrar_movimentacao('excluido', 'transactions', null, 'Compra no cartão: ' || v_desc, '{}'::jsonb);
end;
$$;

-- Faturas: compras, pagamentos e datas de cada uma.
create or replace view public.faturas_cartao
with (security_invoker = true) as
with refs as (
  select distinct cartao_id, fatura_ref from public.transactions
  where cartao_id is not null and fatura_ref is not null and is_test = false
)
select
  c.id as cartao_id,
  c.nome,
  c.scope,
  r.fatura_ref,
  public.dia_no_mes(split_part(r.fatura_ref, '-', 1)::int, split_part(r.fatura_ref, '-', 2)::int, c.dia_vencimento) as vencimento,
  case when c.dia_vencimento > c.dia_fechamento
       then public.dia_no_mes(split_part(r.fatura_ref, '-', 1)::int, split_part(r.fatura_ref, '-', 2)::int, c.dia_fechamento)
       else public.dia_no_mes(extract(year from (to_date(r.fatura_ref, 'YYYY-MM') - interval '1 month'))::int,
                              extract(month from (to_date(r.fatura_ref, 'YYYY-MM') - interval '1 month'))::int, c.dia_fechamento)
  end as fechamento,
  coalesce((select sum(t.amount) from public.transactions t
             where t.cartao_id = c.id and t.fatura_ref = r.fatura_ref and t.cartao_mov = 'compra' and t.is_test = false), 0) as total_compras,
  coalesce((select sum(t.amount) from public.transactions t
             where t.cartao_id = c.id and t.fatura_ref = r.fatura_ref and t.cartao_mov = 'pagamento' and t.is_test = false), 0) as total_pago
from refs r
join public.cartoes c on c.id = r.cartao_id;

comment on view public.faturas_cartao is
  'Uma linha por cartão e fatura (mês do vencimento): compras, pago, fechamento e vencimento.';

revoke execute on function public.dia_no_mes(int, int, int) from public, anon;
revoke execute on function public.fatura_da_compra(date, int, int) from public, anon;
revoke execute on function public.salvar_cartao(uuid, text, scope_type, int, int, numeric, boolean) from public, anon;
revoke execute on function public.registrar_compra_cartao(uuid, uuid, numeric, int, date, text, uuid, uuid, uuid, boolean, text) from public, anon;
revoke execute on function public.pagar_fatura_cartao(uuid, text, numeric, date, payment_method_type) from public, anon;
revoke execute on function public.excluir_compra_cartao(uuid) from public, anon;
grant execute on function public.dia_no_mes(int, int, int) to authenticated, service_role;
grant execute on function public.fatura_da_compra(date, int, int) to authenticated, service_role;
grant execute on function public.salvar_cartao(uuid, text, scope_type, int, int, numeric, boolean) to authenticated, service_role;
grant execute on function public.registrar_compra_cartao(uuid, uuid, numeric, int, date, text, uuid, uuid, uuid, boolean, text) to authenticated, service_role;
grant execute on function public.pagar_fatura_cartao(uuid, text, numeric, date, payment_method_type) to authenticated, service_role;
grant execute on function public.excluir_compra_cartao(uuid) to authenticated, service_role;

revoke all on public.cartoes, public.faturas_cartao from anon;
grant select on public.cartoes, public.faturas_cartao to authenticated, service_role;

-- ------------------------------------------------------------
-- EDITAR EMPRÉSTIMO E "SÓ A PENDÊNCIA" (migrations/2026-10-13-editar-emprestimo.sql)
-- ------------------------------------------------------------

create or replace function public.editar_emprestimo(
  p_id uuid,
  p_devedor text,
  p_valor numeric,
  p_forma payment_method_type,
  p_data date,
  p_descricao text default null,
  p_sem_caixa boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes emprestimos%rowtype;
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
  v_saldo numeric;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;
  select * into v_antes from emprestimos where id = p_id;
  if not found then
    raise exception 'Lançamento de empréstimo não encontrado.';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;
  if p_data is null then
    raise exception 'Informe a data.';
  end if;

  update emprestimos
     set devedor = v_devedor, valor = p_valor, data = p_data, descricao = nullif(trim(p_descricao), '')
   where id = p_id;

  -- Nenhum devedor pode ficar devolvendo mais do que pegou.
  select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0) into v_saldo
    from emprestimos where devedor = v_devedor;
  if round(v_saldo, 2) < 0 then
    raise exception 'Com essa mudança, % teria devolvido mais do que pegou emprestado.', v_devedor;
  end if;
  if v_antes.devedor <> v_devedor then
    select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0) into v_saldo
      from emprestimos where devedor = v_antes.devedor;
    if round(v_saldo, 2) < 0 then
      raise exception 'Com essa mudança, % teria devolvido mais do que pegou emprestado.', v_antes.devedor;
    end if;
  end if;

  -- Só a pendência: tira o lançamento do caixa.
  if coalesce(p_sem_caixa, false) and v_antes.transaction_id is not null then
    update emprestimos set transaction_id = null where id = p_id;
    delete from transactions where id = v_antes.transaction_id;
    v_antes.transaction_id := null;
  end if;
  -- Voltou a mexer no caixa: cria o lançamento.
  if p_sem_caixa is false and v_antes.transaction_id is null then
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
    values (
      case when v_antes.tipo = 'concedido' then 'saida' else 'entrada' end::entry_type,
      (select id from categories where scope = 'harmonize'
          and name = case when v_antes.tipo = 'concedido' then 'Empréstimo concedido' else 'Devolução de empréstimo' end limit 1),
      case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor,
      p_valor, p_forma, p_data, 'harmonize', nullif(trim(p_descricao), ''), auth.uid()
    )
    returning id into v_antes.transaction_id;
    update emprestimos set transaction_id = v_antes.transaction_id where id = p_id;
  elsif v_antes.transaction_id is not null then
    update transactions
       set amount = p_valor, date = p_data, payment_method = p_forma, notes = nullif(trim(p_descricao), ''),
           description = case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor
     where id = v_antes.transaction_id;
  end if;

  perform public.registrar_movimentacao(
    'editado', 'emprestimos', p_id,
    case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_devedor
      || ' (' || public.formatar_reais(p_valor) || ')',
    jsonb_build_object('antes', jsonb_build_object('devedor', v_antes.devedor, 'valor', v_antes.valor, 'data', v_antes.data),
                       'depois', jsonb_build_object('devedor', v_devedor, 'valor', round(p_valor, 2), 'data', p_data))
  );
end;
$$;

revoke execute on function public.editar_emprestimo(uuid, text, numeric, payment_method_type, date, text, boolean) from public, anon;
grant execute on function public.editar_emprestimo(uuid, text, numeric, payment_method_type, date, text, boolean) to authenticated, service_role;

-- Registrar empréstimo com a opção "só a pendência" (sem lançamento no caixa).
drop function if exists public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text);
create or replace function public.registrar_emprestimo(
  p_devedor text,
  p_tipo text,
  p_valor numeric,
  p_forma payment_method_type,
  p_data date default public.hoje_local(),
  p_descricao text default null,
  p_sem_caixa boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
  v_categoria uuid;
  v_transacao uuid;
  v_id uuid;
  v_saldo numeric;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para lançar empréstimos.';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  if p_tipo not in ('concedido', 'devolucao') then
    raise exception 'Tipo inválido.';
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;

  if p_tipo = 'devolucao' then
    select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0)
      into v_saldo
      from emprestimos where devedor = v_devedor;
    if round(p_valor, 2) > round(v_saldo, 2) then
      raise exception 'A devolução (%) é maior que o saldo devido por % (%).',
        public.formatar_reais(p_valor), v_devedor, public.formatar_reais(v_saldo);
    end if;
  end if;

  select id into v_categoria
    from categories
   where scope = 'harmonize'
     and name = case when p_tipo = 'concedido' then 'Empréstimo concedido' else 'Devolução de empréstimo' end
   limit 1;

  -- Só a pendência: empréstimo antigo, registra quem deve sem mexer no caixa.
  if not coalesce(p_sem_caixa, false) then
  insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
  values (
    case when p_tipo = 'concedido' then 'saida' else 'entrada' end::entry_type,
    v_categoria,
    case when p_tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor,
    p_valor, p_forma, coalesce(p_data, hoje_local()), 'harmonize', nullif(trim(p_descricao), ''), auth.uid()
  )
  returning id into v_transacao;
  end if;

  insert into emprestimos (devedor, tipo, valor, data, descricao, transaction_id, created_by)
  values (v_devedor, p_tipo, p_valor, coalesce(p_data, hoje_local()), nullif(trim(p_descricao), ''), v_transacao, auth.uid())
  returning id into v_id;

  perform public.registrar_movimentacao(
    'criado', 'emprestimos', v_id,
    case when p_tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_devedor
      || ' (' || public.formatar_reais(p_valor) || ')',
    jsonb_build_object('tipo', p_tipo, 'valor', round(p_valor, 2), 'devedor', v_devedor)
  );

  return v_id;
end;
$$;

revoke execute on function public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text, boolean) from public, anon;
grant execute on function public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text, boolean) to authenticated, service_role;

-- ============================================================
-- Endurecimento de segurança (migrations/2026-10-14-endurecer-seguranca.sql):
-- gatilhos sem EXECUTE para quem está logado, disponibilidade_publica fechada,
-- search_path fixo e nenhum acesso de anon às tabelas.
-- ============================================================
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as assinatura
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.assinatura);
  end loop;
end $$;

revoke execute on function public.disponibilidade_publica(date, date) from public, anon, authenticated;

do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as assinatura
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('formatar_reais', 'keep_client_forever', 'set_became_client_at', 'hoje_local', 'trg_rentals_marca_reagendamento')
  loop
    execute format('alter function %s set search_path = public', r.assinatura);
  end loop;
end $$;

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;


-- ------------------------------------------------------------
-- ASSISTENTE (IA), migration 2026-10-14-assistente.sql
-- ------------------------------------------------------------
create table if not exists public.assistente_memoria (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  client_id uuid references public.clients(id) on delete cascade,
  texto text not null check (length(trim(texto)) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists assistente_memoria_user_idx on public.assistente_memoria (user_id, created_at);
create index if not exists assistente_memoria_cliente_idx on public.assistente_memoria (client_id) where client_id is not null;
alter table public.assistente_memoria enable row level security;
create policy "assistente_memoria_select" on public.assistente_memoria for select using (user_id = auth.uid());
create policy "assistente_memoria_insert" on public.assistente_memoria for insert with check (user_id = auth.uid());
create policy "assistente_memoria_delete" on public.assistente_memoria for delete using (user_id = auth.uid());
grant select, insert, delete on public.assistente_memoria to authenticated;

create table if not exists public.assistente_conversas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  client_id uuid references public.clients(id) on delete set null,
  titulo text not null default 'Conversa',
  mensagens jsonb not null default '[]'::jsonb check (jsonb_typeof(mensagens) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists assistente_conversas_user_idx on public.assistente_conversas (user_id, updated_at desc);
create index if not exists assistente_conversas_cliente_idx on public.assistente_conversas (client_id, updated_at desc) where client_id is not null;
alter table public.assistente_conversas enable row level security;
create policy "assistente_conversas_select" on public.assistente_conversas for select using (user_id = auth.uid());
create policy "assistente_conversas_insert" on public.assistente_conversas for insert with check (user_id = auth.uid());
create policy "assistente_conversas_update" on public.assistente_conversas for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "assistente_conversas_delete" on public.assistente_conversas for delete using (user_id = auth.uid());
grant select, insert, update, delete on public.assistente_conversas to authenticated;

create table if not exists public.assistente_uso (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  conversa_id uuid references public.assistente_conversas(id) on delete set null,
  modelo text not null,
  tokens_entrada integer not null default 0,
  tokens_saida integer not null default 0,
  tokens_cache_leitura integer not null default 0,
  tokens_cache_escrita integer not null default 0,
  custo_usd numeric(10,5) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists assistente_uso_user_idx on public.assistente_uso (user_id, created_at);
alter table public.assistente_uso enable row level security;
create policy "assistente_uso_select" on public.assistente_uso for select using (user_id = auth.uid() or has_module_permission('configuracoes'));
create policy "assistente_uso_insert" on public.assistente_uso for insert with check (user_id = auth.uid());
grant select, insert on public.assistente_uso to authenticated;

create trigger trg_somente_leitura before insert or update or delete on public.assistente_memoria for each statement execute function public.bloquear_somente_leitura();
create trigger trg_somente_leitura before insert or update or delete on public.assistente_conversas for each statement execute function public.bloquear_somente_leitura();
create trigger trg_somente_leitura before insert or update or delete on public.assistente_uso for each statement execute function public.bloquear_somente_leitura();

-- Consulta da IA. security invoker: roda com o login de quem pergunta, então
-- a RLS de cada tabela vale (Pessoal só para quem tem a permissão etc.).
-- Três travas contra gravação: só aceita um SELECT/WITH sem ";", a consulta
-- vai dentro de uma subconsulta (onde INSERT/UPDATE/DELETE não entram) e a
-- transação vira somente leitura antes de rodar.
create or replace function public.assistente_consultar(p_sql text, p_limite integer default 200)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_sql text := btrim(regexp_replace(coalesce(p_sql, ''), ';\s*$', ''));
  v_limite integer := least(greatest(coalesce(p_limite, 200), 1), 5000);
  v_res jsonb;
begin
  if not exists (
    select 1 from profiles where id = auth.uid() and active and not somente_leitura
  ) then
    raise exception 'Sem acesso ao assistente.';
  end if;
  if v_sql !~* '^(select|with)\s' then
    raise exception 'Só consultas SELECT.';
  end if;
  if position(';' in v_sql) > 0 then
    raise exception 'Uma consulta por vez, sem ";".';
  end if;
  if v_sql ~* '(\mvault\M|\mauth\s*\.|\mpg_|\mset_config\M|\mdblink|\mlo_|\mcurrent_setting\M|push_inscricoes|webauthn|alertas_segredos|\mcopy\M)' then
    raise exception 'Essa consulta usa algo que o assistente não pode ler.';
  end if;

  perform set_config('transaction_read_only', 'on', true);

  execute format(
    'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) q limit %s) t',
    v_sql, v_limite + 1
  ) into v_res;
  return v_res;
end;
$$;

revoke execute on function public.assistente_consultar(text, integer) from public, anon;
grant execute on function public.assistente_consultar(text, integer) to authenticated, service_role;

comment on function public.assistente_consultar(text, integer) is
  'Consulta só leitura da IA do Harmonize (Edge Function assistente). Roda com o login de quem pergunta (RLS vale), aceita só um SELECT/WITH, dentro de subconsulta e em transação somente leitura. Devolve até p_limite + 1 linhas em JSON (padrão 200, máximo 5000, para planilhas).';


-- ------------------------------------------------------------
-- CADASTROS DO FORMULÁRIO, migration 2026-10-14-cadastros-formulario.sql
-- ------------------------------------------------------------
create table if not exists public.cadastros_recebidos (
  id uuid primary key default gen_random_uuid(),
  chave text not null unique,               -- evita a mesma resposta duas vezes
  respondido_em timestamptz,                -- carimbo de data/hora do formulário
  recebido_em timestamptz not null default now(),
  nome text,
  profissao text,
  whatsapp text,
  email text,
  empresa text,
  estabelecimento text,
  cidade_estado text,
  dados jsonb not null default '{}'::jsonb, -- a linha inteira, como veio
  status text not null default 'pendente' check (status in ('pendente', 'importado', 'descartado')),
  client_id uuid references public.clients(id) on delete set null,
  resolvido_em timestamptz,
  resolvido_por uuid references public.profiles(id) on delete set null
);
create index if not exists cadastros_recebidos_status_idx on public.cadastros_recebidos (status, respondido_em);
alter table public.cadastros_recebidos enable row level security;
create policy "cadastros_recebidos_select" on public.cadastros_recebidos for select using (has_module_permission('clientes'));
grant select on public.cadastros_recebidos to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.cadastros_recebidos for each statement execute function public.bloquear_somente_leitura();

comment on table public.cadastros_recebidos is
  'Respostas do formulário de cadastro (Google Forms) esperando o dono revisar. Entram pela Edge Function cadastro-formulario; viram lead ou atualizam cliente só por confirmar_cadastro_recebido.';

-- Confirma: cria lead (p_client_id nulo) ou atualiza o cliente escolhido com os
-- campos que vierem em p_campos (name, treatment, display_name, whatsapp, email,
-- clinic_name, city, state; notes_add é acrescentado às observações).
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

create or replace function public.descartar_cadastro_recebido(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para cadastrar clientes.';
  end if;
  update cadastros_recebidos
     set status = 'descartado', resolvido_em = now(), resolvido_por = auth.uid()
   where id = p_id and status = 'pendente';
  if not found then raise exception 'Cadastro não encontrado ou já resolvido.'; end if;
end;
$$;

-- Segredo do Apps Script. plpgsql para o corpo só ser conferido na hora de
-- rodar (o schema.sql também carrega num Postgres sem o cofre).
create or replace function public.formulario_segredo()
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  return (select decrypted_secret from vault.decrypted_secrets where name = 'formulario_cadastro_segredo');
end;
$$;

revoke execute on function public.confirmar_cadastro_recebido(uuid, uuid, jsonb) from public, anon;
grant execute on function public.confirmar_cadastro_recebido(uuid, uuid, jsonb) to authenticated, service_role;
revoke execute on function public.descartar_cadastro_recebido(uuid) from public, anon;
grant execute on function public.descartar_cadastro_recebido(uuid) to authenticated, service_role;
revoke execute on function public.formulario_segredo() from public, anon, authenticated;
grant execute on function public.formulario_segredo() to service_role;

-- Cria o segredo no cofre (só no Supabase; num Postgres comum não faz nada).
do $segredo$
begin
  if exists (select 1 from pg_namespace where nspname = 'vault') then
    execute $q$
      select vault.create_secret(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'formulario_cadastro_segredo',
        'Senha que o Apps Script do formulário de cadastro manda para a Edge Function cadastro-formulario.')
       where not exists (select 1 from vault.secrets where name = 'formulario_cadastro_segredo')
    $q$;
  end if;
end;
$segredo$;


-- ------------------------------------------------------------
-- ENVIOS DA AGENDA, migration 2026-10-14-envios-agenda.sql
-- ------------------------------------------------------------
create table if not exists public.agenda_envios (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  enviado_em timestamptz not null default now(),
  mensagem text not null,
  periodo_inicio date,
  periodo_fim date,
  created_by uuid references public.profiles(id) on delete set null default auth.uid()
);
create index if not exists agenda_envios_cliente_idx on public.agenda_envios (client_id, enviado_em desc);
alter table public.agenda_envios enable row level security;
create policy "agenda_envios_select" on public.agenda_envios for select using (has_module_permission('clientes'));
grant select on public.agenda_envios to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.agenda_envios for each statement execute function public.bloquear_somente_leitura();

comment on table public.agenda_envios is
  'Agenda (imagem de datas livres + mensagem) enviada a cada cliente. Evita repetir envio na quinzena e repetir texto. Escrito só por registrar_envio_agenda.';

create or replace function public.registrar_envio_agenda(p_client_id uuid, p_mensagem text, p_inicio date, p_fim date)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_nome text;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para registrar envios.';
  end if;
  if nullif(btrim(p_mensagem), '') is null then
    raise exception 'Mensagem vazia.';
  end if;
  select name into v_nome from clients where id = p_client_id;
  if v_nome is null then raise exception 'Cliente não encontrada.'; end if;

  insert into agenda_envios (client_id, mensagem, periodo_inicio, periodo_fim)
  values (p_client_id, left(btrim(p_mensagem), 2000), p_inicio, p_fim)
  returning id into v_id;

  perform registrar_movimentacao('criado', 'envio_agenda', v_id,
    'Agenda enviada para ' || v_nome, jsonb_build_object('client_id', p_client_id, 'inicio', p_inicio, 'fim', p_fim));
  return v_id;
end;
$$;

revoke execute on function public.registrar_envio_agenda(uuid, text, date, date) from public, anon;
grant execute on function public.registrar_envio_agenda(uuid, text, date, date) to authenticated, service_role;

-- Cérebro (migrations/2026-10-14-insights.sql)
create table if not exists public.insights (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  categoria text not null check (categoria in ('prospeccao', 'relacionamento', 'vendas', 'financeiro', 'agenda', 'marketing', 'operacao')),
  titulo text not null check (length(trim(titulo)) between 1 and 160),
  texto text not null check (length(trim(texto)) between 1 and 1500),
  acao text check (acao is null or length(acao) <= 1200),
  evidencia text check (evidencia is null or length(evidencia) <= 800),
  impacto smallint not null default 2 check (impacto between 1 and 3),
  client_ids uuid[] not null default '{}',
  status text not null default 'novo' check (status in ('novo', 'feito', 'arquivado')),
  util boolean,
  created_at timestamptz not null default now(),
  resolvido_em timestamptz,
  -- Cérebro 2.5 (migrations/2026-12-03-cerebro-resultado.sql): quem foi chamada pela fila e quando.
  contatos jsonb not null default '{}'::jsonb constraint insights_contatos_objeto check (jsonb_typeof(contatos) = 'object')
);
create index if not exists insights_user_idx on public.insights (user_id, status, created_at desc);
alter table public.insights enable row level security;
create policy "insights_select" on public.insights for select using (user_id = auth.uid());
create policy "insights_insert" on public.insights for insert with check (user_id = auth.uid());
create policy "insights_update" on public.insights for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "insights_delete" on public.insights for delete using (user_id = auth.uid());
grant select, insert, update, delete on public.insights to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.insights for each statement execute function public.bloquear_somente_leitura();

comment on table public.insights is
  'Cérebro: insights gerados pela IA (Edge Function assistente, modo insights) com o próximo passo. status novo/feito/arquivado e util (avaliação do dono) orientam as próximas gerações.';
comment on column public.insights.contatos is
  'Clientes chamadas pela fila do insight (client_id -> hora ISO). Mede o resultado em 30 dias (lib/insights-resultado.ts).';

-- Planejador HIPRO (migrations/2026-10-16-planejamentos.sql)
create table if not exists public.planejamentos (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.clients(id) on delete set null,
  calendar_event_id uuid references public.calendar_events(id) on delete set null,
  paciente text,
  data date,
  data_retorno date,
  procedimento text,
  saldo_total integer not null default 0,
  total_disparos integer not null default 0,
  estado jsonb not null default '{}'::jsonb check (jsonb_typeof(estado) = 'object'),
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists planejamentos_cliente_idx on public.planejamentos (client_id, data desc);
create index if not exists planejamentos_evento_idx on public.planejamentos (calendar_event_id) where calendar_event_id is not null;
create index if not exists planejamentos_data_idx on public.planejamentos (data desc, created_at desc);
alter table public.planejamentos enable row level security;
create policy "planejamentos_select" on public.planejamentos for select using (has_module_permission('agenda'));
grant select on public.planejamentos to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.planejamentos for each statement execute function public.bloquear_somente_leitura();

comment on table public.planejamentos is
  'Planejador HIPRO: um planejamento por paciente, da cliente (client_id) e opcionalmente do atendimento (calendar_event_id). estado = objeto completo do planejador. Escrito só por salvar_planejamento/excluir_planejamento.';

-- Cria (p_id nulo) ou atualiza. Chamado a cada alteração no planejador
-- (com intervalo), por isso só registra movimentação na criação.
create or replace function public.salvar_planejamento(
  p_id uuid,
  p_client_id uuid,
  p_calendar_event_id uuid,
  p_estado jsonb,
  p_total integer default 0
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_id;
  v_e jsonb := coalesce(p_estado, '{}'::jsonb);
  v_data date;
  v_retorno date;
  v_saldo integer;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para salvar planejamentos.';
  end if;
  if jsonb_typeof(v_e) <> 'object' then
    raise exception 'Planejamento inválido.';
  end if;
  if pg_column_size(v_e) > 2000000 then
    raise exception 'Planejamento grande demais.';
  end if;
  begin v_data := nullif(v_e ->> 'data', '')::date; exception when others then v_data := null; end;
  begin v_retorno := nullif(v_e ->> 'dataRetorno', '')::date; exception when others then v_retorno := null; end;
  begin v_saldo := coalesce(nullif(v_e ->> 'saldoTotal', '')::integer, 0); exception when others then v_saldo := 0; end;

  if v_id is null then
    insert into planejamentos (client_id, calendar_event_id, paciente, data, data_retorno, procedimento, saldo_total, total_disparos, estado)
    values (p_client_id, p_calendar_event_id, nullif(btrim(v_e ->> 'paciente'), ''), coalesce(v_data, hoje_local()), v_retorno,
            nullif(btrim(v_e ->> 'procNome'), ''), v_saldo, greatest(coalesce(p_total, 0), 0), v_e)
    returning id into v_id;
    perform registrar_movimentacao('criado', 'planejamento', v_id,
      'Planejamento HIPRO criado' || coalesce(' para ' || nullif(btrim(v_e ->> 'paciente'), ''), ''),
      jsonb_build_object('client_id', p_client_id, 'calendar_event_id', p_calendar_event_id));
  else
    update planejamentos set
      client_id = p_client_id,
      calendar_event_id = p_calendar_event_id,
      paciente = nullif(btrim(v_e ->> 'paciente'), ''),
      data = coalesce(v_data, data),
      data_retorno = v_retorno,
      procedimento = nullif(btrim(v_e ->> 'procNome'), ''),
      saldo_total = v_saldo,
      total_disparos = greatest(coalesce(p_total, 0), 0),
      estado = v_e,
      updated_at = now()
    where id = v_id;
    if not found then raise exception 'Planejamento não encontrado.'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.excluir_planejamento(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_paciente text;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para excluir planejamentos.';
  end if;
  delete from planejamentos where id = p_id returning paciente into v_paciente;
  if not found then raise exception 'Planejamento não encontrado.'; end if;
  perform registrar_movimentacao('excluido', 'planejamento', p_id,
    'Planejamento HIPRO excluído' || coalesce(' (' || v_paciente || ')', ''), '{}'::jsonb);
end;
$$;

revoke execute on function public.salvar_planejamento(uuid, uuid, uuid, jsonb, integer) from public, anon;
grant execute on function public.salvar_planejamento(uuid, uuid, uuid, jsonb, integer) to authenticated, service_role;
revoke execute on function public.excluir_planejamento(uuid) from public, anon;
grant execute on function public.excluir_planejamento(uuid) to authenticated, service_role;

-- ============================================================
-- ACESSO DA CLIENTE AO PLANEJADOR (tela /portal)
--
-- STATUS: AGUARDANDO O DONO
--
-- A cliente (profissional que aluga o HIPRO) ganha login próprio e vê só o
-- Planejador dela: os planejamentos com o client_id dela, que ela cria e
-- edita. Perfil de cliente = profiles.cliente_id preenchido. A trava fica no
-- banco: has_module_permission é sempre falso para ela (nenhuma tela da
-- Harmonize abre), a leitura de planejamentos tem política própria e
-- salvar/excluir forçam o client_id dela.
-- Liberado pelo dono (configuracoes) com liberar_acesso_planejador.
-- ============================================================

alter table public.profiles add column if not exists cliente_id uuid references public.clients(id) on delete set null;
create index if not exists profiles_cliente_idx on public.profiles (cliente_id) where cliente_id is not null;
comment on column public.profiles.cliente_id is
  'Login de cliente (acesso só ao Planejador dela, /portal). Preenchido: has_module_permission é sempre falso e ela só lê/grava planejamentos com este client_id.';

-- Ninguém troca o próprio cliente_id (senão leria os planejamentos de outra).
create or replace function public.profiles_lock_privileged_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('configuracoes') then
    new.is_admin := old.is_admin;
    new.active := old.active;
    new.permissions := old.permissions;
    new.somente_leitura := old.somente_leitura;
    new.cliente_id := old.cliente_id;
  end if;
  return new;
end;
$$;

-- Login de cliente nunca tem módulo da Harmonize, mesmo com permissions preenchido.
create or replace function public.has_module_permission(module text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(
    (select active and cliente_id is null and (is_admin or coalesce((permissions ->> module)::boolean, false))
       from profiles where id = auth.uid()),
    false
  );
$function$;

-- Cliente do login (nulo para quem não é login de cliente ou está desligado).
create or replace function public.cliente_do_usuario()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select cliente_id from profiles where id = auth.uid() and active;
$$;

create policy "planejamentos_select_cliente" on public.planejamentos for select
  using (client_id is not null and client_id = public.cliente_do_usuario());

-- Nome e "Profissional" (tratamento + nome) da cliente logada, para o portal.
create or replace function public.portal_cliente()
returns table (client_id uuid, nome text, profissional text)
language sql
stable
security definer
set search_path = public
as $$
  select c.id,
         coalesce(nullif(btrim(c.display_name), ''), c.name),
         btrim(concat_ws(' ', nullif(btrim(c.treatment), ''), coalesce(nullif(btrim(c.display_name), ''), c.name)))
    from clients c
   where c.id = public.cliente_do_usuario();
$$;

-- Cria (p_id nulo) ou atualiza. Login de cliente: client_id é sempre o dela,
-- só mexe nos dela e não muda o atendimento ligado pelo dono.
create or replace function public.salvar_planejamento(
  p_id uuid,
  p_client_id uuid,
  p_calendar_event_id uuid,
  p_estado jsonb,
  p_total integer default 0
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_id;
  v_e jsonb := coalesce(p_estado, '{}'::jsonb);
  v_data date;
  v_retorno date;
  v_saldo integer;
  v_cliente uuid := cliente_do_usuario();
  v_client_id uuid := p_client_id;
  v_evento uuid := p_calendar_event_id;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para salvar planejamentos.';
  end if;
  if v_cliente is not null then
    v_client_id := v_cliente;
    if v_id is null then
      v_evento := null;
    else
      select calendar_event_id into v_evento from planejamentos where id = v_id and client_id = v_cliente;
      if not found then raise exception 'Planejamento não encontrado.'; end if;
    end if;
  end if;
  if jsonb_typeof(v_e) <> 'object' then
    raise exception 'Planejamento inválido.';
  end if;
  if pg_column_size(v_e) > 2000000 then
    raise exception 'Planejamento grande demais.';
  end if;
  begin v_data := nullif(v_e ->> 'data', '')::date; exception when others then v_data := null; end;
  begin v_retorno := nullif(v_e ->> 'dataRetorno', '')::date; exception when others then v_retorno := null; end;
  begin v_saldo := coalesce(nullif(v_e ->> 'saldoTotal', '')::integer, 0); exception when others then v_saldo := 0; end;

  if v_id is null then
    insert into planejamentos (client_id, calendar_event_id, paciente, data, data_retorno, procedimento, saldo_total, total_disparos, estado)
    values (v_client_id, v_evento, nullif(btrim(v_e ->> 'paciente'), ''), coalesce(v_data, hoje_local()), v_retorno,
            nullif(btrim(v_e ->> 'procNome'), ''), v_saldo, greatest(coalesce(p_total, 0), 0), v_e)
    returning id into v_id;
    perform registrar_movimentacao('criado', 'planejamento', v_id,
      'Planejamento HIPRO criado' || coalesce(' para ' || nullif(btrim(v_e ->> 'paciente'), ''), '')
        || case when v_cliente is not null then ' (pela cliente)' else '' end,
      jsonb_build_object('client_id', v_client_id, 'calendar_event_id', v_evento));
  else
    update planejamentos set
      client_id = v_client_id,
      calendar_event_id = v_evento,
      paciente = nullif(btrim(v_e ->> 'paciente'), ''),
      data = coalesce(v_data, data),
      data_retorno = v_retorno,
      procedimento = nullif(btrim(v_e ->> 'procNome'), ''),
      saldo_total = v_saldo,
      total_disparos = greatest(coalesce(p_total, 0), 0),
      estado = v_e,
      updated_at = now()
    where id = v_id and (v_cliente is null or client_id = v_cliente);
    if not found then raise exception 'Planejamento não encontrado.'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.excluir_planejamento(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_paciente text;
  v_cliente uuid := cliente_do_usuario();
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para excluir planejamentos.';
  end if;
  delete from planejamentos where id = p_id and (v_cliente is null or client_id = v_cliente) returning paciente into v_paciente;
  if not found then raise exception 'Planejamento não encontrado.'; end if;
  perform registrar_movimentacao('excluido', 'planejamento', p_id,
    'Planejamento HIPRO excluído' || coalesce(' (' || v_paciente || ')', '')
      || case when v_cliente is not null then ' pela cliente' else '' end, '{}'::jsonb);
end;
$$;

-- O dono libera o login (já criado no Auth) para o Planejador de uma cliente.
create or replace function public.liberar_acesso_planejador(p_email text, p_client_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_email text := lower(trim(p_email));
  v_nome text;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador libera acessos.';
  end if;
  select coalesce(nullif(btrim(display_name), ''), name) into v_nome from clients where id = p_client_id;
  if v_nome is null then
    raise exception 'Cliente não encontrada.';
  end if;
  select id into v_id from auth.users where lower(email) = v_email;
  if v_id is null then
    raise exception 'Não achei um login com o e-mail %. Crie o login primeiro.', v_email;
  end if;
  if v_id = auth.uid() then
    raise exception 'Esse é o seu próprio login.';
  end if;
  if exists (select 1 from profiles where id = v_id and cliente_id is null and active) then
    raise exception 'Esse login já tem acesso ao sistema da Harmonize. Use outro e-mail para a cliente.';
  end if;

  insert into profiles (id, name, email, is_admin, active, somente_leitura, permissions, cliente_id)
  values (v_id, v_nome, v_email, false, true, false, '{}'::jsonb, p_client_id)
  on conflict (id) do update
    set name = excluded.name, email = excluded.email, is_admin = false, active = true,
        somente_leitura = false, permissions = '{}'::jsonb, cliente_id = excluded.cliente_id;

  perform registrar_movimentacao('editado', 'cliente', p_client_id, 'Acesso ao Planejador liberado (' || v_email || ')',
    jsonb_build_object('usuario_id', v_id));
  return v_id;
end;
$$;

create or replace function public.remover_acesso_planejador(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_cliente uuid;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador remove acessos.';
  end if;
  update profiles set active = false where id = p_user_id and cliente_id is not null returning email, cliente_id into v_email, v_cliente;
  if v_email is null then
    raise exception 'Acesso de cliente não encontrado.';
  end if;
  perform registrar_movimentacao('editado', 'cliente', v_cliente, 'Acesso ao Planejador removido (' || v_email || ')',
    jsonb_build_object('usuario_id', p_user_id));
end;
$$;

revoke execute on function public.cliente_do_usuario() from public, anon;
grant execute on function public.cliente_do_usuario() to authenticated, service_role;
revoke execute on function public.portal_cliente() from public, anon;
grant execute on function public.portal_cliente() to authenticated, service_role;
revoke execute on function public.liberar_acesso_planejador(text, uuid) from public, anon;
grant execute on function public.liberar_acesso_planejador(text, uuid) to authenticated, service_role;
revoke execute on function public.remover_acesso_planejador(uuid) from public, anon;
grant execute on function public.remover_acesso_planejador(uuid) to authenticated, service_role;
revoke execute on function public.salvar_planejamento(uuid, uuid, uuid, jsonb, integer) from public, anon;
grant execute on function public.salvar_planejamento(uuid, uuid, uuid, jsonb, integer) to authenticated, service_role;
revoke execute on function public.excluir_planejamento(uuid) from public, anon;
grant execute on function public.excluir_planejamento(uuid) to authenticated, service_role;

-- ============================================================
-- CRÉDITOS DA CLIENTE (disparos e R$) E PERMUTA
--
-- STATUS: AGUARDANDO O DONO
--
-- 1. Contagens da locação (locacao_contagens): a finalização pode ter mais
--    de uma contagem (troca de ponteira). Cada uma é "somar" (só entra no
--    total) ou "gerar crédito": a cliente paga tudo hoje e os disparos dessa
--    contagem viram crédito para a próxima. O crédito só vale depois que a
--    locação de origem estiver paga.
-- 2. creditos_cliente: extrato de crédito por cliente, em disparos ou em R$.
--    Entrada positiva, uso negativo. Usar crédito de disparos tira os
--    disparos antes de calcular o valor da locação (a tela calcula).
-- 3. Permuta (forma de pagamento nova): o parceiro paga com produto ou
--    serviço. Empresa: saída "Outros" com a observação. Pessoal: saída
--    "Retiradas" (que já espelha a entrada no Pessoal) e, no Pessoal, a
--    saída na categoria escolhida. O valor vira crédito em R$ e abate a
--    locação (pagamento com forma permuta). Permuta não mexe no saldo do
--    caixa (as telas tiram payment_method = 'permuta' do saldo).
-- ============================================================

alter type public.payment_method_type add value if not exists 'permuta';

create table if not exists public.locacao_contagens (
  id uuid primary key default gen_random_uuid(),
  rental_id uuid not null references public.rentals(id) on delete cascade,
  ordem smallint not null check (ordem between 1 and 10),
  inicial bigint not null check (inicial >= 0),
  final bigint not null,
  gera_credito boolean not null default false,
  created_at timestamptz not null default now(),
  check (final > inicial),
  unique (rental_id, ordem)
);
create index if not exists locacao_contagens_rental_idx on public.locacao_contagens (rental_id);
alter table public.locacao_contagens enable row level security;
create policy "locacao_contagens_select" on public.locacao_contagens for select
  using (has_module_permission('agenda') or has_module_permission('financeiro') or has_module_permission('clientes'));
grant select on public.locacao_contagens to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.locacao_contagens for each statement execute function public.bloquear_somente_leitura();
comment on table public.locacao_contagens is
  'Contagens do equipamento numa locação (uma por ponteira). gera_credito = a cliente pagou e os disparos viram crédito. Escrita só por registrar_contagens_locacao.';

create table if not exists public.creditos_cliente (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  tipo text not null check (tipo in ('disparos', 'valor')),
  quantidade numeric(12, 2) not null check (quantidade <> 0),
  origem text not null check (origem in ('contagem', 'permuta', 'manual', 'uso')),
  rental_id uuid references public.rentals(id) on delete cascade,
  rental_payment_id uuid references public.rental_payments(id) on delete cascade,
  transaction_id uuid references public.transactions(id) on delete cascade,
  descricao text check (descricao is null or length(descricao) <= 300),
  data date not null default public.hoje_local(),
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (tipo = 'valor' or quantidade = round(quantidade))
);
create index if not exists creditos_cliente_client_idx on public.creditos_cliente (client_id, created_at desc);
create index if not exists creditos_cliente_rental_idx on public.creditos_cliente (rental_id) where rental_id is not null;
alter table public.creditos_cliente enable row level security;
create policy "creditos_cliente_select" on public.creditos_cliente for select
  using (has_module_permission('agenda') or has_module_permission('financeiro') or has_module_permission('clientes'));
grant select on public.creditos_cliente to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.creditos_cliente for each statement execute function public.bloquear_somente_leitura();
comment on table public.creditos_cliente is
  'Extrato de crédito da cliente. tipo disparos (abate disparos da próxima locação) ou valor (R$, abate como pagamento permuta). Positivo = entrada, negativo = uso. Crédito de contagem só vale com a locação de origem paga (view creditos_saldo).';

-- Linha conta no saldo? Crédito de contagem só depois da locação de origem
-- paga; uso numa locação cancelada devolve o crédito.
create or replace function public.credito_conta(p_quantidade numeric, p_origem text, p_pago boolean, p_status text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_status = 'cancelada' then 'fora'
    when p_origem = 'contagem' and not coalesce(p_pago, false) then 'aguardando'
    else 'disponivel'
  end;
$$;

create or replace view public.creditos_saldo with (security_invoker = true) as
select c.client_id,
       coalesce(sum(c.quantidade) filter (where c.tipo = 'disparos' and credito_conta(c.quantidade, c.origem, r.pago, r.status::text) = 'disponivel'), 0)::integer as disparos_disponiveis,
       coalesce(sum(c.quantidade) filter (where c.tipo = 'disparos' and credito_conta(c.quantidade, c.origem, r.pago, r.status::text) = 'aguardando'), 0)::integer as disparos_aguardando,
       coalesce(sum(c.quantidade) filter (where c.tipo = 'valor' and credito_conta(c.quantidade, c.origem, r.pago, r.status::text) = 'disponivel'), 0)::numeric(12, 2) as valor_disponivel,
       max(c.created_at) as atualizado_em
  from creditos_cliente c
  left join rentals r on r.id = c.rental_id
 group by c.client_id;
grant select on public.creditos_saldo to authenticated;
comment on view public.creditos_saldo is
  'Saldo de crédito por cliente: disparos disponíveis, disparos aguardando o pagamento da locação de origem e R$ disponível.';

create or replace function public.saldo_credito_cliente(p_client_id uuid, p_tipo text)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(c.quantidade), 0)
    from creditos_cliente c
    left join rentals r on r.id = c.rental_id
   where c.client_id = p_client_id and c.tipo = p_tipo
     and credito_conta(c.quantidade, c.origem, r.pago, r.status::text) = 'disponivel';
$$;

-- Depois de finalizar/criar a locação: grava as contagens, gera o crédito
-- das que forem "gerar crédito" e usa crédito de disparos (o valor da
-- locação já foi calculado pela tela sem esses disparos).
create or replace function public.registrar_contagens_locacao(p_rental_id uuid, p_contagens jsonb, p_credito_usado integer default 0)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client uuid;
  v_status text;
  v_data date;
  v_item jsonb;
  v_ordem int := 0;
  v_ini bigint;
  v_fim bigint;
  v_credito bigint := 0;
  v_partes text := '';
  v_disp numeric;
begin
  if not (has_module_permission('agenda') or has_module_permission('financeiro')) then
    raise exception 'Sem permissão para registrar contagens.';
  end if;
  select client_id, status::text, event_date into v_client, v_status, v_data from rentals where id = p_rental_id;
  if v_client is null then raise exception 'Locação não encontrada.'; end if;
  if v_status = 'cancelada' then raise exception 'Locação cancelada.'; end if;
  if exists (select 1 from locacao_contagens where rental_id = p_rental_id)
     or exists (select 1 from creditos_cliente where rental_id = p_rental_id and origem in ('contagem', 'uso') and tipo = 'disparos') then
    raise exception 'As contagens desta locação já foram registradas.';
  end if;
  if jsonb_typeof(coalesce(p_contagens, '[]'::jsonb)) <> 'array' then raise exception 'Contagens inválidas.'; end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_contagens, '[]'::jsonb)) loop
    v_ordem := v_ordem + 1;
    v_ini := least((v_item ->> 'inicial')::bigint, (v_item ->> 'final')::bigint);
    v_fim := greatest((v_item ->> 'inicial')::bigint, (v_item ->> 'final')::bigint);
    if v_ini is null or v_fim is null or v_fim = v_ini then raise exception 'Contagem % incompleta.', v_ordem; end if;
    insert into locacao_contagens (rental_id, ordem, inicial, final, gera_credito)
    values (p_rental_id, v_ordem, v_ini, v_fim, coalesce((v_item ->> 'gera_credito')::boolean, false));
    if coalesce((v_item ->> 'gera_credito')::boolean, false) then
      v_credito := v_credito + (v_fim - v_ini);
      v_partes := v_partes || case when v_partes = '' then '' else ', ' end || 'contagem ' || v_ordem || ': ' || v_ini || ' a ' || v_fim;
    end if;
  end loop;

  if v_credito > 0 then
    insert into creditos_cliente (client_id, tipo, quantidade, origem, rental_id, descricao, data)
    values (v_client, 'disparos', v_credito, 'contagem', p_rental_id, 'Crédito de disparos (' || v_partes || ')', v_data);
  end if;

  if coalesce(p_credito_usado, 0) > 0 then
    v_disp := saldo_credito_cliente(v_client, 'disparos');
    if p_credito_usado > v_disp then
      raise exception 'A cliente tem % disparos de crédito disponíveis, menos que os % usados.', v_disp::int, p_credito_usado;
    end if;
    insert into creditos_cliente (client_id, tipo, quantidade, origem, rental_id, descricao, data)
    values (v_client, 'disparos', -p_credito_usado, 'uso', p_rental_id, 'Usado na locação de ' || to_char(v_data, 'DD/MM/YYYY'), v_data);
  end if;

  if v_ordem > 1 or v_credito > 0 or coalesce(p_credito_usado, 0) > 0 then
    perform registrar_movimentacao('editado', 'rentals', p_rental_id, descrever_registro('rentals', p_rental_id),
      jsonb_build_object('acao_detalhada', 'Contagens registradas', 'contagens', v_ordem, 'credito_gerado', v_credito, 'credito_usado', coalesce(p_credito_usado, 0), 'client_id', v_client));
  end if;
end;
$$;

-- Ajuste manual do crédito (disparos ou R$ sem permuta). Positivo dá, negativo tira.
create or replace function public.lancar_credito_cliente(p_client_id uuid, p_tipo text, p_quantidade numeric, p_descricao text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão para lançar crédito.'; end if;
  if p_tipo not in ('disparos', 'valor') then raise exception 'Tipo de crédito inválido.'; end if;
  if coalesce(p_quantidade, 0) = 0 then raise exception 'Informe a quantidade.'; end if;
  if p_tipo = 'disparos' and p_quantidade <> round(p_quantidade) then raise exception 'Disparos são números inteiros.'; end if;
  if nullif(btrim(p_descricao), '') is null then raise exception 'Escreva o motivo do crédito.'; end if;
  if not exists (select 1 from clients where id = p_client_id) then raise exception 'Cliente não encontrada.'; end if;
  if p_quantidade < 0 and saldo_credito_cliente(p_client_id, p_tipo) + p_quantidade < 0 then
    raise exception 'O crédito disponível não cobre essa retirada.';
  end if;
  insert into creditos_cliente (client_id, tipo, quantidade, origem, descricao)
  values (p_client_id, p_tipo, p_quantidade, 'manual', btrim(p_descricao))
  returning id into v_id;
  perform registrar_movimentacao('editado', 'cliente', p_client_id, descrever_registro('clients', p_client_id),
    jsonb_build_object('acao_detalhada', 'Crédito lançado à mão', 'tipo', p_tipo, 'quantidade', p_quantidade, 'motivo', btrim(p_descricao)));
  return v_id;
end;
$$;

-- Usa crédito em R$ para abater uma locação: vira pagamento com forma permuta.
create or replace function public.usar_credito_valor(p_rental_id uuid, p_valor numeric, p_data date default public.hoje_local())
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client uuid;
  v_pag uuid;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão para usar crédito.'; end if;
  if coalesce(p_valor, 0) <= 0 then raise exception 'Informe o valor.'; end if;
  select client_id into v_client from rentals where id = p_rental_id;
  if v_client is null then raise exception 'Locação não encontrada.'; end if;
  if round(p_valor, 2) > round(saldo_credito_cliente(v_client, 'valor'), 2) then
    raise exception 'A cliente tem R$ % de crédito, menos que R$ %.',
      to_char(saldo_credito_cliente(v_client, 'valor'), 'FM999G990D00'), to_char(p_valor, 'FM999G990D00');
  end if;
  v_pag := registrar_pagamento_locacao(p_rental_id, 'permuta', round(p_valor, 2), p_data, null, 'Crédito da cliente');
  insert into creditos_cliente (client_id, tipo, quantidade, origem, rental_id, rental_payment_id, descricao, data)
  values (v_client, 'valor', -round(p_valor, 2), 'uso', p_rental_id, v_pag, 'Usado na locação', p_data);
  return v_pag;
end;
$$;

-- Permuta: o parceiro paga com produto/serviço. Lança a saída (empresa ou
-- pessoal), gera o crédito em R$ e, se vier de uma locação, já abate o que
-- couber no saldo dela. O que sobrar fica de crédito.
create or replace function public.registrar_permuta(
  p_client_id uuid,
  p_valor numeric,
  p_descricao text,
  p_destino text,
  p_categoria_pessoal uuid default null,
  p_rental_id uuid default null,
  p_data date default public.hoje_local()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_desc text := nullif(btrim(p_descricao), '');
  v_valor numeric := round(coalesce(p_valor, 0), 2);
  v_cat uuid;
  v_tx uuid;
  v_saldo numeric := 0;
  v_usar numeric := 0;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão para registrar permuta.'; end if;
  if v_valor <= 0 then raise exception 'Informe o valor da permuta.'; end if;
  if v_desc is null then raise exception 'Escreva o que veio na permuta.'; end if;
  if p_destino not in ('empresa', 'pessoal') then raise exception 'Diga se a permuta é da empresa ou pessoal.'; end if;
  select coalesce(nullif(btrim(display_name), ''), name) into v_nome from clients where id = p_client_id;
  if v_nome is null then raise exception 'Cliente não encontrada.'; end if;
  if p_rental_id is not null and not exists (select 1 from rentals where id = p_rental_id and client_id = p_client_id) then
    raise exception 'A locação não é desta cliente.';
  end if;

  if p_destino = 'empresa' then
    select id into v_cat from categories where scope = 'harmonize' and type = 'saida' and name = 'Outros' limit 1;
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, rental_id, notes, created_by)
    values ('saida', v_cat, 'Permuta: ' || v_desc || ' (' || v_nome || ')', v_valor, 'permuta', p_data, 'harmonize', p_client_id, p_rental_id,
            'Permuta da empresa', auth.uid())
    returning id into v_tx;
  else
    if not exists (select 1 from categories where id = p_categoria_pessoal and scope = 'pessoal' and type = 'saida') then
      raise exception 'Escolha a categoria do gasto pessoal.';
    end if;
    select id into v_cat from categories where scope = 'harmonize' and type = 'saida' and name = 'Retiradas' limit 1;
    -- A retirada já cria a entrada "Retirada da Harmonize" no Pessoal (gatilho espelhar_retirada).
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, notes, created_by)
    values ('saida', v_cat, 'Permuta: ' || v_desc || ' (' || v_nome || ')', v_valor, 'permuta', p_data, 'harmonize', p_client_id,
            'Permuta pessoal', auth.uid())
    returning id into v_tx;
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
    values ('saida', p_categoria_pessoal, v_desc || ' (permuta com ' || v_nome || ')', v_valor, 'permuta', p_data, 'pessoal',
            'Permuta pessoal', auth.uid());
  end if;

  insert into creditos_cliente (client_id, tipo, quantidade, origem, transaction_id, descricao, data)
  values (p_client_id, 'valor', v_valor, 'permuta', v_tx, 'Permuta: ' || v_desc, p_data);

  if p_rental_id is not null then
    select coalesce(saldo, 0) into v_saldo from rentals_situacao_pagamento where rental_id = p_rental_id;
    v_usar := least(v_valor, greatest(coalesce(v_saldo, 0), 0));
    if v_usar > 0 then
      perform usar_credito_valor(p_rental_id, v_usar, p_data);
    end if;
  end if;

  perform registrar_movimentacao('criado', 'transactions', v_tx, 'Permuta: ' || v_desc || ' (' || v_nome || ')',
    jsonb_build_object('client_id', p_client_id, 'valor', v_valor, 'destino', p_destino, 'usado_na_locacao', v_usar));

  return jsonb_build_object('transacao_id', v_tx, 'usado', v_usar, 'credito', v_valor - v_usar);
end;
$$;

revoke execute on function public.credito_conta(numeric, text, boolean, text) from public, anon;
grant execute on function public.credito_conta(numeric, text, boolean, text) to authenticated, service_role;
revoke execute on function public.saldo_credito_cliente(uuid, text) from public, anon;
grant execute on function public.saldo_credito_cliente(uuid, text) to authenticated, service_role;
revoke execute on function public.registrar_contagens_locacao(uuid, jsonb, integer) from public, anon;
grant execute on function public.registrar_contagens_locacao(uuid, jsonb, integer) to authenticated, service_role;
revoke execute on function public.lancar_credito_cliente(uuid, text, numeric, text) from public, anon;
grant execute on function public.lancar_credito_cliente(uuid, text, numeric, text) to authenticated, service_role;
revoke execute on function public.usar_credito_valor(uuid, numeric, date) from public, anon;
grant execute on function public.usar_credito_valor(uuid, numeric, date) to authenticated, service_role;
revoke execute on function public.registrar_permuta(uuid, numeric, text, text, uuid, uuid, date) from public, anon;
grant execute on function public.registrar_permuta(uuid, numeric, text, text, uuid, uuid, date) to authenticated, service_role;

-- ============================================================
-- CRÉDITOS: AJUSTES (corrigir contagens, ponteira por contagem, permuta pessoal)
--
-- STATUS: AGUARDANDO O DONO
--
-- 1. Cada contagem pode dizer qual ponteira (aplicador) foi usada. A view
--    aplicadores_uso passa a dar os disparos dessa contagem para ela; o
--    resto da locação segue a montagem no HIPRO, como antes.
-- 2. corrigir_contagens_locacao: na edição da locação, troca as contagens
--    e refaz o crédito gerado e o usado por ela. Recusa se o crédito que
--    ela gerou já foi usado em outra locação e ficaria faltando.
-- 3. Permuta pessoal: o gasto lançado no Pessoal fica amarrado ao crédito;
--    apagar a permuta (a saída da Harmonize) apaga também esse gasto.
-- ============================================================

alter table public.locacao_contagens add column if not exists aplicador_id uuid references public.aplicadores(id) on delete set null;
comment on column public.locacao_contagens.aplicador_id is
  'Ponteira usada nesta contagem. Preenchida: os disparos dela vão para este aplicador em aplicadores_uso (em vez da montagem do dia).';

alter table public.creditos_cliente add column if not exists transaction_extra_id uuid references public.transactions(id) on delete set null;
comment on column public.creditos_cliente.transaction_extra_id is
  'Permuta pessoal: o gasto lançado no Pessoal. Some junto quando a linha do crédito é apagada.';

-- Disparos por aplicador: última leitura + locações pela montagem (menos os
-- disparos das contagens com ponteira definida) + contagens com esta ponteira.
create or replace view public.aplicadores_uso
with (security_invoker = true) as
select
  a.id,
  a.nome,
  a.numero_serie,
  a.garantia_disparos,
  a.contador_base,
  a.contador_base_em,
  a.ativo,
  m.equipment_id,
  m.desde as montado_desde,
  a.contador_base + coalesce((
    select sum(r.shots - coalesce((
             select sum(lc.final - lc.inicial) from public.locacao_contagens lc
              where lc.rental_id = r.id and lc.aplicador_id is not null), 0))
      from public.aplicador_montagens h
      join public.rentals_contabilizaveis r
        on r.equipment_id = h.equipment_id
       and r.event_date >= h.desde
       and (h.ate is null or r.event_date < h.ate)
     where h.aplicador_id = a.id
       and r.event_date > a.contador_base_em
       and not exists (
         select 1 from public.calendar_events ce
          where ce.rental_id = r.id and ce.is_mentoria
       )
  ), 0)::bigint
  + coalesce((
    select sum(lc.final - lc.inicial)
      from public.locacao_contagens lc
      join public.rentals_contabilizaveis r on r.id = lc.rental_id
     where lc.aplicador_id = a.id
       and r.event_date > a.contador_base_em
       and not exists (
         select 1 from public.calendar_events ce
          where ce.rental_id = r.id and ce.is_mentoria
       )
  ), 0)::bigint as disparos
from public.aplicadores a
left join public.aplicador_montagens m on m.aplicador_id = a.id and m.ate is null;

comment on view public.aplicadores_uso is
  'Disparos estimados de cada aplicador: última leitura do contador + disparos das locações (fora mentoria) do HIPRO em que estava montado, depois da leitura; contagem com ponteira definida (locacao_contagens.aplicador_id) vai para essa ponteira.';

-- Grava contagens, crédito gerado e crédito usado (uso interno das duas funções abaixo).
create or replace function public.gravar_contagens_locacao(p_rental_id uuid, p_contagens jsonb, p_credito_usado integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client uuid;
  v_data date;
  v_item jsonb;
  v_ordem int := 0;
  v_ini bigint;
  v_fim bigint;
  v_ap uuid;
  v_credito bigint := 0;
  v_partes text := '';
  v_disp numeric;
begin
  select client_id, event_date into v_client, v_data from rentals where id = p_rental_id;
  if jsonb_typeof(coalesce(p_contagens, '[]'::jsonb)) <> 'array' then raise exception 'Contagens inválidas.'; end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_contagens, '[]'::jsonb)) loop
    v_ordem := v_ordem + 1;
    v_ini := least((v_item ->> 'inicial')::bigint, (v_item ->> 'final')::bigint);
    v_fim := greatest((v_item ->> 'inicial')::bigint, (v_item ->> 'final')::bigint);
    if v_ini is null or v_fim is null or v_fim = v_ini then raise exception 'Contagem % incompleta.', v_ordem; end if;
    v_ap := nullif(v_item ->> 'aplicador_id', '')::uuid;
    if v_ap is not null and not exists (select 1 from aplicadores where id = v_ap) then
      raise exception 'Ponteira da contagem % não encontrada.', v_ordem;
    end if;
    insert into locacao_contagens (rental_id, ordem, inicial, final, gera_credito, aplicador_id)
    values (p_rental_id, v_ordem, v_ini, v_fim, coalesce((v_item ->> 'gera_credito')::boolean, false), v_ap);
    if coalesce((v_item ->> 'gera_credito')::boolean, false) then
      v_credito := v_credito + (v_fim - v_ini);
      v_partes := v_partes || case when v_partes = '' then '' else ', ' end || 'contagem ' || v_ordem || ': ' || v_ini || ' a ' || v_fim;
    end if;
  end loop;

  if v_credito > 0 then
    insert into creditos_cliente (client_id, tipo, quantidade, origem, rental_id, descricao, data)
    values (v_client, 'disparos', v_credito, 'contagem', p_rental_id, 'Crédito de disparos (' || v_partes || ')', v_data);
  end if;

  if coalesce(p_credito_usado, 0) > 0 then
    v_disp := saldo_credito_cliente(v_client, 'disparos');
    if p_credito_usado > v_disp then
      raise exception 'A cliente tem % disparos de crédito disponíveis, menos que os % usados.', v_disp::int, p_credito_usado;
    end if;
    insert into creditos_cliente (client_id, tipo, quantidade, origem, rental_id, descricao, data)
    values (v_client, 'disparos', -p_credito_usado, 'uso', p_rental_id, 'Usado na locação de ' || to_char(v_data, 'DD/MM/YYYY'), v_data);
  end if;
end;
$$;

create or replace function public.registrar_contagens_locacao(p_rental_id uuid, p_contagens jsonb, p_credito_usado integer default 0)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client uuid;
  v_status text;
begin
  if not (has_module_permission('agenda') or has_module_permission('financeiro')) then
    raise exception 'Sem permissão para registrar contagens.';
  end if;
  select client_id, status::text into v_client, v_status from rentals where id = p_rental_id;
  if v_client is null then raise exception 'Locação não encontrada.'; end if;
  if v_status = 'cancelada' then raise exception 'Locação cancelada.'; end if;
  if exists (select 1 from locacao_contagens where rental_id = p_rental_id)
     or exists (select 1 from creditos_cliente where rental_id = p_rental_id and origem in ('contagem', 'uso') and tipo = 'disparos') then
    raise exception 'As contagens desta locação já foram registradas.';
  end if;
  perform gravar_contagens_locacao(p_rental_id, p_contagens, p_credito_usado);
  if jsonb_array_length(coalesce(p_contagens, '[]'::jsonb)) > 1 or coalesce(p_credito_usado, 0) > 0
     or exists (select 1 from locacao_contagens where rental_id = p_rental_id and gera_credito) then
    perform registrar_movimentacao('editado', 'rentals', p_rental_id, descrever_registro('rentals', p_rental_id),
      jsonb_build_object('acao_detalhada', 'Contagens registradas', 'contagens', jsonb_array_length(coalesce(p_contagens, '[]'::jsonb)),
                         'credito_usado', coalesce(p_credito_usado, 0), 'client_id', v_client));
  end if;
end;
$$;

-- Edição da locação: troca as contagens e refaz o crédito gerado e o usado.
create or replace function public.corrigir_contagens_locacao(p_rental_id uuid, p_contagens jsonb, p_credito_usado integer default 0)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client uuid;
  v_status text;
begin
  if not (has_module_permission('agenda') or has_module_permission('financeiro')) then
    raise exception 'Sem permissão para corrigir contagens.';
  end if;
  select client_id, status::text into v_client, v_status from rentals where id = p_rental_id;
  if v_client is null then raise exception 'Locação não encontrada.'; end if;
  if v_status = 'cancelada' then raise exception 'Locação cancelada.'; end if;

  delete from locacao_contagens where rental_id = p_rental_id;
  delete from creditos_cliente where rental_id = p_rental_id and tipo = 'disparos' and origem in ('contagem', 'uso');
  perform gravar_contagens_locacao(p_rental_id, p_contagens, p_credito_usado);

  -- O crédito gerado aqui pode já ter sido usado em outra locação.
  if exists (
    select 1 from creditos_cliente c left join rentals r on r.id = c.rental_id
     where c.client_id = v_client and c.tipo = 'disparos'
       and credito_conta(c.quantidade, c.origem, r.pago, r.status::text) <> 'fora'
     having sum(c.quantidade) < 0
  ) then
    raise exception 'O crédito desta locação já foi usado em outra e ficaria faltando. Corrija a outra locação primeiro.';
  end if;

  perform registrar_movimentacao('editado', 'rentals', p_rental_id, descrever_registro('rentals', p_rental_id),
    jsonb_build_object('acao_detalhada', 'Contagens corrigidas', 'contagens', jsonb_array_length(coalesce(p_contagens, '[]'::jsonb)),
                       'credito_usado', coalesce(p_credito_usado, 0), 'client_id', v_client));
end;
$$;

-- Permuta (mesma de antes) guardando o gasto pessoal no crédito.
create or replace function public.registrar_permuta(
  p_client_id uuid,
  p_valor numeric,
  p_descricao text,
  p_destino text,
  p_categoria_pessoal uuid default null,
  p_rental_id uuid default null,
  p_data date default public.hoje_local()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_desc text := nullif(btrim(p_descricao), '');
  v_valor numeric := round(coalesce(p_valor, 0), 2);
  v_cat uuid;
  v_tx uuid;
  v_tx_pessoal uuid;
  v_saldo numeric := 0;
  v_usar numeric := 0;
begin
  if not has_module_permission('financeiro') then raise exception 'Sem permissão para registrar permuta.'; end if;
  if v_valor <= 0 then raise exception 'Informe o valor da permuta.'; end if;
  if v_desc is null then raise exception 'Escreva o que veio na permuta.'; end if;
  if p_destino not in ('empresa', 'pessoal') then raise exception 'Diga se a permuta é da empresa ou pessoal.'; end if;
  select coalesce(nullif(btrim(display_name), ''), name) into v_nome from clients where id = p_client_id;
  if v_nome is null then raise exception 'Cliente não encontrada.'; end if;
  if p_rental_id is not null and not exists (select 1 from rentals where id = p_rental_id and client_id = p_client_id) then
    raise exception 'A locação não é desta cliente.';
  end if;

  if p_destino = 'empresa' then
    select id into v_cat from categories where scope = 'harmonize' and type = 'saida' and name = 'Outros' limit 1;
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, rental_id, notes, created_by)
    values ('saida', v_cat, 'Permuta: ' || v_desc || ' (' || v_nome || ')', v_valor, 'permuta', p_data, 'harmonize', p_client_id, p_rental_id,
            'Permuta da empresa', auth.uid())
    returning id into v_tx;
  else
    if not exists (select 1 from categories where id = p_categoria_pessoal and scope = 'pessoal' and type = 'saida') then
      raise exception 'Escolha a categoria do gasto pessoal.';
    end if;
    select id into v_cat from categories where scope = 'harmonize' and type = 'saida' and name = 'Retiradas' limit 1;
    -- A retirada já cria a entrada "Retirada da Harmonize" no Pessoal (gatilho espelhar_retirada).
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, notes, created_by)
    values ('saida', v_cat, 'Permuta: ' || v_desc || ' (' || v_nome || ')', v_valor, 'permuta', p_data, 'harmonize', p_client_id,
            'Permuta pessoal', auth.uid())
    returning id into v_tx;
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
    values ('saida', p_categoria_pessoal, v_desc || ' (permuta com ' || v_nome || ')', v_valor, 'permuta', p_data, 'pessoal',
            'Permuta pessoal', auth.uid())
    returning id into v_tx_pessoal;
  end if;

  insert into creditos_cliente (client_id, tipo, quantidade, origem, transaction_id, transaction_extra_id, descricao, data)
  values (p_client_id, 'valor', v_valor, 'permuta', v_tx, v_tx_pessoal, 'Permuta: ' || v_desc, p_data);

  if p_rental_id is not null then
    select coalesce(saldo, 0) into v_saldo from rentals_situacao_pagamento where rental_id = p_rental_id;
    v_usar := least(v_valor, greatest(coalesce(v_saldo, 0), 0));
    if v_usar > 0 then
      perform usar_credito_valor(p_rental_id, v_usar, p_data);
    end if;
  end if;

  perform registrar_movimentacao('criado', 'transactions', v_tx, 'Permuta: ' || v_desc || ' (' || v_nome || ')',
    jsonb_build_object('client_id', p_client_id, 'valor', v_valor, 'destino', p_destino, 'usado_na_locacao', v_usar));

  return jsonb_build_object('transacao_id', v_tx, 'usado', v_usar, 'credito', v_valor - v_usar);
end;
$$;

-- Apagou a permuta (a saída da Harmonize leva a linha do crédito junto): o gasto pessoal vai também.
create or replace function public.creditos_apagar_gasto_pessoal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.transaction_extra_id is not null then
    delete from transactions where id = old.transaction_extra_id;
  end if;
  return null;
end;
$$;
drop trigger if exists trg_creditos_apagar_gasto_pessoal on public.creditos_cliente;
create trigger trg_creditos_apagar_gasto_pessoal after delete on public.creditos_cliente
  for each row execute function public.creditos_apagar_gasto_pessoal();

revoke execute on function public.gravar_contagens_locacao(uuid, jsonb, integer) from public, anon, authenticated;
grant execute on function public.gravar_contagens_locacao(uuid, jsonb, integer) to service_role;
revoke execute on function public.registrar_contagens_locacao(uuid, jsonb, integer) from public, anon;
grant execute on function public.registrar_contagens_locacao(uuid, jsonb, integer) to authenticated, service_role;
revoke execute on function public.corrigir_contagens_locacao(uuid, jsonb, integer) from public, anon;
grant execute on function public.corrigir_contagens_locacao(uuid, jsonb, integer) to authenticated, service_role;
revoke execute on function public.registrar_permuta(uuid, numeric, text, text, uuid, uuid, date) from public, anon;
grant execute on function public.registrar_permuta(uuid, numeric, text, text, uuid, uuid, date) to authenticated, service_role;
revoke execute on function public.creditos_apagar_gasto_pessoal() from public, anon, authenticated;

-- ============================================================
-- PORTAL DA CLIENTE: VALIDADE DE 60 DIAS
--
-- STATUS: AGUARDANDO O DONO
--
-- Regra do dono (16/10/2026): ao liberar o acesso, a cliente ganha 60 dias;
-- cada agendamento de HIPRO (locação ou reserva não cancelada, fora teste)
-- prorroga até 45 dias depois da data do atendimento (reserva futura já
-- conta). Vale o maior prazo. Passou, trava sozinho: ela vê o aviso para
-- falar com a Harmonize. O dono também libera à mão na ficha ("Liberar por
-- mais 60 dias" = clients.portal_liberado_ate). Os planejamentos continuam
-- guardados; só ficam escondidos enquanto travado.
-- ============================================================

alter table public.clients add column if not exists portal_liberado_ate date;
comment on column public.clients.portal_liberado_ate is
  'Portal do Planejador liberado até esta data (60 dias ao criar o acesso ou pelo botão; além de 45 dias depois de cada atendimento).';

-- Último dia com atendimento de HIPRO da cliente (locação ou reserva não cancelada; a futura também).
create or replace function public.portal_ultimo_atendimento(p_client_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select max(d) from (
    select coalesce(r.event_date_end, r.event_date) as d
      from rentals r
     where r.client_id = p_client_id and r.status::text <> 'cancelada' and not coalesce(r.is_test, false)
    union all
    select coalesce(ce.date_end, ce.date_start)
      from calendar_events ce
     where ce.client_id = p_client_id and ce.status::text <> 'cancelada' and not coalesce(ce.is_test, false)
       and ce.event_type::text in ('hipro_1', 'hipro_2')
  ) x;
$$;

-- Até quando o portal fica aberto: último atendimento + 45 dias ou a liberação (60 dias), o que for maior.
create or replace function public.portal_valido_ate(p_client_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select nullif(greatest(
    coalesce(portal_ultimo_atendimento(p_client_id) + 45, '-infinity'::date),
    coalesce((select portal_liberado_ate from clients where id = p_client_id), '-infinity'::date)
  ), '-infinity'::date);
$$;

-- Cliente do login, só quando o portal está dentro da validade (vale para a
-- política de leitura e para salvar/excluir planejamentos).
create or replace function public.cliente_do_usuario()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select p.cliente_id from profiles p
   where p.id = auth.uid() and p.active and p.cliente_id is not null
     and coalesce(portal_valido_ate(p.cliente_id) >= hoje_local(), false);
$$;

-- Situação do portal para a tela da própria cliente (mesmo travada).
create or replace function public.portal_situacao()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'ativo', p.active and coalesce(portal_valido_ate(p.cliente_id) >= hoje_local(), false),
           'desligado', not p.active,
           'ultimo_atendimento', portal_ultimo_atendimento(p.cliente_id),
           'valido_ate', portal_valido_ate(p.cliente_id))
    from profiles p
   where p.id = auth.uid() and p.cliente_id is not null;
$$;

-- Para a ficha (dono): último atendimento, liberação manual e validade.
create or replace function public.portal_validade_cliente(p_client_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão.';
  end if;
  return jsonb_build_object(
    'ultimo_atendimento', portal_ultimo_atendimento(p_client_id),
    'liberado_ate', (select portal_liberado_ate from clients where id = p_client_id),
    'valido_ate', portal_valido_ate(p_client_id),
    'ativo', coalesce(portal_valido_ate(p_client_id) >= hoje_local(), false));
end;
$$;

create or replace function public.liberar_portal_cliente(p_client_id uuid, p_dias integer default 60)
returns date
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ate date := hoje_local() + greatest(1, least(coalesce(p_dias, 60), 365));
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador libera acessos.';
  end if;
  update clients set portal_liberado_ate = v_ate where id = p_client_id;
  if not found then raise exception 'Cliente não encontrada.'; end if;
  perform registrar_movimentacao('editado', 'cliente', p_client_id, descrever_registro('clients', p_client_id),
    jsonb_build_object('acao_detalhada', 'Acesso ao Planejador liberado até ' || to_char(v_ate, 'DD/MM/YYYY')));
  return v_ate;
end;
$$;

-- Criar o acesso já dá os primeiros 60 dias.
create or replace function public.liberar_acesso_planejador(p_email text, p_client_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_email text := lower(trim(p_email));
  v_nome text;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador libera acessos.';
  end if;
  select coalesce(nullif(btrim(display_name), ''), name) into v_nome from clients where id = p_client_id;
  if v_nome is null then
    raise exception 'Cliente não encontrada.';
  end if;
  select id into v_id from auth.users where lower(email) = v_email;
  if v_id is null then
    raise exception 'Não achei um login com o e-mail %. Crie o login primeiro.', v_email;
  end if;
  if v_id = auth.uid() then
    raise exception 'Esse é o seu próprio login.';
  end if;
  if exists (select 1 from profiles where id = v_id and cliente_id is null and active) then
    raise exception 'Esse login já tem acesso ao sistema da Harmonize. Use outro e-mail para a cliente.';
  end if;

  insert into profiles (id, name, email, is_admin, active, somente_leitura, permissions, cliente_id)
  values (v_id, v_nome, v_email, false, true, false, '{}'::jsonb, p_client_id)
  on conflict (id) do update
    set name = excluded.name, email = excluded.email, is_admin = false, active = true,
        somente_leitura = false, permissions = '{}'::jsonb, cliente_id = excluded.cliente_id;

  -- Primeiros 60 dias contados da liberação (depois, cada agendamento prorroga 45).
  update clients set portal_liberado_ate = greatest(coalesce(portal_liberado_ate, hoje_local()), hoje_local() + 60) where id = p_client_id;

  perform registrar_movimentacao('editado', 'cliente', p_client_id, 'Acesso ao Planejador liberado (' || v_email || ')',
    jsonb_build_object('usuario_id', v_id));
  return v_id;
end;
$$;

revoke execute on function public.portal_ultimo_atendimento(uuid) from public, anon;
grant execute on function public.portal_ultimo_atendimento(uuid) to authenticated, service_role;
revoke execute on function public.portal_valido_ate(uuid) from public, anon;
grant execute on function public.portal_valido_ate(uuid) to authenticated, service_role;
revoke execute on function public.cliente_do_usuario() from public, anon;
grant execute on function public.cliente_do_usuario() to authenticated, service_role;
revoke execute on function public.portal_situacao() from public, anon;
grant execute on function public.portal_situacao() to authenticated, service_role;
revoke execute on function public.portal_validade_cliente(uuid) from public, anon;
grant execute on function public.portal_validade_cliente(uuid) to authenticated, service_role;
revoke execute on function public.liberar_portal_cliente(uuid, integer) from public, anon;
grant execute on function public.liberar_portal_cliente(uuid, integer) to authenticated, service_role;
revoke execute on function public.liberar_acesso_planejador(text, uuid) from public, anon;
grant execute on function public.liberar_acesso_planejador(text, uuid) to authenticated, service_role;

-- ============================================================
-- TROCA DE PONTEIRA DURANTE O ATENDIMENTO (antes de finalizar)
--
-- STATUS: AGUARDANDO O DONO
--
-- Na reserva, o dono já grava a contagem inicial (calendar_events.contagem_inicial).
-- Quando troca a ponteira no meio do atendimento, grava agora o disparo final
-- da ponteira que saiu (somar ou gerar crédito) e a contagem inicial da nova.
-- As contagens fechadas ficam em reserva_contagens; contagem_inicial passa a
-- ser a da ponteira atual (contagem_aplicador_id). Na finalização tudo vem
-- preenchido e vai para locacao_contagens.
-- ============================================================

alter table public.calendar_events add column if not exists contagem_aplicador_id uuid references public.aplicadores(id) on delete set null;
comment on column public.calendar_events.contagem_aplicador_id is
  'Ponteira em uso na reserva (a da contagem_inicial atual).';

create table if not exists public.reserva_contagens (
  id uuid primary key default gen_random_uuid(),
  calendar_event_id uuid not null references public.calendar_events(id) on delete cascade,
  ordem smallint not null check (ordem between 1 and 10),
  inicial bigint not null check (inicial >= 0),
  final bigint not null,
  gera_credito boolean not null default false,
  aplicador_id uuid references public.aplicadores(id) on delete set null,
  created_at timestamptz not null default now(),
  check (final > inicial),
  unique (calendar_event_id, ordem)
);
alter table public.reserva_contagens enable row level security;
create policy "reserva_contagens_select" on public.reserva_contagens for select
  using (has_module_permission('agenda') or has_module_permission('financeiro'));
grant select on public.reserva_contagens to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.reserva_contagens for each statement execute function public.bloquear_somente_leitura();
comment on table public.reserva_contagens is
  'Contagens já fechadas de uma reserva (troca de ponteira antes de finalizar). Escrita só por trocar_ponteira_reserva/desfazer_troca_ponteira_reserva.';

create or replace function public.trocar_ponteira_reserva(
  p_event_id uuid,
  p_final_atual bigint,
  p_gera_credito boolean,
  p_inicial_nova bigint,
  p_aplicador_novo uuid default null,
  p_registrar_troca boolean default true
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ev record;
  v_ini bigint;
  v_fim bigint;
  v_ordem int;
  v_montado uuid;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar agendamentos.';
  end if;
  select id, status::text as status, rental_id, equipment_id, contagem_inicial, contagem_aplicador_id, date_start
    into v_ev from calendar_events where id = p_event_id;
  if v_ev.id is null then raise exception 'Agendamento não encontrado.'; end if;
  if v_ev.equipment_id is null then raise exception 'Só reservas de equipamento têm contagem.'; end if;
  if v_ev.status = 'cancelada' then raise exception 'Este agendamento está cancelado.'; end if;
  if v_ev.rental_id is not null then raise exception 'Esta reserva já foi finalizada.'; end if;
  if v_ev.contagem_inicial is null then raise exception 'Grave antes a contagem inicial da ponteira atual.'; end if;
  if p_final_atual is null or p_final_atual < 0 or p_inicial_nova is null or p_inicial_nova < 0 then
    raise exception 'Preencha o disparo final da ponteira atual e a contagem inicial da nova.';
  end if;
  v_ini := least(v_ev.contagem_inicial, p_final_atual);
  v_fim := greatest(v_ev.contagem_inicial, p_final_atual);
  if v_fim = v_ini then raise exception 'O disparo final é igual à contagem inicial.'; end if;
  if p_aplicador_novo is not null and not exists (select 1 from aplicadores where id = p_aplicador_novo and ativo) then
    raise exception 'Ponteira nova não encontrada.';
  end if;

  select coalesce(max(ordem), 0) + 1 into v_ordem from reserva_contagens where calendar_event_id = p_event_id;
  if v_ordem > 9 then raise exception 'Limite de trocas de ponteira atingido.'; end if;
  insert into reserva_contagens (calendar_event_id, ordem, inicial, final, gera_credito, aplicador_id)
  values (p_event_id, v_ordem, v_ini, v_fim, coalesce(p_gera_credito, false), v_ev.contagem_aplicador_id);

  update calendar_events
     set contagem_inicial = p_inicial_nova,
         contagem_inicial_em = now(),
         contagem_aplicador_id = p_aplicador_novo
   where id = p_event_id;

  -- A ponteira nova passa a ficar montada no HIPRO (desgaste por aplicador).
  if p_aplicador_novo is not null and coalesce(p_registrar_troca, true) then
    select aplicador_id into v_montado from aplicador_montagens where equipment_id = v_ev.equipment_id and ate is null;
    if v_montado is distinct from p_aplicador_novo then
      perform montar_aplicador(p_aplicador_novo, v_ev.equipment_id, least(hoje_local(), v_ev.date_start));
    end if;
  end if;

  perform registrar_movimentacao('editado', 'calendar_events', p_event_id, descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('acao_detalhada', 'Troca de ponteira: contagem ' || v_ordem || ' fechada (' || v_ini || ' a ' || v_fim || ')'
                         || case when p_gera_credito then ', vira crédito' else '' end,
                       'inicial_nova', p_inicial_nova));
end;
$$;

-- Desfaz a última troca (gravou errado): a contagem fechada volta a ser a atual.
create or replace function public.desfazer_troca_ponteira_reserva(p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ult record;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar agendamentos.';
  end if;
  if exists (select 1 from calendar_events where id = p_event_id and rental_id is not null) then
    raise exception 'Esta reserva já foi finalizada.';
  end if;
  select * into v_ult from reserva_contagens where calendar_event_id = p_event_id order by ordem desc limit 1;
  if v_ult.id is null then raise exception 'Não há troca de ponteira para desfazer.'; end if;
  delete from reserva_contagens where id = v_ult.id;
  update calendar_events
     set contagem_inicial = v_ult.inicial, contagem_inicial_em = now(), contagem_aplicador_id = v_ult.aplicador_id
   where id = p_event_id;
  perform registrar_movimentacao('editado', 'calendar_events', p_event_id, descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('acao_detalhada', 'Troca de ponteira desfeita (contagem ' || v_ult.ordem || ')'));
end;
$$;

revoke execute on function public.trocar_ponteira_reserva(uuid, bigint, boolean, bigint, uuid, boolean) from public, anon;
grant execute on function public.trocar_ponteira_reserva(uuid, bigint, boolean, bigint, uuid, boolean) to authenticated, service_role;
revoke execute on function public.desfazer_troca_ponteira_reserva(uuid) from public, anon;
grant execute on function public.desfazer_troca_ponteira_reserva(uuid) to authenticated, service_role;


-- ============================================================
-- FORMULÁRIO DE CADASTRO PARA A CLIENTE PREENCHER (acesso ao Planejador)
--
-- STATUS: AGUARDANDO O DONO
--
-- O dono gera um link (convite com token, vale 14 dias, uso único) e manda
-- no WhatsApp. A cliente abre /cadastro/<token>, preenche os dados e cria a
-- senha. A Edge Function "cadastro-cliente" (sem login, confere o token) cria
-- o login e chama convite_cadastro_receber: se o convite é de uma cliente,
-- ou o WhatsApp bate com um cadastro, atualiza esse cadastro (o mesmo
-- registro, então locações, pagamentos e planejamentos continuam com ela; o
-- que havia antes fica em convites_cadastro.antes e nas movimentações). Sem
-- cadastro parecido, cria um novo. O dono recebe aviso no celular e só toca
-- em "Liberar acesso" (liberar_acesso_planejador com o e-mail do login).
-- ============================================================

create table if not exists public.convites_cadastro (
  id uuid primary key default gen_random_uuid(),
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  client_id uuid references public.clients(id) on delete set null,
  criado_por uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  expira_em timestamptz not null default now() + interval '14 days',
  preenchido_em timestamptz,
  dados jsonb,
  antes jsonb,
  resultado_client_id uuid references public.clients(id) on delete set null,
  cadastro_novo boolean,
  email_login text
);
create index if not exists convites_cadastro_resultado_idx on public.convites_cadastro (resultado_client_id) where preenchido_em is not null;
alter table public.convites_cadastro enable row level security;
create policy "convites_cadastro_select" on public.convites_cadastro for select using (has_module_permission('clientes'));
grant select on public.convites_cadastro to authenticated;
create trigger trg_somente_leitura before insert or update or delete on public.convites_cadastro for each statement execute function public.bloquear_somente_leitura();
comment on table public.convites_cadastro is
  'Links de cadastro que a cliente preenche sozinha (/cadastro/<token>). dados = o que ela mandou; antes = como estava o cadastro que foi atualizado.';

-- Dono gera o link. Para uma cliente, reaproveita o link ainda aberto dela.
create or replace function public.criar_convite_cadastro(p_client_id uuid default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  if p_client_id is not null then
    if not exists (select 1 from clients where id = p_client_id) then raise exception 'Cliente não encontrada.'; end if;
    select token into v_token from convites_cadastro
     where client_id = p_client_id and preenchido_em is null and expira_em > now()
     order by created_at desc limit 1;
    if v_token is not null then return v_token; end if;
  end if;
  insert into convites_cadastro (client_id) values (p_client_id) returning token into v_token;
  return v_token;
end;
$$;

-- Para a página do formulário (pela Edge Function): o link vale? e o que já se sabe dela.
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
    when cv.expira_em <= now() then jsonb_build_object('valido', false, 'motivo', 'Este link venceu. Peça um novo para a Harmonize.')
    else jsonb_build_object('valido', true,
           'tratamento', c.treatment, 'nome_exibicao', c.display_name, 'whatsapp', c.whatsapp, 'email', c.email)
  end
  from (select 1) x
  left join convites_cadastro cv on cv.token = p_token
  left join clients c on c.id = cv.client_id;
$$;

-- Recebe o formulário (só a Edge Function chama, como service_role).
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

  -- Quem é: a cliente do link; senão, o mesmo WhatsApp (11 ou 10 dígitos finais; 8 se só um bater).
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
                              'city', city, 'state', state)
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
      state = coalesce(v_uf, state)
    where id = v_client;
  else
    v_novo := true;
    insert into clients (name, treatment, display_name, whatsapp, email, document, clinic_name, address, city, state, origem, stage)
    values (v_nome, v_trat, v_exib, v_whats, v_email, v_doc, v_clinica, v_end, v_cidade, v_uf, 'formulario', 'lead')
    returning id into v_client;
  end if;

  update convites_cadastro set
    preenchido_em = now(), dados = p_dados, antes = v_antes, resultado_client_id = v_client,
    cadastro_novo = v_novo, email_login = lower(nullif(btrim(p_email_login), ''))
  where id = v_cv.id;

  perform registrar_movimentacao(case when v_novo then 'criado' else 'editado' end, 'cliente', v_client,
    'Cadastro preenchido pela cliente (formulário do Planejador)',
    jsonb_build_object('antes', v_antes, 'depois', p_dados - 'senha', 'convite_id', v_cv.id));

  return jsonb_build_object('client_id', v_client, 'nome', coalesce(v_exib, v_nome), 'tratamento', v_trat, 'novo', v_novo);
end;
$$;

revoke execute on function public.criar_convite_cadastro(uuid) from public, anon;
grant execute on function public.criar_convite_cadastro(uuid) to authenticated, service_role;
revoke execute on function public.convite_cadastro_abrir(text) from public, anon, authenticated;
grant execute on function public.convite_cadastro_abrir(text) to service_role;
revoke execute on function public.convite_cadastro_receber(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.convite_cadastro_receber(text, jsonb, text) to service_role;

-- ------------------------------------------------------------
-- ASSISTENTE DO PESSOAL, migration 2026-10-17-assistente-pessoal.sql
-- ------------------------------------------------------------
alter table public.assistente_memoria
  add column if not exists escopo text not null default 'harmonize';
alter table public.assistente_conversas
  add column if not exists escopo text not null default 'harmonize';

alter table public.assistente_memoria drop constraint if exists assistente_memoria_escopo_check;
alter table public.assistente_memoria
  add constraint assistente_memoria_escopo_check check (escopo in ('harmonize', 'pessoal'));
alter table public.assistente_conversas drop constraint if exists assistente_conversas_escopo_check;
alter table public.assistente_conversas
  add constraint assistente_conversas_escopo_check check (escopo in ('harmonize', 'pessoal'));

create index if not exists assistente_conversas_escopo_idx
  on public.assistente_conversas (user_id, escopo, updated_at desc);

-- Orçamento mensal por categoria (só gastos pessoais).
create table if not exists public.orcamentos_pessoais (
  id uuid primary key default gen_random_uuid(),
  categoria text not null check (length(trim(categoria)) between 1 and 80),
  limite numeric(12,2) not null check (limite > 0),
  created_at timestamptz not null default now()
);
create unique index if not exists orcamentos_pessoais_categoria_uk
  on public.orcamentos_pessoais (lower(trim(categoria)));

comment on table public.orcamentos_pessoais is
  'Limite mensal de gasto por categoria do Pessoal. Escrito só por salvar_orcamento_pessoal.';

alter table public.orcamentos_pessoais enable row level security;
drop policy if exists "orcamentos_pessoais_select" on public.orcamentos_pessoais;
create policy "orcamentos_pessoais_select" on public.orcamentos_pessoais for select
  using (has_module_permission('pessoal'));
grant select on public.orcamentos_pessoais to authenticated;

drop trigger if exists trg_somente_leitura on public.orcamentos_pessoais;
create trigger trg_somente_leitura before insert or update or delete on public.orcamentos_pessoais
  for each statement execute function public.bloquear_somente_leitura();

-- Define (ou troca) o limite de uma categoria; limite nulo ou zero remove.
create or replace function public.salvar_orcamento_pessoal(p_categoria text, p_limite numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cat text := trim(coalesce(p_categoria, ''));
  v_id uuid;
begin
  if not has_module_permission('pessoal') then
    raise exception 'Sem permissão para mexer no orçamento pessoal.';
  end if;
  if v_cat = '' then
    raise exception 'Informe a categoria.';
  end if;

  if p_limite is null or p_limite <= 0 then
    delete from orcamentos_pessoais where lower(trim(categoria)) = lower(v_cat) returning id into v_id;
    if v_id is not null then
      perform public.registrar_movimentacao('excluido', 'orcamentos_pessoais', v_id, 'Orçamento pessoal: ' || v_cat, '{}'::jsonb);
    end if;
    return;
  end if;

  update orcamentos_pessoais set limite = p_limite, categoria = v_cat
   where lower(trim(categoria)) = lower(v_cat)
   returning id into v_id;
  if v_id is null then
    insert into orcamentos_pessoais (categoria, limite) values (v_cat, p_limite) returning id into v_id;
    perform public.registrar_movimentacao('criado', 'orcamentos_pessoais', v_id, 'Orçamento pessoal: ' || v_cat, jsonb_build_object('limite', p_limite));
  else
    perform public.registrar_movimentacao('editado', 'orcamentos_pessoais', v_id, 'Orçamento pessoal: ' || v_cat, jsonb_build_object('limite', p_limite));
  end if;
end;
$$;

revoke execute on function public.salvar_orcamento_pessoal(text, numeric) from public, anon;
grant execute on function public.salvar_orcamento_pessoal(text, numeric) to authenticated, service_role;

-- ------------------------------------------------------------
-- IMPORTAR FATURA DO CARTÃO, migration 2026-10-18-importar-fatura-cartao.sql
-- ------------------------------------------------------------
alter table public.transactions add column if not exists importacao_chave text;

create unique index if not exists transactions_importacao_uk
  on public.transactions (cartao_id, importacao_chave)
  where importacao_chave is not null;

-- transactions_contabilizaveis usa select *: recriar para trazer a coluna nova.
create or replace view public.transactions_contabilizaveis
with (security_invoker = true) as
select t.*
from public.transactions t
where t.is_test = false
  and (
    t.client_id is null
    or not exists (
      select 1 from public.clients c
      where c.id = t.client_id and c.excluir_financeiro
    )
  )
  and (
    t.rental_id is null
    or exists (
      select 1
      from public.rentals r
      where r.id = t.rental_id
        and r.status <> 'cancelada'
    )
  );

-- Grava de uma vez as compras lidas da fatura. Cada item:
--   chave, grupo, data, valor, descricao, fatura_ref ('AAAA-MM'),
--   parcela_num e parcelas_total (opcionais), category_id (opcional).
-- Item cuja chave já existe no cartão é pulado, com uma exceção: parcela que o banco
-- trouxe para uma fatura anterior à que estava lançada (antecipação das parcelas, que
-- dá desconto) é movida para essa fatura, com o valor novo. Parcelas da mesma compra
-- (mesmo grupo) ficam juntas, para "Apagar compra" apagar todas.
create or replace function public.importar_compras_cartao(p_cartao_id uuid, p_itens jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cartao record;
  v_item jsonb;
  v_ins int := 0;
  v_rep int := 0;
  v_mov int := 0;
  v_novo boolean;
  v_cat uuid;
  v_valor numeric;
  v_data date;
  v_desc text;
  v_pn int;
  v_pt int;
  v_pag boolean;
  v_cat_pag uuid;
begin
  select * into v_cartao from cartoes where id = p_cartao_id;
  if v_cartao.id is null then
    raise exception 'Cartão não encontrado.';
  end if;
  if (v_cartao.scope = 'harmonize' and not has_module_permission('financeiro'))
     or (v_cartao.scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para lançar neste cartão.';
  end if;
  select id into v_cat_pag from categories where name = 'Pagamento de fatura' and scope = v_cartao.scope and type = 'saida' limit 1;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Nada para importar.';
  end if;
  if jsonb_array_length(p_itens) > 800 then
    raise exception 'Muitas linhas de uma vez (máximo 800).';
  end if;

  for v_item in select * from jsonb_array_elements(p_itens) loop
    v_valor := (v_item->>'valor')::numeric;
    v_data := (v_item->>'data')::date;
    v_desc := left(nullif(trim(v_item->>'descricao'), ''), 200);
    v_cat := nullif(v_item->>'category_id', '')::uuid;
    v_pn := nullif(v_item->>'parcela_num', '')::int;
    v_pt := nullif(v_item->>'parcelas_total', '')::int;
    v_pag := coalesce(v_item->>'tipo', 'compra') = 'pagamento';
    if v_pag then
      -- Pagamento de fatura feito no banco: igual ao "Pagar fatura" (sai do saldo, fora do resultado).
      v_desc := 'Fatura ' || v_cartao.nome || ' ' || substr(coalesce(v_item->>'fatura_ref', ''), 6, 2) || '/' || substr(coalesce(v_item->>'fatura_ref', ''), 1, 4);
      v_cat := v_cat_pag;
    end if;

    if v_valor is null or v_valor <= 0 then
      raise exception 'Valor inválido na linha %.', coalesce(v_desc, '?');
    end if;
    if v_desc is null then
      raise exception 'Linha sem descrição.';
    end if;
    if coalesce(v_item->>'fatura_ref', '') !~ '^\d{4}-\d{2}$' then
      raise exception 'Fatura inválida na linha %.', v_desc;
    end if;
    if nullif(v_item->>'chave', '') is null or nullif(v_item->>'grupo', '') is null then
      raise exception 'Linha sem chave: %.', v_desc;
    end if;
    if not v_pag and v_cat is not null and not exists (select 1 from categories c where c.id = v_cat and c.scope = v_cartao.scope) then
      raise exception 'Categoria que não é deste lado, na linha %.', v_desc;
    end if;

    insert into transactions (
      type, category_id, description, amount, payment_method, date, scope, notes, created_by,
      cartao_id, cartao_mov, fatura_ref, parcela_num, parcelas_total, compra_grupo, importacao_chave
    ) values (
      'saida', v_cat, v_desc, v_valor, case when v_pag then 'pix'::payment_method_type else 'credito'::payment_method_type end,
      v_data, v_cartao.scope, 'Importado da fatura', auth.uid(),
      p_cartao_id, case when v_pag then 'pagamento' else 'compra' end, v_item->>'fatura_ref', v_pn, v_pt,
      case when v_pag then null else md5(p_cartao_id::text || '|' || (v_item->>'grupo'))::uuid end, v_item->>'chave'
    )
    on conflict (cartao_id, importacao_chave) where importacao_chave is not null do update
      set fatura_ref = excluded.fatura_ref, amount = excluded.amount, date = excluded.date
      where excluded.fatura_ref < transactions.fatura_ref
    returning (xmax = 0) into v_novo;
    if v_novo is null then
      v_rep := v_rep + 1;
    elsif v_novo then
      v_ins := v_ins + 1;
    else
      v_mov := v_mov + 1;
    end if;
  end loop;

  perform public.registrar_movimentacao(
    'criado', 'cartoes', p_cartao_id, 'Importação de fatura no cartão ' || v_cartao.nome,
    jsonb_build_object('inseridos', v_ins, 'repetidos', v_rep, 'movidos', v_mov)
  );
  return jsonb_build_object('inseridos', v_ins, 'repetidos', v_rep, 'movidos', v_mov);
end;
$$;

revoke execute on function public.importar_compras_cartao(uuid, jsonb) from public, anon;
grant execute on function public.importar_compras_cartao(uuid, jsonb) to authenticated, service_role;

-- ------------------------------------------------------------
-- DESFAZER IMPORTAÇÃO DE FATURA, migration 2026-10-18-desfazer-importacao-cartao.sql
-- ------------------------------------------------------------
create or replace function public.desfazer_importacao_cartao(
  p_cartao_id uuid,
  p_desde timestamptz default null,
  p_ate timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cartao record;
  v_qtd int;
  v_total numeric;
begin
  select * into v_cartao from cartoes where id = p_cartao_id;
  if v_cartao.id is null then
    raise exception 'Cartão não encontrado.';
  end if;
  if (v_cartao.scope = 'harmonize' and not has_module_permission('financeiro'))
     or (v_cartao.scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para mexer neste cartão.';
  end if;

  with apagadas as (
    delete from transactions
    where cartao_id = p_cartao_id
      and importacao_chave is not null
      and (p_desde is null or created_at >= p_desde)
      and (p_ate is null or created_at <= p_ate)
    returning amount
  )
  select count(*), coalesce(sum(amount), 0) into v_qtd, v_total from apagadas;

  perform public.registrar_movimentacao(
    'excluido', 'cartoes', p_cartao_id, 'Importação de fatura desfeita no cartão ' || v_cartao.nome,
    jsonb_build_object('lancamentos', v_qtd, 'total', v_total)
  );
  return jsonb_build_object('removidos', v_qtd, 'total', v_total);
end;
$$;

revoke execute on function public.desfazer_importacao_cartao(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.desfazer_importacao_cartao(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- ------------------------------------------------------------
-- COMPRA NO CARTÃO CONTA NO VENCIMENTO DA FATURA, migration 2026-10-18-cartao-conta-no-vencimento.sql
-- ------------------------------------------------------------
-- Compra no cartão conta no mês em que a fatura vence (decisão do dono, 18/10/2026).
-- A data (transactions.date) de cada compra/parcela passa a ser o vencimento da fatura
-- dela; o dia da compra fica em transactions.data_compra. Assim todas as telas que somam
-- por data (Lançamentos, Início, Relatórios, Dashboard, orçamentos) contam o cartão no
-- mês em que ele é pago, e a lista de Lançamentos mostra uma linha por fatura.
-- Vale para os cartões da Harmonize e do pessoal. Pagamento de fatura não muda.

alter table public.transactions add column if not exists data_compra date;

comment on column public.transactions.data_compra is
  'Compra no cartão: dia da compra (ou da parcela). A coluna date guarda o vencimento da fatura, que é quando o gasto conta.';

-- Gatilho: em compra de cartão, date = vencimento da fatura (fatura_ref + dia de vencimento
-- do cartão). Na inclusão, a data informada vira data_compra. Na edição, mudar a data
-- (sem mexer em data_compra) é mudar o dia da compra.
create or replace function public.transactions_data_do_cartao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_venc int;
begin
  if new.cartao_mov is distinct from 'compra' or new.cartao_id is null
     or coalesce(new.fatura_ref, '') !~ '^\d{4}-\d{2}$' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.data_compra := coalesce(new.data_compra, new.date);
  elsif new.data_compra is not distinct from old.data_compra and new.date is distinct from old.date then
    new.data_compra := new.date;
  end if;
  new.data_compra := coalesce(new.data_compra, new.date);
  select dia_vencimento into v_venc from cartoes where id = new.cartao_id;
  if v_venc is not null then
    new.date := public.dia_no_mes(split_part(new.fatura_ref, '-', 1)::int, split_part(new.fatura_ref, '-', 2)::int, v_venc);
  end if;
  return new;
end;
$$;

revoke execute on function public.transactions_data_do_cartao() from public, anon, authenticated;

drop trigger if exists trg_transactions_data_do_cartao on public.transactions;
create trigger trg_transactions_data_do_cartao
  before insert or update on public.transactions
  for each row execute function public.transactions_data_do_cartao();

-- Compras que já existem: guarda o dia da compra e passa a data para o vencimento.
update public.transactions
   set data_compra = date
 where cartao_mov = 'compra' and cartao_id is not null and data_compra is null;

-- transactions_contabilizaveis usa select *: recriar para trazer a coluna nova.
create or replace view public.transactions_contabilizaveis
with (security_invoker = true) as
select t.*
from public.transactions t
where t.is_test = false
  and (
    t.client_id is null
    or not exists (
      select 1 from public.clients c
      where c.id = t.client_id and c.excluir_financeiro
    )
  )
  and (
    t.rental_id is null
    or exists (
      select 1
      from public.rentals r
      where r.id = t.rental_id
        and r.status <> 'cancelada'
    )
  );

-- Cartão: mudar o dia de vencimento leva as compras para o novo dia.
create or replace function public.salvar_cartao(
  p_id uuid,
  p_nome text,
  p_scope scope_type,
  p_dia_fechamento int,
  p_dia_vencimento int,
  p_limite numeric default null,
  p_ativo boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_venc_antes int;
begin
  if (p_scope = 'harmonize' and not has_module_permission('financeiro'))
     or (p_scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para mexer nos cartões.';
  end if;
  if nullif(trim(p_nome), '') is null then
    raise exception 'Dê um nome ao cartão.';
  end if;
  if p_dia_fechamento not between 1 and 31 or p_dia_vencimento not between 1 and 31 then
    raise exception 'Dia de fechamento e de vencimento vão de 1 a 31.';
  end if;

  if p_id is null then
    insert into cartoes (nome, scope, dia_fechamento, dia_vencimento, limite, ativo)
    values (trim(p_nome), p_scope, p_dia_fechamento, p_dia_vencimento, p_limite, coalesce(p_ativo, true))
    returning id into v_id;
    perform public.registrar_movimentacao('criado', 'cartoes', v_id, 'Cartão ' || trim(p_nome), '{}'::jsonb);
  else
    select dia_vencimento into v_venc_antes from cartoes where id = p_id;
    update cartoes
       set nome = trim(p_nome), dia_fechamento = p_dia_fechamento, dia_vencimento = p_dia_vencimento,
           limite = p_limite, ativo = coalesce(p_ativo, true)
     where id = p_id
     returning id into v_id;
    if v_id is null then
      raise exception 'Cartão não encontrado.';
    end if;
    if v_venc_antes is distinct from p_dia_vencimento then
      -- O gatilho trg_transactions_data_do_cartao refaz a data de cada compra.
      update transactions set fatura_ref = fatura_ref where cartao_id = v_id and cartao_mov = 'compra';
    end if;
    perform public.registrar_movimentacao('editado', 'cartoes', v_id, 'Cartão ' || trim(p_nome), '{}'::jsonb);
  end if;
  return v_id;
end;
$$;

-- Importar fatura: parcela antecipada movida de fatura leva o dia da compra junto
-- (a data em si sai do gatilho, pelo vencimento da fatura nova).
create or replace function public.importar_compras_cartao(p_cartao_id uuid, p_itens jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cartao record;
  v_item jsonb;
  v_ins int := 0;
  v_rep int := 0;
  v_mov int := 0;
  v_novo boolean;
  v_cat uuid;
  v_valor numeric;
  v_data date;
  v_desc text;
  v_pn int;
  v_pt int;
  v_pag boolean;
  v_cat_pag uuid;
begin
  select * into v_cartao from cartoes where id = p_cartao_id;
  if v_cartao.id is null then
    raise exception 'Cartão não encontrado.';
  end if;
  if (v_cartao.scope = 'harmonize' and not has_module_permission('financeiro'))
     or (v_cartao.scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para lançar neste cartão.';
  end if;
  select id into v_cat_pag from categories where name = 'Pagamento de fatura' and scope = v_cartao.scope and type = 'saida' limit 1;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Nada para importar.';
  end if;
  if jsonb_array_length(p_itens) > 800 then
    raise exception 'Muitas linhas de uma vez (máximo 800).';
  end if;

  for v_item in select * from jsonb_array_elements(p_itens) loop
    v_valor := (v_item->>'valor')::numeric;
    v_data := (v_item->>'data')::date;
    v_desc := left(nullif(trim(v_item->>'descricao'), ''), 200);
    v_cat := nullif(v_item->>'category_id', '')::uuid;
    v_pn := nullif(v_item->>'parcela_num', '')::int;
    v_pt := nullif(v_item->>'parcelas_total', '')::int;
    v_pag := coalesce(v_item->>'tipo', 'compra') = 'pagamento';
    if v_pag then
      -- Pagamento de fatura feito no banco: igual ao "Pagar fatura" (sai do saldo, fora do resultado).
      v_desc := 'Fatura ' || v_cartao.nome || ' ' || substr(coalesce(v_item->>'fatura_ref', ''), 6, 2) || '/' || substr(coalesce(v_item->>'fatura_ref', ''), 1, 4);
      v_cat := v_cat_pag;
    end if;

    if v_valor is null or v_valor <= 0 then
      raise exception 'Valor inválido na linha %.', coalesce(v_desc, '?');
    end if;
    if v_desc is null then
      raise exception 'Linha sem descrição.';
    end if;
    if coalesce(v_item->>'fatura_ref', '') !~ '^\d{4}-\d{2}$' then
      raise exception 'Fatura inválida na linha %.', v_desc;
    end if;
    if nullif(v_item->>'chave', '') is null or nullif(v_item->>'grupo', '') is null then
      raise exception 'Linha sem chave: %.', v_desc;
    end if;
    if not v_pag and v_cat is not null and not exists (select 1 from categories c where c.id = v_cat and c.scope = v_cartao.scope) then
      raise exception 'Categoria que não é deste lado, na linha %.', v_desc;
    end if;

    insert into transactions (
      type, category_id, description, amount, payment_method, date, scope, notes, created_by,
      cartao_id, cartao_mov, fatura_ref, parcela_num, parcelas_total, compra_grupo, importacao_chave
    ) values (
      'saida', v_cat, v_desc, v_valor, case when v_pag then 'pix'::payment_method_type else 'credito'::payment_method_type end,
      v_data, v_cartao.scope, 'Importado da fatura', auth.uid(),
      p_cartao_id, case when v_pag then 'pagamento' else 'compra' end, v_item->>'fatura_ref', v_pn, v_pt,
      case when v_pag then null else md5(p_cartao_id::text || '|' || (v_item->>'grupo'))::uuid end, v_item->>'chave'
    )
    on conflict (cartao_id, importacao_chave) where importacao_chave is not null do update
      set fatura_ref = excluded.fatura_ref, amount = excluded.amount, data_compra = excluded.data_compra
      where excluded.fatura_ref < transactions.fatura_ref
    returning (xmax = 0) into v_novo;
    if v_novo is null then
      v_rep := v_rep + 1;
    elsif v_novo then
      v_ins := v_ins + 1;
    else
      v_mov := v_mov + 1;
    end if;
  end loop;

  perform public.registrar_movimentacao(
    'criado', 'cartoes', p_cartao_id, 'Importação de fatura no cartão ' || v_cartao.nome,
    jsonb_build_object('inseridos', v_ins, 'repetidos', v_rep, 'movidos', v_mov)
  );
  return jsonb_build_object('inseridos', v_ins, 'repetidos', v_rep, 'movidos', v_mov);
end;
$$;

revoke execute on function public.salvar_cartao(uuid, text, scope_type, int, int, numeric, boolean) from public, anon;
grant execute on function public.salvar_cartao(uuid, text, scope_type, int, int, numeric, boolean) to authenticated, service_role;
revoke execute on function public.importar_compras_cartao(uuid, jsonb) from public, anon;
grant execute on function public.importar_compras_cartao(uuid, jsonb) to authenticated, service_role;

-- ------------------------------------------------------------
-- AUDITORIA GERAL: SEGURANÇA E DINHEIRO, migration 2026-10-18-auditoria-seguranca-e-dinheiro.sql
-- ------------------------------------------------------------
-- Auditoria geral (18/10/2026): fecha brechas de acesso e corrige regras de dinheiro.
-- Nada aqui apaga ou altera dado existente: só políticas de acesso, funções e duas views.
--
-- Por que: o cadastro do Supabase Auth é aberto (o acesso de visualização e o portal da
-- cliente criam login pelo navegador), então qualquer pessoa consegue uma conta logada sem
-- permissão nenhuma. Toda política ou função que só olhava auth.uid() ficava aberta para ela.

-- ------------------------------------------------------------
-- 1. Lançamentos pessoais: a política antiga "transactions_rw_pessoal" (só created_by =
--    auth.uid()) deixava qualquer conta nova gravar lançamentos no Pessoal do dono, que
--    entravam no saldo e nos relatórios dele. As políticas certas (com a permissão
--    "pessoal") já existem; a antiga sai.
-- ------------------------------------------------------------
drop policy if exists "transactions_rw_pessoal" on public.transactions;

-- ------------------------------------------------------------
-- 2. Sem exclusão direta (a "leva E" de 24/09 nunca entrou no banco): as políticas "for all"
--    deixavam apagar cliente, locação, agenda, tarefa e lançamento direto pela API, sem
--    passar pelo delete_record_forever (só administrador, com registro em movimentações).
--    Nenhuma tela apaga essas tabelas direto (conferido no código), e as funções que apagam
--    são security definer, então nada muda no uso.
-- ------------------------------------------------------------
drop policy if exists "clients_rw" on public.clients;
drop policy if exists "clients_select" on public.clients;
drop policy if exists "clients_insert" on public.clients;
drop policy if exists "clients_update" on public.clients;
create policy "clients_select" on public.clients for select using (has_module_permission('clientes'));
create policy "clients_insert" on public.clients for insert with check (has_module_permission('clientes'));
create policy "clients_update" on public.clients for update
  using (has_module_permission('clientes')) with check (has_module_permission('clientes'));

drop policy if exists "rentals_rw" on public.rentals;
drop policy if exists "rentals_select" on public.rentals;
drop policy if exists "rentals_insert" on public.rentals;
drop policy if exists "rentals_update" on public.rentals;
create policy "rentals_select" on public.rentals for select using (has_module_permission('agenda'));
create policy "rentals_insert" on public.rentals for insert with check (has_module_permission('agenda'));
create policy "rentals_update" on public.rentals for update
  using (has_module_permission('agenda')) with check (has_module_permission('agenda'));

drop policy if exists "calendar_rw" on public.calendar_events;
drop policy if exists "calendar_select" on public.calendar_events;
drop policy if exists "calendar_insert" on public.calendar_events;
drop policy if exists "calendar_update" on public.calendar_events;
create policy "calendar_select" on public.calendar_events for select using (has_module_permission('agenda'));
create policy "calendar_insert" on public.calendar_events for insert with check (has_module_permission('agenda'));
create policy "calendar_update" on public.calendar_events for update
  using (has_module_permission('agenda')) with check (has_module_permission('agenda'));

drop policy if exists "mentoring_rw" on public.mentoring_events;
drop policy if exists "mentoring_select" on public.mentoring_events;
drop policy if exists "mentoring_insert" on public.mentoring_events;
drop policy if exists "mentoring_update" on public.mentoring_events;
create policy "mentoring_select" on public.mentoring_events for select using (has_module_permission('agenda'));
create policy "mentoring_insert" on public.mentoring_events for insert with check (has_module_permission('agenda'));
create policy "mentoring_update" on public.mentoring_events for update
  using (has_module_permission('agenda')) with check (has_module_permission('agenda'));

drop policy if exists "tasks_rw" on public.tasks;
drop policy if exists "tasks_select" on public.tasks;
drop policy if exists "tasks_insert" on public.tasks;
drop policy if exists "tasks_update" on public.tasks;
create policy "tasks_select" on public.tasks for select using (has_module_permission('clientes'));
create policy "tasks_insert" on public.tasks for insert with check (has_module_permission('clientes'));
create policy "tasks_update" on public.tasks for update
  using (has_module_permission('clientes')) with check (has_module_permission('clientes'));

drop policy if exists "transactions_rw_harmonize" on public.transactions;
drop policy if exists "transactions_select_harmonize" on public.transactions;
drop policy if exists "transactions_insert_harmonize" on public.transactions;
drop policy if exists "transactions_update_harmonize" on public.transactions;
create policy "transactions_select_harmonize" on public.transactions for select
  using (scope = 'harmonize' and has_module_permission('financeiro'));
create policy "transactions_insert_harmonize" on public.transactions for insert
  with check (scope = 'harmonize' and has_module_permission('financeiro'));
create policy "transactions_update_harmonize" on public.transactions for update
  using (scope = 'harmonize' and has_module_permission('financeiro'))
  with check (scope = 'harmonize' and has_module_permission('financeiro'));

-- ------------------------------------------------------------
-- 3. Avisos no celular: qualquer conta logada podia se inscrever e receber os resumos do
--    dono (nomes de clientes, dívidas, links de cobrança). Agora só quem usa o app.
--    Apagar a própria inscrição continua liberado.
-- ------------------------------------------------------------
drop policy if exists "push_inscricoes_insert" on public.push_inscricoes;
drop policy if exists "push_inscricoes_update" on public.push_inscricoes;
create policy "push_inscricoes_insert" on public.push_inscricoes for insert
  with check (user_id = auth.uid() and has_module_permission('dashboard'));
create policy "push_inscricoes_update" on public.push_inscricoes for update
  using (user_id = auth.uid()) with check (user_id = auth.uid() and has_module_permission('dashboard'));

-- Assistente e Cérebro: gravar só para quem usa o app (antes, qualquer conta gravava as próprias linhas).
drop policy if exists "assistente_memoria_insert" on public.assistente_memoria;
create policy "assistente_memoria_insert" on public.assistente_memoria for insert
  with check (user_id = auth.uid() and has_module_permission('dashboard'));
drop policy if exists "assistente_conversas_insert" on public.assistente_conversas;
create policy "assistente_conversas_insert" on public.assistente_conversas for insert
  with check (user_id = auth.uid() and has_module_permission('dashboard'));
drop policy if exists "assistente_uso_insert" on public.assistente_uso;
create policy "assistente_uso_insert" on public.assistente_uso for insert
  with check (user_id = auth.uid() and has_module_permission('dashboard'));
drop policy if exists "insights_insert" on public.insights;
create policy "insights_insert" on public.insights for insert
  with check (user_id = auth.uid() and has_module_permission('dashboard'));

-- ------------------------------------------------------------
-- 4. Geração de tarefas: security definer que apaga e cria tarefas, antes liberada para
--    qualquer conta logada. Agora exige a permissão "clientes" (mesma das tarefas).
-- ------------------------------------------------------------
create or replace function public.gerar_tarefas_agenda()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  s settings%rowtype;
  v_hoje date := public.hoje_local();
  v_total integer := 0;
  v_n integer;
begin
  if auth.uid() is null or not has_module_permission('clientes') then
    return 0;
  end if;

  select * into s from settings where id;
  if not found or coalesce(s.test_mode, false) then
    return 0;
  end if;

  -- 1) Confirmar presença: X dias antes de agendamento não confirmado.
  if s.tarefa_confirmacao_ativa then
    delete from tasks t
     using calendar_events ev
     where t.event_id = ev.id and t.type = 'confirmacao' and t.status = 'pendente'
       and (ev.confirmed or ev.status = 'cancelada' or ev.date_start < v_hoje
            or ev.date_start - s.dias_antes_confirmacao > v_hoje);

    insert into tasks (client_id, type, title, due_date, event_id)
    select ev.client_id, 'confirmacao',
           'Confirmar presença de ' || to_char(ev.date_start, 'DD/MM'),
           greatest(ev.date_start - s.dias_antes_confirmacao, v_hoje), ev.id
      from calendar_events ev
      join clients c on c.id = ev.client_id
     where ev.equipment_id is not null
       and ev.status <> 'cancelada'
       and not ev.confirmed
       and not ev.is_test and not c.is_test
       and ev.date_start >= v_hoje
       and ev.date_start - s.dias_antes_confirmacao <= v_hoje
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end if;

  -- 2) Pós-locação: X dias depois da locação (janela de 14 dias para trás,
  --    para a primeira execução não despejar o histórico antigo).
  if s.tarefa_pos_locacao_ativa then
    delete from tasks t
     using calendar_events ev
     where t.event_id = ev.id and t.type = 'pos_locacao' and t.status = 'pendente'
       and (ev.status = 'cancelada' or ev.no_show);

    insert into tasks (client_id, type, title, due_date, event_id)
    select ev.client_id, 'pos_locacao',
           'Pós-locação de ' || to_char(ev.date_start, 'DD/MM'),
           ev.date_start + s.dias_pos_locacao, ev.id
      from calendar_events ev
      join clients c on c.id = ev.client_id
     where ev.rental_id is not null
       and not ev.is_mentoria
       and ev.status <> 'cancelada'
       and not ev.no_show
       and not ev.is_test and not c.is_test
       and ev.date_start + s.dias_pos_locacao <= v_hoje
       and ev.date_start >= v_hoje - 14
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end if;

  -- 3) Cobrar taxa de reserva: pendente há X dias desde que a reserva foi criada.
  if s.tarefa_taxa_ativa then
    delete from tasks t
     using calendar_events ev
     where t.event_id = ev.id and t.type = 'cobranca_taxa' and t.status = 'pendente'
       and (ev.taxa_status <> 'pendente' or ev.status = 'cancelada' or ev.date_start < v_hoje);

    insert into tasks (client_id, type, title, due_date, event_id)
    select ev.client_id, 'cobranca_taxa',
           'Cobrar taxa de reserva (' || to_char(ev.date_start, 'DD/MM') || ')',
           (ev.created_at at time zone 'America/Sao_Paulo')::date + s.dias_cobranca_taxa, ev.id
      from calendar_events ev
      join clients c on c.id = ev.client_id
     where ev.taxa_status = 'pendente'
       and ev.status <> 'cancelada'
       and not ev.is_test and not c.is_test
       and ev.date_start >= v_hoje
       and (ev.created_at at time zone 'America/Sao_Paulo')::date + s.dias_cobranca_taxa <= v_hoje
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end if;

  return v_total;
end;
$$;

create or replace function public.gerar_tarefas_recontato()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ativo boolean;
  v_intervalo integer;
  v_teste boolean;
  v_hoje date := public.hoje_local();
  v_criadas integer := 0;
begin
  if auth.uid() is null or not has_module_permission('clientes') then
    return 0;
  end if;

  select recontato_automatico, recontato_intervalo_dias, test_mode
    into v_ativo, v_intervalo, v_teste
    from settings where id;

  if not coalesce(v_ativo, false) or coalesce(v_teste, false) then
    return 0;
  end if;

  delete from tasks t
   where t.type = 'recontato' and t.status = 'pendente'
     and exists (
       select 1 from calendar_events ev
        where ev.client_id = t.client_id
          and ev.status <> 'cancelada'
          and ev.equipment_id is not null
          and not ev.is_mentoria
          and ev.date_start >= v_hoje
     );

  insert into tasks (client_id, type, title, due_date)
  select c.id, 'recontato', 'Recontato com o cliente',
         greatest(
           coalesce((select max(r.event_date) from rentals r
                      where r.client_id = c.id and r.status <> 'cancelada' and r.event_date <= v_hoje),
                    date '0001-01-01'),
           coalesce((select max((t.completed_at at time zone 'America/Sao_Paulo')::date) from tasks t
                      where t.client_id = c.id and t.type = 'recontato' and t.status = 'concluida'),
                    date '0001-01-01'),
           (c.created_at at time zone 'America/Sao_Paulo')::date
         ) + v_intervalo
    from clients c
   where c.is_client
     and not c.is_test
     and not exists (
       select 1 from calendar_events ev
        where ev.client_id = c.id
          and ev.status <> 'cancelada'
          and ev.equipment_id is not null
          and not ev.is_mentoria
          and ev.date_start >= v_hoje
     )
     and not exists (
       select 1 from tasks t where t.client_id = c.id and t.type = 'recontato' and t.status = 'pendente'
     )
  on conflict do nothing;

  get diagnostics v_criadas = row_count;
  return v_criadas;
end;
$$;

-- ------------------------------------------------------------
-- 5. Acesso ao Planejador: um formulário preenchido com o e-mail de outra cliente fazia o
--    "Liberar acesso" mudar o login dela para esta ficha (ela perdia os planejamentos).
--    Agora recusa login que já é de outra cliente.
-- ------------------------------------------------------------
create or replace function public.liberar_acesso_planejador(p_email text, p_client_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_email text := lower(trim(p_email));
  v_nome text;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador libera acessos.';
  end if;
  select coalesce(nullif(btrim(display_name), ''), name) into v_nome from clients where id = p_client_id;
  if v_nome is null then
    raise exception 'Cliente não encontrada.';
  end if;
  select id into v_id from auth.users where lower(email) = v_email;
  if v_id is null then
    raise exception 'Não achei um login com o e-mail %. Crie o login primeiro.', v_email;
  end if;
  if v_id = auth.uid() then
    raise exception 'Esse é o seu próprio login.';
  end if;
  if exists (select 1 from profiles where id = v_id and cliente_id is null and active) then
    raise exception 'Esse login já tem acesso ao sistema da Harmonize. Use outro e-mail para a cliente.';
  end if;
  if exists (select 1 from profiles where id = v_id and cliente_id is not null and cliente_id <> p_client_id) then
    raise exception 'Esse e-mail já é o login de outra cliente. Confira o e-mail com ela antes de liberar.';
  end if;

  insert into profiles (id, name, email, is_admin, active, somente_leitura, permissions, cliente_id)
  values (v_id, v_nome, v_email, false, true, false, '{}'::jsonb, p_client_id)
  on conflict (id) do update
    set name = excluded.name, email = excluded.email, is_admin = false, active = true,
        somente_leitura = false, permissions = '{}'::jsonb, cliente_id = excluded.cliente_id;

  -- Primeiros 60 dias contados da liberação (depois, cada agendamento prorroga 45).
  update clients set portal_liberado_ate = greatest(coalesce(portal_liberado_ate, hoje_local()), hoje_local() + 60) where id = p_client_id;

  perform registrar_movimentacao('editado', 'cliente', p_client_id, 'Acesso ao Planejador liberado (' || v_email || ')',
    jsonb_build_object('usuario_id', v_id));
  return v_id;
end;
$$;

-- ------------------------------------------------------------
-- 6. Consulta do assistente: só quem usa a Harmonize (login de cliente do portal fora) e
--    mais funções que executam texto montado bloqueadas. A trava de verdade continua sendo
--    a RLS (security invoker) e a transação só leitura.
-- ------------------------------------------------------------
create or replace function public.assistente_consultar(p_sql text, p_limite integer default 200)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_sql text := btrim(regexp_replace(coalesce(p_sql, ''), ';\s*$', ''));
  v_limite integer := least(greatest(coalesce(p_limite, 200), 1), 5000);
  v_res jsonb;
begin
  if not exists (
    select 1 from profiles where id = auth.uid() and active and not somente_leitura and cliente_id is null
  ) then
    raise exception 'Sem acesso ao assistente.';
  end if;
  if v_sql !~* '^(select|with)\s' then
    raise exception 'Só consultas SELECT.';
  end if;
  if position(';' in v_sql) > 0 then
    raise exception 'Uma consulta por vez, sem ";".';
  end if;
  if v_sql ~* '(\mvault\M|\mauth\M|\mpg_|\mset_config\M|\mdblink|\mlo_|\mcurrent_setting\M|push_inscricoes|webauthn|alertas_segredos|formulario_segredo|\mcopy\M|\mquery_to_|\mtable_to_|\mxpath\M|\mdatabase_to_|\mschema_to_)' then
    raise exception 'Essa consulta usa algo que o assistente não pode ler.';
  end if;

  perform set_config('transaction_read_only', 'on', true);

  execute format(
    'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) q limit %s) t',
    v_sql, v_limite + 1
  ) into v_res;
  return v_res;
end;
$$;

-- ------------------------------------------------------------
-- 7. Saldo de crédito da cliente só para quem mexe na agenda; os auxiliares do portal só
--    são chamados por outras funções (security definer), então saem do authenticated.
-- ------------------------------------------------------------
create or replace function public.saldo_credito_cliente(p_client_id uuid, p_tipo text)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(c.quantidade), 0)
    from creditos_cliente c
    left join rentals r on r.id = c.rental_id
   where has_module_permission('agenda')
     and c.client_id = p_client_id and c.tipo = p_tipo
     and credito_conta(c.quantidade, c.origem, r.pago, r.status::text) = 'disponivel';
$$;

revoke execute on function public.portal_ultimo_atendimento(uuid) from authenticated;
revoke execute on function public.portal_valido_ate(uuid) from authenticated;

-- ------------------------------------------------------------
-- 8. Dinheiro: cancelar locação com pagamento parcial fazia o valor recebido sumir do caixa
--    (transactions_contabilizaveis tira lançamento de locação cancelada). Agora pede para
--    remover os pagamentos antes, como já era com a locação toda paga.
-- ------------------------------------------------------------
create or replace function public.cancelar_agendamento(p_event_id uuid, p_motivo text default null, p_no_show boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_status event_status_type;
  v_taxa text;
  v_descricao text;
  v_pago boolean;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para cancelar agendamentos.';
  end if;

  select rental_id, status, taxa_status into v_rental_id, v_status, v_taxa
    from calendar_events where id = p_event_id;

  if v_status is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_status = 'cancelada' then
    raise exception 'Este agendamento já está cancelado.';
  end if;

  if v_rental_id is not null then
    select pago into v_pago from rentals where id = v_rental_id;
    if v_pago then
      raise exception 'Esta locação já foi paga. Desfaça o pagamento antes de cancelar, para o caixa não ficar com receita de algo cancelado.';
    end if;
    if exists (select 1 from rental_payments where rental_id = v_rental_id) then
      raise exception 'Esta locação tem pagamento registrado. Remova os pagamentos antes de cancelar, senão o dinheiro recebido some do caixa.';
    end if;
  end if;

  v_descricao := public.descrever_registro('calendar_events', p_event_id);

  update calendar_events
     set status = 'cancelada',
         cancellation_reason = nullif(trim(p_motivo), ''),
         no_show = coalesce(p_no_show, false)
   where id = p_event_id;
  -- rentals.status/cancellation_reason/no_show são sincronizados sozinhos
  -- pelo trigger trg_sync_rental_from_calendar_event (leva R + S).

  if v_taxa = 'paga' then
    update calendar_events set taxa_status = 'perdida' where id = p_event_id;
    perform public.registrar_movimentacao(
      'taxa_perdida', 'calendar_events', p_event_id, v_descricao,
      jsonb_build_object('motivo', 'agendamento cancelado após a taxa ter sido paga')
    );
  end if;

  -- Leva O: taxa perdida deixa de contar como crédito, então o saldo da
  -- locação (se houver) precisa ser recalculado.
  if v_rental_id is not null then
    perform public.recalcular_pagamento_locacao(v_rental_id);
  end if;

  perform public.registrar_movimentacao(
    'cancelado', 'calendar_events', p_event_id, v_descricao,
    jsonb_build_object(
      'motivo', coalesce(nullif(trim(p_motivo), ''), 'não informado'),
      'no_show', coalesce(p_no_show, false),
      'taxa', coalesce(v_taxa, 'nao_aplica'),
      'status_anterior', v_status
    )
  );
end;
$$;

-- ------------------------------------------------------------
-- 9. Editar locação: mudar o valor não recalculava o "pago" (subir o valor de uma locação
--    paga deixava a dívida escondida de Pendências e do Receber). Agora recalcula, recusa
--    valor novo abaixo do que já foi recebido e deixa de mexer no lançamento antigo
--    rentals.transaction_id (não usado: nenhuma locação tem).
-- ------------------------------------------------------------
create or replace function public.update_rental(
  p_rental_id uuid,
  p_equipment_id uuid,
  p_event_date date,
  p_shots integer,
  p_calculated_value numeric,
  p_payment_method payment_method_type,
  p_status event_status_type,
  p_notes text default null,
  p_event_date_end date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_old_date date;
  v_old_status event_status_type;
  v_old_value numeric;
  v_descricao text;
  v_equipment_code equipment_code_type;
  v_date_end date;
  v_recebido numeric;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para editar locações';
  end if;

  if p_event_date_end is not null and p_event_date_end < p_event_date then
    raise exception 'A data final do período não pode ser antes da data inicial.';
  end if;
  v_date_end := coalesce(p_event_date_end, p_event_date);

  select client_id, event_date, status, calculated_value
    into v_client_id, v_old_date, v_old_status, v_old_value
    from rentals where id = p_rental_id;

  if v_client_id is null then
    raise exception 'Locação não encontrada (id %).', p_rental_id;
  end if;

  -- Leva S: cancelar por aqui pulava as regras de negócio (bloquear se
  -- já foi paga, taxa paga virar perdida, motivo/no-show). Uma locação
  -- que já estava cancelada continua podendo ser salva normalmente
  -- (outros campos), só a TRANSIÇÃO para cancelada é que é bloqueada.
  if p_status = 'cancelada' and v_old_status is distinct from 'cancelada' then
    raise exception 'Para cancelar uma locação, use o botão "Cancelar locação" (motivo e não comparecimento ficam registrados). Não é possível cancelar por aqui.';
  end if;

  -- Valor novo abaixo do que já entrou (pagamentos + taxa de reserva paga) deixaria a
  -- locação com saldo negativo. Só vale quando o valor muda.
  if p_calculated_value is distinct from v_old_value then
    select coalesce((select sum(valor) from rental_payments where rental_id = p_rental_id), 0)
         + coalesce((select sum(taxa_valor) from calendar_events where rental_id = p_rental_id and taxa_status = 'paga'), 0)
      into v_recebido;
    if round(p_calculated_value, 2) < round(v_recebido, 2) then
      raise exception 'O valor novo (R$ %) fica abaixo do que já foi recebido (R$ %). Remova ou corrija o pagamento antes.',
        to_char(p_calculated_value, 'FM999G990D00'), to_char(v_recebido, 'FM999G990D00');
    end if;
  end if;

  select code into v_equipment_code from equipments where id = p_equipment_id;
  if v_equipment_code is null then
    raise exception 'Equipamento não encontrado (id %).', p_equipment_id;
  end if;

  update rentals
  set equipment_id = p_equipment_id,
      event_date = p_event_date,
      event_date_end = p_event_date_end,
      shots = p_shots,
      calculated_value = p_calculated_value,
      payment_method = p_payment_method,
      status = p_status,
      notes = p_notes,
      rescheduled = rescheduled or (v_old_date is not null and v_old_date <> p_event_date)
  where id = p_rental_id;

  update calendar_events
  set event_type = v_equipment_code::text::calendar_event_type,
      equipment_id = p_equipment_id,
      date_start = p_event_date,
      date_end = v_date_end,
      value = p_calculated_value,
      status = p_status
  where rental_id = p_rental_id;

  -- O "pago" é calculado pelo saldo: valor novo pode abrir ou fechar a dívida.
  perform public.recalcular_pagamento_locacao(p_rental_id);

  v_descricao := public.descrever_registro('rentals', p_rental_id);

  if v_old_date is distinct from p_event_date then
    perform public.registrar_movimentacao(
      'reagendado', 'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'data_antiga', to_char(v_old_date, 'DD/MM/YYYY'),
        'data_nova',   to_char(p_event_date, 'DD/MM/YYYY')
      )
    );
  elsif v_old_status is distinct from p_status then
    perform public.registrar_movimentacao(
      case p_status
        when 'cancelada' then 'cancelado'
        when 'confirmada' then 'confirmado'
        else 'editado'
      end,
      'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'status_antigo', v_old_status::text,
        'status_novo',   p_status::text
      )
    );
  elsif v_old_value is distinct from p_calculated_value then
    perform public.registrar_movimentacao(
      'editado', 'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'valor_antigo', round(coalesce(v_old_value, 0), 2),
        'valor_novo',   round(coalesce(p_calculated_value, 0), 2)
      )
    );
  end if;
end;
$$;

-- ------------------------------------------------------------
-- 10. Taxa de reserva: a função aceitava qualquer mudança, então "Isentar" numa tela
--     desatualizada apagava o lançamento de uma taxa já recebida, e marcar "paga" de novo
--     trocava o valor. Agora só as passagens que fazem sentido:
--     paga <- pendente/nao_aplica; pendente <- nao_aplica/paga (desfazer o recebimento);
--     nao_aplica <- pendente; perdida <- paga.
-- ------------------------------------------------------------
create or replace function public.definir_taxa_agendamento(
  p_event_id uuid,
  p_status text,
  p_payment_method payment_method_type default 'pix',
  p_data date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status_atual text;
  v_transacao_id uuid;
  v_client_id uuid;
  v_client_name text;
  v_data_evento date;
  v_data_pagamento date := coalesce(p_data, public.hoje_local());
  v_categoria uuid;
  v_valor numeric;
  v_rental_id uuid;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar a taxa.';
  end if;

  if p_status not in ('nao_aplica', 'pendente', 'paga', 'perdida') then
    raise exception 'Estado de taxa inválido: %', p_status;
  end if;

  select ev.taxa_status, ev.taxa_transaction_id, ev.client_id, ev.date_start, c.name, ev.rental_id
    into v_status_atual, v_transacao_id, v_client_id, v_data_evento, v_client_name, v_rental_id
    from calendar_events ev
    left join clients c on c.id = ev.client_id
   where ev.id = p_event_id;

  if v_data_evento is null then
    raise exception 'Agendamento não encontrado.';
  end if;
  if p_status = 'perdida' and v_status_atual <> 'paga' then
    raise exception 'Só faz sentido marcar como perdida uma taxa que estava paga.';
  end if;
  if p_status = 'paga' and v_status_atual = 'paga' then
    raise exception 'Esta taxa já está recebida.';
  end if;
  if p_status = 'paga' and v_status_atual = 'perdida' then
    raise exception 'Esta taxa ficou com a Harmonize no cancelamento; não dá para receber de novo.';
  end if;
  if p_status = 'nao_aplica' and v_status_atual in ('paga', 'perdida') then
    raise exception 'A taxa já foi recebida. Desfaça o recebimento antes de isentar.';
  end if;
  if p_status = 'pendente' and v_status_atual = 'perdida' then
    raise exception 'Esta taxa ficou com a Harmonize no cancelamento.';
  end if;

  v_valor := public.valor_taxa_atual();

  if p_status = 'paga' and v_transacao_id is null then
    select id into v_categoria
      from categories
     where type = 'entrada' and name ilike 'Taxa%'
     limit 1;

    insert into transactions (
      type, category_id, description, amount, payment_method, date, scope, client_id, created_by
    )
    values (
      'entrada', v_categoria,
      'Taxa de compromisso - ' || coalesce(v_client_name, 'cliente'),
      v_valor, p_payment_method, v_data_pagamento, 'harmonize', v_client_id, auth.uid()
    )
    returning id into v_transacao_id;

  elsif p_status in ('nao_aplica', 'pendente') and v_transacao_id is not null then
    update calendar_events set taxa_transaction_id = null where id = p_event_id;
    delete from transactions where id = v_transacao_id;
    v_transacao_id := null;
  end if;

  update calendar_events
     set taxa_status = p_status,
         taxa_valor = case when p_status in ('paga', 'perdida', 'pendente') then v_valor else null end,
         taxa_transaction_id = v_transacao_id
   where id = p_event_id;

  if v_rental_id is not null then
    perform public.recalcular_pagamento_locacao(v_rental_id);
  end if;

  perform public.registrar_movimentacao(
    case p_status
      when 'paga'     then 'taxa_paga'
      when 'perdida'  then 'taxa_perdida'
      when 'pendente' then 'taxa_pendente'
      else 'taxa_isenta'
    end,
    'calendar_events', p_event_id,
    public.descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('taxa_status', p_status, 'taxa_valor', v_valor, 'data_recebimento', v_data_pagamento)
  );
end;
$$;

-- ------------------------------------------------------------
-- 11. Lucro: a view contava cliente marcado "fora do financeiro" e despesa de teste. Mesma
--     regra das outras somas (rentals_contabilizaveis e transações sem teste).
-- ------------------------------------------------------------
create or replace view public.rentals_lucro
with (security_invoker = true) as
select
  r.id as rental_id,
  r.client_id,
  c.name as cliente,
  r.event_date,
  r.calculated_value,
  r.valor_deslocamento,
  coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) as total_pago,
  coalesce((select sum(t.amount) from transactions t
             where t.rental_id = r.id and t.type = 'saida' and not t.is_test
               and (t.scope = 'harmonize' or t.conta_no_lucro)), 0) as total_despesas,
  r.calculated_value - coalesce((select sum(t.amount) from transactions t
             where t.rental_id = r.id and t.type = 'saida' and not t.is_test
               and (t.scope = 'harmonize' or t.conta_no_lucro)), 0) as lucro_liquido
from rentals r
left join clients c on c.id = r.client_id
where r.status <> 'cancelada' and r.is_test = false
  and not coalesce(c.excluir_financeiro, false);

-- View antiga que filtrava status 'realizada' (quase nunca gravado) e nenhuma tela usa.
drop view if exists public.locacoes_a_receber;

revoke execute on function public.gerar_tarefas_agenda() from public, anon;
grant execute on function public.gerar_tarefas_agenda() to authenticated, service_role;
revoke execute on function public.gerar_tarefas_recontato() from public, anon;
grant execute on function public.gerar_tarefas_recontato() to authenticated, service_role;
revoke execute on function public.liberar_acesso_planejador(text, uuid) from public, anon;
grant execute on function public.liberar_acesso_planejador(text, uuid) to authenticated, service_role;
revoke execute on function public.assistente_consultar(text, integer) from public, anon;
grant execute on function public.assistente_consultar(text, integer) to authenticated, service_role;
revoke execute on function public.saldo_credito_cliente(uuid, text) from public, anon;
grant execute on function public.saldo_credito_cliente(uuid, text) to authenticated, service_role;
revoke execute on function public.cancelar_agendamento(uuid, text, boolean) from public, anon;
grant execute on function public.cancelar_agendamento(uuid, text, boolean) to authenticated, service_role;
revoke execute on function public.update_rental(uuid, uuid, date, integer, numeric, payment_method_type, event_status_type, text, date) from public, anon;
grant execute on function public.update_rental(uuid, uuid, date, integer, numeric, payment_method_type, event_status_type, text, date) to authenticated, service_role;
revoke execute on function public.definir_taxa_agendamento(uuid, text, payment_method_type, date) from public, anon;
grant execute on function public.definir_taxa_agendamento(uuid, text, payment_method_type, date) to authenticated, service_role;

-- ============================================================
-- migrations/2026-10-19-deslocamento-quando-pago.sql
-- ============================================================
-- Deslocamento cobrado à parte entra no caixa só quando a cliente paga
-- (decisão do dono, 19/10/2026).
--
-- Antes: o deslocamento lançado na reserva (ou na edição da locação, sem a
-- caixinha "já está no valor") virava uma entrada no Financeiro na hora da
-- finalização, pago ou não, ficava fora do saldo a receber e fora do lucro.
-- Agora: ele faz parte do que a cliente deve (saldo, Pendências, Receber
-- pagamento) e do lucro líquido da locação; o dinheiro entra no caixa pelo
-- pagamento da locação, como o resto.
--
-- Valor devido da locação = calculated_value + deslocamento cobrado à parte
-- (valor_deslocamento quando deslocamento_incluso_no_valor = false).

-- ------------------------------------------------------------
-- 1. "Pago" calculado pelo valor devido
-- ------------------------------------------------------------
create or replace function public.recalcular_pagamento_locacao(p_rental_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_valor numeric;
  v_credito numeric;
  v_pago_total numeric;
  v_saldo numeric;
  v_ultima_data date;
begin
  select calculated_value + case when deslocamento_incluso_no_valor then 0 else coalesce(valor_deslocamento, 0) end
    into v_valor
    from rentals where id = p_rental_id;
  if v_valor is null then
    return; -- locação já não existe mais (apagada em cascata); nada a fazer.
  end if;

  select coalesce(sum(ev.taxa_valor), 0) into v_credito
    from calendar_events ev
   where ev.rental_id = p_rental_id and ev.taxa_status = 'paga';

  select coalesce(sum(valor), 0), max(data) into v_pago_total, v_ultima_data
    from rental_payments where rental_id = p_rental_id;

  v_saldo := round(v_valor - v_credito - v_pago_total, 2);

  update rentals
     set pago = (v_saldo <= 0),
         pago_em = case when v_saldo <= 0 then v_ultima_data else null end
   where id = p_rental_id;
end;
$$;

-- ------------------------------------------------------------
-- 2. Saldo a receber inclui o deslocamento cobrado à parte
--    (coluna nova valor_devido no fim, para não quebrar quem lê a view)
-- ------------------------------------------------------------
create or replace view public.rentals_situacao_pagamento
with (security_invoker = true) as
select
  r.id as rental_id,
  r.calculated_value,
  coalesce((
    select sum(ev.taxa_valor) from calendar_events ev
     where ev.rental_id = r.id and ev.taxa_status = 'paga'
  ), 0) as credito_taxa,
  coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) as total_pago,
  greatest(
    r.calculated_value
      + case when r.deslocamento_incluso_no_valor then 0 else coalesce(r.valor_deslocamento, 0) end
      - coalesce((select sum(ev.taxa_valor) from calendar_events ev where ev.rental_id = r.id and ev.taxa_status = 'paga'), 0)
      - coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0),
    0
  ) as saldo,
  case
    when coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) = 0 then 'aberto'
    when r.pago then 'pago'
    else 'parcial'
  end as situacao,
  r.calculated_value
    + case when r.deslocamento_incluso_no_valor then 0 else coalesce(r.valor_deslocamento, 0) end as valor_devido
from rentals r;

grant select on public.rentals_situacao_pagamento to authenticated;

-- ------------------------------------------------------------
-- 3. Lucro líquido conta o deslocamento cobrado à parte
--    (coluna nova valor_total no fim)
-- ------------------------------------------------------------
create or replace view public.rentals_lucro
with (security_invoker = true) as
select
  r.id as rental_id,
  r.client_id,
  c.name as cliente,
  r.event_date,
  r.calculated_value,
  r.valor_deslocamento,
  coalesce((select sum(rp.valor) from rental_payments rp where rp.rental_id = r.id), 0) as total_pago,
  coalesce((select sum(t.amount) from transactions t
             where t.rental_id = r.id and t.type = 'saida' and not t.is_test
               and (t.scope = 'harmonize' or t.conta_no_lucro)), 0) as total_despesas,
  r.calculated_value
    + case when r.deslocamento_incluso_no_valor then 0 else coalesce(r.valor_deslocamento, 0) end
    - coalesce((select sum(t.amount) from transactions t
             where t.rental_id = r.id and t.type = 'saida' and not t.is_test
               and (t.scope = 'harmonize' or t.conta_no_lucro)), 0) as lucro_liquido,
  r.calculated_value
    + case when r.deslocamento_incluso_no_valor then 0 else coalesce(r.valor_deslocamento, 0) end as valor_total
from rentals r
left join clients c on c.id = r.client_id
where r.status <> 'cancelada' and r.is_test = false
  and not coalesce(c.excluir_financeiro, false);

grant select on public.rentals_lucro to authenticated;

-- ------------------------------------------------------------
-- 4. Definir deslocamento da locação: não cria mais lançamento no Financeiro;
--    só grava o valor e recalcula o "pago". Recusa deixar o devido abaixo do
--    que já foi recebido.
-- ------------------------------------------------------------
create or replace function public.definir_deslocamento_locacao(
  p_rental_id uuid,
  p_km_ida numeric,
  p_valor_deslocamento numeric,
  p_incluso_no_valor boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_valor numeric := round(coalesce(p_valor_deslocamento, 0), 2);
  v_incluso boolean;
  v_calculado numeric;
  v_tx_id uuid;
  v_recebido numeric;
  v_devido numeric;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para alterar locações.';
  end if;
  if p_valor_deslocamento is not null and p_valor_deslocamento < 0 then
    raise exception 'O valor de deslocamento não pode ser negativo.';
  end if;

  select deslocamento_incluso_no_valor, calculated_value, deslocamento_transaction_id
    into v_incluso, v_calculado, v_tx_id
    from rentals where id = p_rental_id;

  if not found then
    raise exception 'Locação não encontrada.';
  end if;

  if p_incluso_no_valor is not null then
    v_incluso := p_incluso_no_valor;
  end if;

  v_devido := v_calculado + case when v_incluso then 0 else v_valor end;
  select coalesce((select sum(valor) from rental_payments where rental_id = p_rental_id), 0)
       + coalesce((select sum(taxa_valor) from calendar_events where rental_id = p_rental_id and taxa_status = 'paga'), 0)
    into v_recebido;
  if round(v_devido, 2) < round(v_recebido, 2) then
    raise exception 'Com esse deslocamento a locação fica em R$ %, abaixo do que já foi recebido (R$ %). Remova ou corrija o pagamento antes.',
      to_char(v_devido, 'FM999G990D00'), to_char(v_recebido, 'FM999G990D00');
  end if;

  -- Lançamento antigo de ajuda de custo (de antes desta regra): sai, porque o
  -- deslocamento agora entra pelo pagamento da locação.
  if v_tx_id is not null then
    update rentals set deslocamento_transaction_id = null where id = p_rental_id;
    if not exists (select 1 from rental_payments where transaction_id = v_tx_id) then
      delete from transactions where id = v_tx_id;
    end if;
  end if;

  update rentals
     set km_ida = p_km_ida,
         valor_deslocamento = v_valor,
         deslocamento_incluso_no_valor = v_incluso
   where id = p_rental_id;

  perform public.recalcular_pagamento_locacao(p_rental_id);

  perform public.registrar_movimentacao(
    'editado', 'rentals', p_rental_id,
    public.descrever_registro('rentals', p_rental_id),
    jsonb_build_object(
      'acao_detalhada', 'deslocamento definido',
      'km_ida', p_km_ida,
      'valor_deslocamento', v_valor,
      'incluso_no_valor', v_incluso
    )
  );
end;
$$;

revoke execute on function public.definir_deslocamento_locacao(uuid, numeric, numeric, boolean) from public, anon;
grant execute on function public.definir_deslocamento_locacao(uuid, numeric, numeric, boolean) to authenticated, service_role;

-- ------------------------------------------------------------
-- 5. Finalizar reserva: o deslocamento da reserva vai para a locação como
--    valor a receber, sem lançamento próprio no Financeiro.
-- ------------------------------------------------------------
create or replace function public.finalize_rental_reservation(
  p_calendar_event_id uuid,
  p_shots integer,
  p_calculated_value numeric,
  p_payment_method payment_method_type,
  p_notes text default null,
  p_pix_conta text default null,
  p_pago boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rental_id uuid;
  v_transaction_id uuid;
  v_category_id uuid;
  v_client_id uuid;
  v_equipment_id uuid;
  v_event_date date;
  v_event_date_end date;
  v_client_name text;
  v_is_mentoria boolean;
  v_km_ida numeric;
  v_valor_deslocamento numeric;
  v_created_by uuid := auth.uid();
  v_pix_conta text;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para finalizar locações';
  end if;

  select client_id, equipment_id, date_start, date_end, is_mentoria, km_ida, valor_deslocamento
    into v_client_id, v_equipment_id, v_event_date, v_event_date_end, v_is_mentoria, v_km_ida, v_valor_deslocamento
  from calendar_events
  where id = p_calendar_event_id and rental_id is null and status = 'pre_reserva';

  if v_client_id is null then
    raise exception 'Reserva não encontrada, já finalizada, ou sem cliente vinculado.';
  end if;
  if v_equipment_id is null then
    raise exception 'Esta reserva não está vinculada a um equipamento HIPRO.';
  end if;

  select name into v_client_name from clients where id = v_client_id;

  if coalesce(v_is_mentoria, false) then
    select id into v_category_id from categories where type = 'entrada' and is_default = true and name ilike 'Mentoria%' limit 1;
    if v_category_id is null then
      raise exception 'Categoria "Mentoria" não encontrada (foi renomeada ou removida?). Ajuste o cadastro de categorias antes de finalizar a mentoria.';
    end if;
  else
    select id into v_category_id from categories where type = 'entrada' and is_default = true and name ilike 'Loca%' limit 1;
    if v_category_id is null then
      raise exception 'Categoria "Locação" não encontrada (foi renomeada ou removida?). Ajuste o cadastro de categorias antes de finalizar a reserva.';
    end if;
  end if;

  -- A data final da reserva vai para a locação (nula quando é de um dia só,
  -- igual a create_rental). O deslocamento da reserva fica cobrado à parte
  -- (deslocamento_incluso_no_valor = false): soma no saldo a receber.
  insert into rentals (client_id, equipment_id, event_date, event_date_end, shots, calculated_value, payment_method, notes, created_by, km_ida, valor_deslocamento)
  values (
    v_client_id, v_equipment_id, v_event_date,
    case when v_event_date_end > v_event_date then v_event_date_end else null end,
    p_shots, p_calculated_value, p_payment_method, p_notes, v_created_by, v_km_ida, coalesce(v_valor_deslocamento, 0)
  )
  returning id into v_rental_id;

  if p_pago then
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, client_id, rental_id, created_by)
    values (
      'entrada',
      v_category_id,
      (case when coalesce(v_is_mentoria, false) then 'Mentoria HIPRO - ' else 'Locação HIPRO - ' end) || coalesce(v_client_name, ''),
      p_calculated_value, p_payment_method, v_event_date, 'harmonize', v_client_id, v_rental_id, v_created_by
    )
    returning id into v_transaction_id;

    v_pix_conta := case when p_payment_method = 'pix' then coalesce(p_pix_conta, 'harmonize') else null end;

    insert into rental_payments (rental_id, forma, valor, data, pix_conta, transaction_id, created_by)
    values (v_rental_id, p_payment_method, p_calculated_value, v_event_date, v_pix_conta, v_transaction_id, v_created_by);

    update rentals set transaction_id = v_transaction_id where id = v_rental_id;
  end if;

  perform public.recalcular_pagamento_locacao(v_rental_id);

  update calendar_events
  set status = 'confirmada',
      value = p_calculated_value,
      rental_id = v_rental_id,
      notes = coalesce(p_notes, notes)
  where id = p_calendar_event_id;

  update clients set stage = 'cliente' where id = v_client_id and stage <> 'cliente';

  return v_rental_id;
end;
$$;

revoke execute on function public.finalize_rental_reservation(uuid, integer, numeric, payment_method_type, text, text, boolean) from public, anon;
grant execute on function public.finalize_rental_reservation(uuid, integer, numeric, payment_method_type, text, text, boolean) to authenticated, service_role;

-- ------------------------------------------------------------
-- 6. Editar locação: a trava "valor abaixo do recebido" passa a considerar o
--    deslocamento cobrado à parte.
-- ------------------------------------------------------------
create or replace function public.update_rental(
  p_rental_id uuid,
  p_equipment_id uuid,
  p_event_date date,
  p_shots integer,
  p_calculated_value numeric,
  p_payment_method payment_method_type,
  p_status event_status_type,
  p_notes text default null,
  p_event_date_end date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client_id uuid;
  v_old_date date;
  v_old_status event_status_type;
  v_old_value numeric;
  v_desloc_extra numeric;
  v_descricao text;
  v_equipment_code equipment_code_type;
  v_date_end date;
  v_recebido numeric;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para editar locações';
  end if;

  if p_event_date_end is not null and p_event_date_end < p_event_date then
    raise exception 'A data final do período não pode ser antes da data inicial.';
  end if;
  v_date_end := coalesce(p_event_date_end, p_event_date);

  select client_id, event_date, status, calculated_value,
         case when deslocamento_incluso_no_valor then 0 else coalesce(valor_deslocamento, 0) end
    into v_client_id, v_old_date, v_old_status, v_old_value, v_desloc_extra
    from rentals where id = p_rental_id;

  if v_client_id is null then
    raise exception 'Locação não encontrada (id %).', p_rental_id;
  end if;

  if p_status = 'cancelada' and v_old_status is distinct from 'cancelada' then
    raise exception 'Para cancelar uma locação, use o botão "Cancelar locação" (motivo e não comparecimento ficam registrados). Não é possível cancelar por aqui.';
  end if;

  -- Valor novo (mais o deslocamento cobrado à parte) abaixo do que já entrou
  -- deixaria saldo negativo. Só vale quando o valor muda.
  if p_calculated_value is distinct from v_old_value then
    select coalesce((select sum(valor) from rental_payments where rental_id = p_rental_id), 0)
         + coalesce((select sum(taxa_valor) from calendar_events where rental_id = p_rental_id and taxa_status = 'paga'), 0)
      into v_recebido;
    if round(p_calculated_value + v_desloc_extra, 2) < round(v_recebido, 2) then
      raise exception 'O valor novo (R$ %) fica abaixo do que já foi recebido (R$ %). Remova ou corrija o pagamento antes.',
        to_char(p_calculated_value + v_desloc_extra, 'FM999G990D00'), to_char(v_recebido, 'FM999G990D00');
    end if;
  end if;

  select code into v_equipment_code from equipments where id = p_equipment_id;
  if v_equipment_code is null then
    raise exception 'Equipamento não encontrado (id %).', p_equipment_id;
  end if;

  update rentals
  set equipment_id = p_equipment_id,
      event_date = p_event_date,
      event_date_end = p_event_date_end,
      shots = p_shots,
      calculated_value = p_calculated_value,
      payment_method = p_payment_method,
      status = p_status,
      notes = p_notes,
      rescheduled = rescheduled or (v_old_date is not null and v_old_date <> p_event_date)
  where id = p_rental_id;

  update calendar_events
  set event_type = v_equipment_code::text::calendar_event_type,
      equipment_id = p_equipment_id,
      date_start = p_event_date,
      date_end = v_date_end,
      value = p_calculated_value,
      status = p_status
  where rental_id = p_rental_id;

  perform public.recalcular_pagamento_locacao(p_rental_id);

  v_descricao := public.descrever_registro('rentals', p_rental_id);

  if v_old_date is distinct from p_event_date then
    perform public.registrar_movimentacao(
      'reagendado', 'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'data_antiga', to_char(v_old_date, 'DD/MM/YYYY'),
        'data_nova',   to_char(p_event_date, 'DD/MM/YYYY')
      )
    );
  elsif v_old_status is distinct from p_status then
    perform public.registrar_movimentacao(
      case p_status
        when 'cancelada' then 'cancelado'
        when 'confirmada' then 'confirmado'
        else 'editado'
      end,
      'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'status_antigo', v_old_status::text,
        'status_novo',   p_status::text
      )
    );
  elsif v_old_value is distinct from p_calculated_value then
    perform public.registrar_movimentacao(
      'editado', 'rentals', p_rental_id, v_descricao,
      jsonb_build_object(
        'valor_antigo', round(coalesce(v_old_value, 0), 2),
        'valor_novo',   round(coalesce(p_calculated_value, 0), 2)
      )
    );
  end if;
end;
$$;

-- ------------------------------------------------------------
-- 7. Dados: a ajuda de custo que já virou entrada no Financeiro (locação já
--    paga) passa a ser um pagamento da locação. O dinheiro no caixa não muda:
--    é o mesmo lançamento, só ligado ao pagamento.
-- ------------------------------------------------------------
insert into rental_payments (rental_id, forma, valor, data, pix_conta, transaction_id, notes, created_by)
select r.id, t.payment_method, t.amount, t.date,
       case when t.payment_method = 'pix' then 'harmonize' else null end,
       t.id, 'Deslocamento', t.created_by
  from rentals r
  join transactions t on t.id = r.deslocamento_transaction_id
 where not r.deslocamento_incluso_no_valor
   and not exists (select 1 from rental_payments rp where rp.transaction_id = t.id);

update rentals set deslocamento_transaction_id = null
 where deslocamento_transaction_id is not null;

select public.recalcular_pagamento_locacao(r.id)
  from rentals r
 where r.valor_deslocamento > 0;

-- ------------------------------------------------------------
-- Anotações da cliente e dossiê para o assistente (migration 2026-10-23-anotacoes-e-dossie-cliente.sql)
-- ------------------------------------------------------------
create table if not exists public.cliente_anotacoes (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  texto text not null check (length(trim(texto)) between 1 and 2000),
  origem text not null default 'digitada' check (origem in ('digitada', 'voz', 'assistente', 'campanha')),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists cliente_anotacoes_cliente_idx
  on public.cliente_anotacoes (client_id, created_at desc);

-- A origem 'campanha' veio na migration 2026-10-26-campanha-registra-anotacao.sql.
comment on table public.cliente_anotacoes is
  'Anotações da cliente com data e hora. Escrita só por salvar_anotacao_cliente e excluir_anotacao_cliente; as de origem campanha nascem de registrar_envio_campanha e desfazer_envio_campanha.';

alter table public.cliente_anotacoes enable row level security;
drop policy if exists "cliente_anotacoes_select" on public.cliente_anotacoes;
create policy "cliente_anotacoes_select" on public.cliente_anotacoes for select
  using (has_module_permission('clientes'));
grant select on public.cliente_anotacoes to authenticated;

drop trigger if exists trg_somente_leitura on public.cliente_anotacoes;
create trigger trg_somente_leitura before insert or update or delete on public.cliente_anotacoes
  for each statement execute function public.bloquear_somente_leitura();

create or replace function public.salvar_anotacao_cliente(
  p_client_id uuid,
  p_texto text,
  p_origem text default 'digitada'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_texto text := trim(coalesce(p_texto, ''));
  v_origem text := coalesce(nullif(trim(p_origem), ''), 'digitada');
  v_nome text;
  v_id uuid;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para anotar em clientes.';
  end if;
  if v_texto = '' then
    raise exception 'Escreva ou fale a anotação.';
  end if;
  if length(v_texto) > 2000 then
    raise exception 'Anotação longa demais (máximo 2.000 caracteres).';
  end if;
  if v_origem not in ('digitada', 'voz', 'assistente') then
    raise exception 'Origem inválida.';
  end if;
  select name into v_nome from clients where id = p_client_id;
  if v_nome is null then
    raise exception 'Cliente não encontrada.';
  end if;

  insert into cliente_anotacoes (client_id, texto, origem, created_by)
  values (p_client_id, v_texto, v_origem, auth.uid())
  returning id into v_id;

  perform registrar_movimentacao('criado', 'cliente', p_client_id,
    'Anotação em ' || v_nome || ': ' || left(v_texto, 120),
    jsonb_build_object('anotacao_id', v_id, 'origem', v_origem));
  return v_id;
end;
$$;

create or replace function public.excluir_anotacao_cliente(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_a cliente_anotacoes%rowtype;
  v_nome text;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para apagar anotações.';
  end if;
  select * into v_a from cliente_anotacoes where id = p_id;
  if not found then
    raise exception 'Anotação não encontrada.';
  end if;
  select name into v_nome from clients where id = v_a.client_id;

  delete from cliente_anotacoes where id = p_id;

  perform registrar_movimentacao('excluido', 'cliente', v_a.client_id,
    'Anotação apagada de ' || coalesce(v_nome, 'cliente') || ': ' || left(v_a.texto, 120),
    jsonb_build_object('anotacao_id', p_id, 'texto', v_a.texto, 'criada_em', v_a.created_at));
end;
$$;

-- Dossiê: security invoker, então quem chama só vê o que já pode ver (RLS).
-- Listas têm limite para o texto não crescer sem fim; o resumo usa tudo.
create or replace function public.dossie_cliente(p_client_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with
cli as (select * from clients where id = p_client_id),
loc as (
  select r.*, e.name as equipamento, s.saldo, s.total_pago, s.valor_devido, s.situacao, s.credito_taxa
    from rentals r
    left join equipments e on e.id = r.equipment_id
    left join rentals_situacao_pagamento s on s.rental_id = r.id
   where r.client_id = p_client_id and not r.is_test
),
loc_ok as (select * from loc where status::text <> 'cancelada'),
ev as (
  select ce.*, e.name as equipamento
    from calendar_events ce
    left join equipments e on e.id = ce.equipment_id
   where ce.client_id = p_client_id and not ce.is_test
),
datas as (select event_date, lag(event_date) over (order by event_date) as anterior from loc_ok)
select jsonb_build_object(
  'gerado_em', now(),
  'cadastro', (select to_jsonb(c) - 'is_test' from cli c),
  'indicada_por', (select i.name from clients i join cli c on i.id = c.indicado_por),
  'indicou', coalesce((select jsonb_agg(x.name order by x.created_at) from clients x where x.indicado_por = p_client_id), '[]'::jsonb),
  'resumo', jsonb_build_object(
    'locacoes', (select count(*) from loc_ok),
    'canceladas', (select count(*) from loc where status::text = 'cancelada'),
    'faturado_total', (select coalesce(sum(valor_devido), 0) from loc_ok),
    'recebido_total', (select coalesce(sum(total_pago + credito_taxa), 0) from loc_ok),
    'deve_hoje', (select coalesce(sum(saldo), 0) from loc_ok where event_date <= current_date),
    'disparos_total', (select coalesce(sum(shots), 0) from loc_ok),
    'disparos_media', (select round(avg(shots)) from loc_ok where shots > 0),
    'ticket_medio', (select round(avg(valor_devido), 2) from loc_ok),
    'primeira_locacao', (select min(event_date) from loc_ok),
    'ultima_locacao', (select max(event_date) from loc_ok where event_date <= current_date),
    'dias_desde_ultima', (select current_date - max(event_date) from loc_ok where event_date <= current_date),
    'intervalo_medio_dias', (select round(avg(event_date - anterior)) from datas where anterior is not null),
    'proxima_reserva', (select min(date_start) from ev where date_start >= current_date and status::text <> 'cancelada'),
    'reagendamentos', (select count(*) from ev where rescheduled),
    'faltas', (select count(*) from ev where no_show),
    'taxas_pagas', (select count(*) from ev where taxa_status = 'paga'),
    'taxas_pendentes', (select count(*) from ev where taxa_status = 'pendente' and status::text <> 'cancelada')
  ),
  'anotacoes', coalesce((
    select jsonb_agg(jsonb_build_object('em', a.created_at, 'origem', a.origem, 'texto', a.texto) order by a.created_at desc)
      from (select * from cliente_anotacoes where client_id = p_client_id order by created_at desc limit 40) a
  ), '[]'::jsonb),
  'memorias_do_assistente', coalesce((
    select jsonb_agg(jsonb_build_object('em', m.created_at, 'texto', m.texto) order by m.created_at desc)
      from (select * from assistente_memoria where client_id = p_client_id order by created_at desc limit 30) m
  ), '[]'::jsonb),
  'agendamentos', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'data', x.date_start, 'ate', x.date_end, 'tipo', x.event_type, 'titulo', x.title,
             'equipamento', x.equipamento, 'status', x.status, 'confirmado', x.confirmed,
             'taxa', x.taxa_status, 'taxa_valor', x.taxa_valor, 'deslocamento', x.valor_deslocamento,
             'virou_locacao', x.rental_id is not null, 'reagendado', x.rescheduled, 'faltou', x.no_show,
             'motivo_cancelamento', x.cancellation_reason, 'pedido_confirmacao_em', x.confirmation_message_sent_at,
             'obs', left(x.notes, 300)) order by x.date_start desc)
      from (select * from ev order by date_start desc limit 30) x
  ), '[]'::jsonb),
  'locacoes', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'data', x.event_date, 'ate', x.event_date_end, 'equipamento', x.equipamento,
             'disparos', x.shots, 'valor', x.calculated_value, 'deslocamento', x.valor_deslocamento,
             'devido', x.valor_devido, 'pago', x.total_pago, 'saldo', x.saldo, 'situacao', x.situacao,
             'status', x.status, 'lucro', (select l.lucro_liquido from rentals_lucro l where l.rental_id = x.id),
             'motivo_cancelamento', x.cancellation_reason, 'obs', left(x.notes, 300)) order by x.event_date desc)
      from (select * from loc order by event_date desc limit 30) x
  ), '[]'::jsonb),
  'pagamentos', coalesce((
    select jsonb_agg(jsonb_build_object('data', p.data, 'valor', p.valor, 'forma', p.forma, 'locacao_id', p.rental_id) order by p.data desc)
      from (select rp.* from rental_payments rp join loc on loc.id = rp.rental_id
             where not rp.is_test order by rp.data desc limit 30) p
  ), '[]'::jsonb),
  'creditos', jsonb_build_object(
    'saldo', (select to_jsonb(s) - 'client_id' from creditos_saldo s where s.client_id = p_client_id),
    'extrato', coalesce((
      select jsonb_agg(jsonb_build_object('data', k.data, 'tipo', k.tipo, 'quantidade', k.quantidade, 'origem', k.origem, 'descricao', k.descricao) order by k.data desc)
        from (select * from creditos_cliente where client_id = p_client_id order by data desc, created_at desc limit 20) k
    ), '[]'::jsonb)
  ),
  'lancamentos', coalesce((
    select jsonb_agg(jsonb_build_object('data', t.date, 'tipo', t.type, 'valor', t.amount, 'categoria', t.categoria,
             'descricao', t.description, 'forma', t.payment_method, 'espaco', t.scope) order by t.date desc)
      from (select tr.*, cat.name as categoria from transactions tr left join categories cat on cat.id = tr.category_id
             where tr.client_id = p_client_id and not tr.is_test order by tr.date desc limit 25) t
  ), '[]'::jsonb),
  'tarefas', coalesce((
    select jsonb_agg(jsonb_build_object('tipo', t.type, 'titulo', t.title, 'para', t.due_date, 'status', t.status, 'concluida_em', t.completed_at) order by t.due_date desc)
      from (select * from tasks where client_id = p_client_id and not is_test order by due_date desc limit 20) t
  ), '[]'::jsonb),
  'agendas_enviadas', coalesce((
    select jsonb_agg(jsonb_build_object('em', a.enviado_em, 'de', a.periodo_inicio, 'ate', a.periodo_fim, 'mensagem', left(a.mensagem, 300)) order by a.enviado_em desc)
      from (select * from agenda_envios where client_id = p_client_id order by enviado_em desc limit 10) a
  ), '[]'::jsonb),
  'planejamentos', coalesce((
    select jsonb_agg(jsonb_build_object('paciente', p.paciente, 'data', p.data, 'retorno', p.data_retorno, 'procedimento', p.procedimento,
             'pacote', p.saldo_total, 'disparos', p.total_disparos) order by p.data desc nulls last)
      from (select * from planejamentos where client_id = p_client_id order by data desc nulls last limit 20) p
  ), '[]'::jsonb),
  'mentorias', coalesce((
    select jsonb_agg(jsonb_build_object('data', m.date, 'mentorada', m.mentee_name, 'valor', m.value, 'obs', left(m.notes, 300)) order by m.date desc)
      from (select me.* from mentoring_events me join ev on ev.id = me.calendar_event_id
             where not me.is_test order by me.date desc limit 20) m
  ), '[]'::jsonb),
  'historico', coalesce((
    select jsonb_agg(jsonb_build_object('em', h.ocorrido_em, 'acao', h.acao, 'o_que', h.entidade, 'descricao', h.descricao) order by h.ocorrido_em desc)
      from (select * from movimentacoes
             where (entidade_id = p_client_id
                    or entidade_id in (select id from loc)
                    or entidade_id in (select id from ev))
               and not detalhes ? 'anotacao_id'
             order by ocorrido_em desc limit 25) h
  ), '[]'::jsonb)
)
where exists (select 1 from cli);
$$;

comment on function public.dossie_cliente(uuid) is
  'Tudo o que existe de uma cliente (cadastro, anotações, agenda, locações, pagamentos, créditos, lançamentos, tarefas, planejamentos, histórico) em JSON, para o assistente.';

revoke execute on function public.salvar_anotacao_cliente(uuid, text, text) from public, anon;
revoke execute on function public.excluir_anotacao_cliente(uuid) from public, anon;
revoke execute on function public.dossie_cliente(uuid) from public, anon;
grant execute on function public.salvar_anotacao_cliente(uuid, text, text) to authenticated, service_role;
grant execute on function public.excluir_anotacao_cliente(uuid) to authenticated, service_role;
grant execute on function public.dossie_cliente(uuid) to authenticated, service_role;

-- ============================================================
-- CATEGORIAS EDITÁVEIS (2026-10-24, migration 2026-10-24-categorias-editaveis.sql)
-- ============================================================
-- Categorias de lançamento editáveis em Configurações (24/10/2026, etapa 2b).
-- As categorias já moram na tabela categories (o lançamento guarda category_id,
-- não o nome): esta migration só acrescenta o que falta para o dono cuidar
-- delas pela tela, sem mudar nada do que existe hoje.
--   1. Colunas sistema (cadeado: não renomeia, não arquiva, não apaga),
--      arquivada (some da escolha, continua nos relatórios) e ordem.
--   2. Marca como sistema as que o banco ou o código procuram pelo nome.
--   3. Um nome por espaço e tipo (sem diferença de maiúscula/espaço).
--   4. Escrita só pelas funções salvar_categoria, arquivar_categoria e
--      excluir_categoria (as políticas de gravação direta saem).
--   5. View categorias_uso: quantos lançamentos cada categoria tem.
-- Não apaga nem altera lançamentos.

alter table public.categories add column if not exists sistema boolean not null default false;
alter table public.categories add column if not exists arquivada boolean not null default false;
alter table public.categories add column if not exists ordem integer not null default 0;

comment on column public.categories.sistema is
  'Categoria usada pelo sistema pelo nome (funções, gatilhos ou telas): não se renomeia, arquiva nem apaga.';
comment on column public.categories.arquivada is
  'Arquivada: some da lista de escolha, mas continua nos lançamentos antigos e nos relatórios.';
comment on column public.categories.ordem is
  'Ordem na lista de escolha (empate pelo nome). 0 = ordem alfabética de sempre.';

-- Categorias que o sistema procura pelo nome (conferido nas funções em 24/10/2026):
--   Locação, Mentoria (finalize_rental_reservation, create_rental, pagamentos),
--   Taxa de reserva (definir_taxa_agendamento, por 'Taxa%'),
--   Deslocamento (versões antigas de create_rental; relatórios deixam de fora),
--   Retiradas (espelhar_retirada, registrar_permuta), Outros de saída da
--   Harmonize (registrar_permuta), Empréstimo concedido e Devolução de
--   empréstimo (registrar_emprestimo, editar_emprestimo e telas), Pagamento de
--   fatura (pagar_fatura_cartao, importar_compras_cartao) e Retirada da
--   Harmonize (entrada no Pessoal criada por espelhar_retirada).
update public.categories c
   set sistema = true, arquivada = false
  from (values
    ('harmonize', 'entrada', 'Locação'),
    ('harmonize', 'entrada', 'Mentoria'),
    ('harmonize', 'entrada', 'Taxa de reserva'),
    ('harmonize', 'entrada', 'Deslocamento'),
    ('harmonize', 'entrada', 'Devolução de empréstimo'),
    ('harmonize', 'saida', 'Retiradas'),
    ('harmonize', 'saida', 'Outros'),
    ('harmonize', 'saida', 'Empréstimo concedido'),
    ('harmonize', 'saida', 'Pagamento de fatura'),
    ('pessoal', 'entrada', 'Retirada da Harmonize'),
    ('pessoal', 'saida', 'Pagamento de fatura')
  ) as s(scope, type, name)
 where c.scope::text = s.scope and c.type::text = s.type and c.name = s.name
   and not c.sistema;

create unique index if not exists categories_nome_uk
  on public.categories (scope, type, lower(btrim(name)));

-- Leitura: quem vê o financeiro, o pessoal ou as configurações. Gravação direta
-- não existe mais (só pelas funções abaixo).
drop policy if exists "categories_select" on public.categories;
drop policy if exists "categories_write" on public.categories;
drop policy if exists "categories_update" on public.categories;
create policy "categories_select" on public.categories for select
  using (has_module_permission('financeiro') or has_module_permission('configuracoes') or has_module_permission('pessoal'));

-- Quantos lançamentos cada categoria tem (respeita o RLS de quem consulta).
create or replace view public.categorias_uso
with (security_invoker = true) as
select category_id, count(*)::int as lancamentos
  from public.transactions
 where category_id is not null
 group by category_id;
grant select on public.categorias_uso to authenticated;
revoke all on public.categorias_uso from anon;

-- Nome que o sistema procura por pedaço ou que já é de uma categoria do sistema
-- no mesmo espaço (qualquer tipo): recusado para não confundir as funções.
create or replace function public.categoria_nome_reservado(p_scope scope_type, p_type entry_type, p_nome text, p_id uuid default null)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_type = 'entrada' and lower(btrim(p_nome)) ~ '^(taxa|loca|mentoria|deslocamento)'
      then 'Nome reservado: entradas começando com Taxa, Loca, Mentoria ou Deslocamento são do sistema.'
    when exists (
      select 1 from categories c
       where c.sistema and c.scope = p_scope and c.id is distinct from p_id
         and lower(btrim(c.name)) = lower(btrim(p_nome))
    ) then 'Já existe uma categoria do sistema com esse nome.'
    else null
  end;
$$;

-- Cria (p_id nulo) ou renomeia uma categoria. Renomear não mexe nos lançamentos
-- (eles apontam pelo id), só no orçamento pessoal, que guarda o nome.
create or replace function public.salvar_categoria(
  p_id uuid,
  p_nome text,
  p_scope scope_type default 'harmonize',
  p_type entry_type default 'saida'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text := regexp_replace(btrim(coalesce(p_nome, '')), '\s+', ' ', 'g');
  v_cat categories%rowtype;
  v_motivo text;
  v_id uuid;
  v_ordem int;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Sem permissão para mexer nas categorias.';
  end if;
  if v_nome = '' then
    raise exception 'Escreva o nome da categoria.';
  end if;
  if length(v_nome) > 60 then
    raise exception 'Nome longo demais (máximo 60 caracteres).';
  end if;

  if p_id is null then
    if p_scope = 'pessoal' and not has_module_permission('pessoal') then
      raise exception 'Sem permissão para o Pessoal.';
    end if;
    v_motivo := categoria_nome_reservado(p_scope, p_type, v_nome, null);
    if v_motivo is not null then raise exception '%', v_motivo; end if;
    if exists (select 1 from categories where scope = p_scope and type = p_type and lower(btrim(name)) = lower(v_nome)) then
      raise exception 'Já existe a categoria "%" nesta lista.', v_nome;
    end if;
    select coalesce(max(ordem), 0) into v_ordem from categories where scope = p_scope and type = p_type;
    insert into categories (name, type, scope, is_default, sistema, arquivada, ordem)
    values (v_nome, p_type, p_scope, false, false, false, case when v_ordem > 0 then v_ordem + 1 else 0 end)
    returning id into v_id;
    perform registrar_movimentacao('criado', 'categories', v_id,
      'Categoria criada: ' || v_nome || ' (' || p_scope::text || ', ' || p_type::text || ')',
      jsonb_build_object('nome', v_nome, 'escopo', p_scope, 'tipo', p_type));
    return v_id;
  end if;

  select * into v_cat from categories where id = p_id for update;
  if not found then
    raise exception 'Categoria não encontrada.';
  end if;
  if v_cat.scope = 'pessoal' and not has_module_permission('pessoal') then
    raise exception 'Sem permissão para o Pessoal.';
  end if;
  if v_cat.sistema then
    raise exception 'A categoria "%" é do sistema e não pode ser renomeada.', v_cat.name;
  end if;
  if v_cat.name = v_nome then
    return v_cat.id;
  end if;
  v_motivo := categoria_nome_reservado(v_cat.scope, v_cat.type, v_nome, v_cat.id);
  if v_motivo is not null then raise exception '%', v_motivo; end if;
  if exists (select 1 from categories where scope = v_cat.scope and type = v_cat.type and id <> v_cat.id
                and lower(btrim(name)) = lower(v_nome)) then
    raise exception 'Já existe a categoria "%" nesta lista.', v_nome;
  end if;

  update categories set name = v_nome where id = v_cat.id;
  if v_cat.scope = 'pessoal' and v_cat.type = 'saida' then
    update orcamentos_pessoais set categoria = v_nome
     where lower(btrim(categoria)) = lower(btrim(v_cat.name));
  end if;

  perform registrar_movimentacao('editado', 'categories', v_cat.id,
    'Categoria renomeada: ' || v_cat.name || ' → ' || v_nome,
    jsonb_build_object('antes', v_cat.name, 'depois', v_nome,
      'lancamentos', (select count(*) from transactions where category_id = v_cat.id)));
  return v_cat.id;
end;
$$;

-- Arquiva (some da escolha) ou reativa.
create or replace function public.arquivar_categoria(p_id uuid, p_arquivar boolean default true)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cat categories%rowtype;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Sem permissão para mexer nas categorias.';
  end if;
  select * into v_cat from categories where id = p_id for update;
  if not found then
    raise exception 'Categoria não encontrada.';
  end if;
  if v_cat.scope = 'pessoal' and not has_module_permission('pessoal') then
    raise exception 'Sem permissão para o Pessoal.';
  end if;
  if v_cat.sistema and coalesce(p_arquivar, true) then
    raise exception 'A categoria "%" é do sistema e não pode ser arquivada.', v_cat.name;
  end if;
  if v_cat.arquivada = coalesce(p_arquivar, true) then
    return;
  end if;
  update categories set arquivada = coalesce(p_arquivar, true) where id = p_id;
  perform registrar_movimentacao('editado', 'categories', p_id,
    case when coalesce(p_arquivar, true) then 'Categoria arquivada: ' else 'Categoria reativada: ' end || v_cat.name,
    jsonb_build_object('arquivada', coalesce(p_arquivar, true)));
end;
$$;

-- Apaga só categoria sem nenhum lançamento, limite de gasto ou orçamento.
create or replace function public.excluir_categoria(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cat categories%rowtype;
  v_qtd int;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Sem permissão para mexer nas categorias.';
  end if;
  select * into v_cat from categories where id = p_id for update;
  if not found then
    raise exception 'Categoria não encontrada.';
  end if;
  if v_cat.scope = 'pessoal' and not has_module_permission('pessoal') then
    raise exception 'Sem permissão para o Pessoal.';
  end if;
  if v_cat.sistema then
    raise exception 'A categoria "%" é do sistema e não pode ser apagada.', v_cat.name;
  end if;
  select count(*) into v_qtd from transactions where category_id = p_id;
  if v_qtd > 0 then
    raise exception 'A categoria "%" tem % lançamento(s): arquive em vez de apagar.', v_cat.name, v_qtd;
  end if;
  if exists (select 1 from expense_limits where category_id = p_id) then
    raise exception 'A categoria "%" tem limite de gasto: tire o limite antes.', v_cat.name;
  end if;
  if v_cat.scope = 'pessoal' and exists (
    select 1 from orcamentos_pessoais where lower(btrim(categoria)) = lower(btrim(v_cat.name))
  ) then
    raise exception 'A categoria "%" tem orçamento no Pessoal: tire o orçamento antes.', v_cat.name;
  end if;

  delete from categories where id = p_id;
  perform registrar_movimentacao('excluido', 'categories', p_id,
    'Categoria apagada: ' || v_cat.name,
    jsonb_build_object('nome', v_cat.name, 'escopo', v_cat.scope, 'tipo', v_cat.type));
end;
$$;

revoke execute on function public.categoria_nome_reservado(scope_type, entry_type, text, uuid) from public, anon;
revoke execute on function public.salvar_categoria(uuid, text, scope_type, entry_type) from public, anon;
revoke execute on function public.arquivar_categoria(uuid, boolean) from public, anon;
revoke execute on function public.excluir_categoria(uuid) from public, anon;
grant execute on function public.categoria_nome_reservado(scope_type, entry_type, text, uuid) to authenticated, service_role;
grant execute on function public.salvar_categoria(uuid, text, scope_type, entry_type) to authenticated, service_role;
grant execute on function public.arquivar_categoria(uuid, boolean) to authenticated, service_role;
grant execute on function public.excluir_categoria(uuid) to authenticated, service_role;

-- ============================================================
-- CONTAS PIX (2026-10-24, migration 2026-10-24-contas-pix.sql)
-- ============================================================
-- Contas PIX editáveis em Configurações (24/10/2026, etapa 2b).
-- As três contas que estavam fixas no código (lib/rental-calculator.ts) e na
-- regra do banco (rental_payments.pix_conta só aceitava eder, harmonize e
-- laser_dream) passam para a tabela contas_pix. O código de cada conta é o
-- mesmo gravado nos pagamentos, então nada muda nos pagamentos antigos.
--   1. Tabela contas_pix com as três contas de hoje.
--   2. rental_payments.pix_conta deixa a lista fixa e passa a apontar para
--      contas_pix.codigo (conta usada em pagamento não se apaga: desativa).
--   3. Escrita só por salvar_conta_pix e excluir_conta_pix.
-- Não apaga nem altera pagamentos.

create table if not exists public.contas_pix (
  id uuid primary key default gen_random_uuid(),
  codigo text not null unique check (codigo ~ '^[a-z0-9_]{2,40}$'),
  rotulo text not null check (length(btrim(rotulo)) between 1 and 40),
  titular text not null check (length(btrim(titular)) between 1 and 120),
  tipo_chave text not null check (tipo_chave in ('cpf', 'cnpj', 'email', 'telefone', 'aleatoria')),
  chave text not null check (length(btrim(chave)) between 1 and 120),
  ordem integer not null default 0,
  ativa boolean not null default true,
  padrao boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists contas_pix_uma_padrao on public.contas_pix (padrao) where padrao;

comment on table public.contas_pix is
  'Contas PIX que recebem pagamentos (codigo = rental_payments.pix_conta). Escrita só por salvar_conta_pix e excluir_conta_pix. A padrão vem marcada nas telas de pagamento.';

insert into public.contas_pix (codigo, rotulo, titular, tipo_chave, chave, ordem, ativa, padrao)
values
  ('eder', 'Eder', 'Eder Campos de Almeida', 'cpf', '07442790623', 1, true, false),
  ('harmonize', 'Harmonize', 'Harmonize Bella Prime LTDA', 'email', 'harmonizequip@gmail.com', 2, true, true),
  ('laser_dream', 'Laser Dream', 'Laser Dream Campina Grande LTDA', 'aleatoria', 'ed21011f-1880-4293-9cb3-cdc087ac80de', 3, true, false)
on conflict (codigo) do nothing;

alter table public.contas_pix enable row level security;
drop policy if exists "contas_pix_select" on public.contas_pix;
create policy "contas_pix_select" on public.contas_pix for select
  using (has_module_permission('financeiro') or has_module_permission('agenda') or has_module_permission('configuracoes'));
grant select on public.contas_pix to authenticated;
revoke all on public.contas_pix from anon;

drop trigger if exists trg_somente_leitura on public.contas_pix;
create trigger trg_somente_leitura before insert or update or delete on public.contas_pix
  for each statement execute function public.bloquear_somente_leitura();

-- Pagamento PIX aponta para a conta pelo código (antes: lista fixa no check).
alter table public.rental_payments drop constraint if exists rental_payments_pix_conta_check;
alter table public.rental_payments drop constraint if exists rental_payments_pix_conta_fkey;
alter table public.rental_payments
  add constraint rental_payments_pix_conta_fkey foreign key (pix_conta) references public.contas_pix(codigo);
comment on column public.rental_payments.pix_conta is
  'Conta PIX que recebeu (contas_pix.codigo: eder, harmonize, laser_dream e as que o dono cadastrar). Obrigatório quando forma = pix, e só faz sentido nesse caso.';

-- Cria (p_id nulo) ou altera uma conta. O código nasce do rótulo e não muda
-- depois (é o que fica gravado nos pagamentos).
create or replace function public.salvar_conta_pix(
  p_id uuid,
  p_rotulo text,
  p_titular text,
  p_tipo_chave text,
  p_chave text,
  p_ativa boolean default true,
  p_padrao boolean default false,
  p_ordem integer default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rotulo text := btrim(coalesce(p_rotulo, ''));
  v_titular text := btrim(coalesce(p_titular, ''));
  v_tipo text := lower(btrim(coalesce(p_tipo_chave, '')));
  v_chave text := btrim(coalesce(p_chave, ''));
  v_antes contas_pix%rowtype;
  v_codigo text;
  v_base text;
  v_n int := 1;
  v_id uuid;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Sem permissão para mexer nas contas PIX.';
  end if;
  if v_rotulo = '' or length(v_rotulo) > 40 then
    raise exception 'Escreva um nome curto para a conta (até 40 caracteres).';
  end if;
  if v_titular = '' or length(v_titular) > 120 then
    raise exception 'Escreva o nome do titular (favorecido).';
  end if;
  if v_tipo not in ('cpf', 'cnpj', 'email', 'telefone', 'aleatoria') then
    raise exception 'Tipo de chave inválido.';
  end if;
  if v_chave = '' or length(v_chave) > 120 then
    raise exception 'Escreva a chave PIX.';
  end if;
  if v_tipo in ('cpf', 'cnpj', 'telefone') then
    v_chave := regexp_replace(v_chave, '[^0-9+]', '', 'g');
    if v_tipo = 'cpf' and length(v_chave) <> 11 then raise exception 'CPF precisa ter 11 números.'; end if;
    if v_tipo = 'cnpj' and length(v_chave) <> 14 then raise exception 'CNPJ precisa ter 14 números.'; end if;
    if v_tipo = 'telefone' and length(regexp_replace(v_chave, '\D', '', 'g')) < 10 then raise exception 'Telefone incompleto.'; end if;
  end if;
  if v_tipo = 'email' and v_chave !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'E-mail inválido.';
  end if;
  if coalesce(p_padrao, false) and not coalesce(p_ativa, true) then
    raise exception 'A conta padrão precisa estar ativa.';
  end if;

  if p_id is null then
    v_base := left(regexp_replace(lower(translate(v_rotulo,
      'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ',
      'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC')), '[^a-z0-9]+', '_', 'g'), 30);
    v_base := btrim(v_base, '_');
    if length(v_base) < 2 then v_base := 'conta'; end if;
    v_codigo := v_base;
    while exists (select 1 from contas_pix where codigo = v_codigo) loop
      v_n := v_n + 1;
      v_codigo := v_base || '_' || v_n;
    end loop;
    if coalesce(p_padrao, false) then
      update contas_pix set padrao = false where padrao;
    end if;
    insert into contas_pix (codigo, rotulo, titular, tipo_chave, chave, ordem, ativa, padrao)
    values (v_codigo, v_rotulo, v_titular, v_tipo, v_chave,
            coalesce(p_ordem, (select coalesce(max(ordem), 0) + 1 from contas_pix)),
            coalesce(p_ativa, true), coalesce(p_padrao, false))
    returning id into v_id;
    perform registrar_movimentacao('criado', 'contas_pix', v_id,
      'Conta PIX criada: ' || v_rotulo || ' (' || v_titular || ')',
      jsonb_build_object('codigo', v_codigo, 'tipo_chave', v_tipo, 'chave', v_chave));
    return v_id;
  end if;

  select * into v_antes from contas_pix where id = p_id for update;
  if not found then
    raise exception 'Conta PIX não encontrada.';
  end if;
  if v_antes.padrao and not coalesce(p_padrao, false) then
    raise exception 'Escolha outra conta como padrão antes de tirar o padrão desta.';
  end if;
  if coalesce(p_padrao, false) and not v_antes.padrao then
    update contas_pix set padrao = false where padrao;
  end if;
  update contas_pix
     set rotulo = v_rotulo, titular = v_titular, tipo_chave = v_tipo, chave = v_chave,
         ativa = coalesce(p_ativa, true), padrao = coalesce(p_padrao, false),
         ordem = coalesce(p_ordem, ordem), updated_at = now()
   where id = p_id;
  perform registrar_movimentacao('editado', 'contas_pix', p_id,
    'Conta PIX alterada: ' || v_rotulo,
    jsonb_build_object(
      'antes', jsonb_build_object('rotulo', v_antes.rotulo, 'titular', v_antes.titular, 'tipo_chave', v_antes.tipo_chave,
                                  'chave', v_antes.chave, 'ativa', v_antes.ativa, 'padrao', v_antes.padrao),
      'depois', jsonb_build_object('rotulo', v_rotulo, 'titular', v_titular, 'tipo_chave', v_tipo,
                                   'chave', v_chave, 'ativa', coalesce(p_ativa, true), 'padrao', coalesce(p_padrao, false))));
  return p_id;
end;
$$;

-- Apaga só conta que nunca recebeu pagamento e não é a padrão.
create or replace function public.excluir_conta_pix(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c contas_pix%rowtype;
  v_qtd int;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Sem permissão para mexer nas contas PIX.';
  end if;
  select * into v_c from contas_pix where id = p_id for update;
  if not found then
    raise exception 'Conta PIX não encontrada.';
  end if;
  if v_c.padrao then
    raise exception 'A conta padrão não pode ser apagada: escolha outra como padrão antes.';
  end if;
  select count(*) into v_qtd from rental_payments where pix_conta = v_c.codigo;
  if v_qtd > 0 then
    raise exception 'A conta "%" já recebeu % pagamento(s): desative em vez de apagar.', v_c.rotulo, v_qtd;
  end if;
  delete from contas_pix where id = p_id;
  perform registrar_movimentacao('excluido', 'contas_pix', p_id,
    'Conta PIX apagada: ' || v_c.rotulo,
    jsonb_build_object('codigo', v_c.codigo, 'titular', v_c.titular, 'chave', v_c.chave));
end;
$$;

revoke execute on function public.salvar_conta_pix(uuid, text, text, text, text, boolean, boolean, integer) from public, anon;
revoke execute on function public.excluir_conta_pix(uuid) from public, anon;
grant execute on function public.salvar_conta_pix(uuid, text, text, text, text, boolean, boolean, integer) to authenticated, service_role;
grant execute on function public.excluir_conta_pix(uuid) to authenticated, service_role;

-- ============================================================
-- CIDADES DO ENCAIXE (2026-10-24, migration 2026-10-24-cidades-coordenadas.sql)
-- ============================================================
-- Cidades do encaixe no banco (24/10/2026, etapa 2b).
-- A lista fixa de lib/cidades-coordenadas.ts (posição de cada cidade, usada no
-- encaixe de datas livres para medir distância em linha reta) passa para a
-- tabela cidades_coordenadas, editável em Configurações > Cidades. A migration
-- copia exatamente as cidades de hoje; o app continua com a lista fixa de
-- reserva se a tabela não puder ser lida.
--   1. normalizar_cidade(texto): igual a normalizarCidade do app
--      ("JOÃO PESSOA - PB" vira "joao pessoa").
--   2. Tabela cidades_coordenadas (nome normalizado único).
--   3. Escrita só por salvar_cidade e excluir_cidade.
-- Não apaga nem altera dados existentes.

create or replace function public.normalizar_cidade(p_nome text)
returns text
language sql
immutable
set search_path = public
as $$
  select btrim(regexp_replace(regexp_replace(
    lower(translate(coalesce(p_nome, ''),
      'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
      'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN')),
    '\s*[-/,(].*$', ''), '\s+', ' ', 'g'));
$$;

create table if not exists public.cidades_coordenadas (
  id uuid primary key default gen_random_uuid(),
  nome text not null unique check (nome <> '' and nome = public.normalizar_cidade(nome)),
  nome_exibicao text not null check (length(btrim(nome_exibicao)) between 1 and 80),
  uf text check (uf is null or uf ~ '^[A-Z]{2}$'),
  latitude numeric(9,6) not null check (latitude between -90 and 90),
  longitude numeric(9,6) not null check (longitude between -180 and 180),
  created_at timestamptz not null default now()
);

comment on table public.cidades_coordenadas is
  'Posição das cidades para o encaixe de datas livres (distância em linha reta). nome = normalizar_cidade(nome_exibicao). Escrita só por salvar_cidade e excluir_cidade.';

-- Cidades de hoje (geradas de lib/cidades-coordenadas.ts por script).
insert into public.cidades_coordenadas (nome, nome_exibicao, uf, latitude, longitude)
values
  ('recife', 'Recife', 'PE', -8.0476, -34.877),
  ('olinda', 'Olinda', 'PE', -8.0089, -34.8553),
  ('paulista', 'Paulista', 'PE', -7.9408, -34.8728),
  ('jaboatao dos guararapes', 'Jaboatão dos Guararapes', 'PE', -8.1128, -35.0147),
  ('jaboatao', 'Jaboatão', 'PE', -8.1128, -35.0147),
  ('camaragibe', 'Camaragibe', 'PE', -8.0236, -34.9814),
  ('sao lourenco da mata', 'São Lourenço da Mata', 'PE', -8.0022, -35.0181),
  ('moreno', 'Moreno', 'PE', -8.1186, -35.0922),
  ('abreu e lima', 'Abreu e Lima', 'PE', -7.9008, -34.8986),
  ('igarassu', 'Igarassu', 'PE', -7.8342, -34.9064),
  ('itamaraca', 'Itamaracá', 'PE', -7.7478, -34.8256),
  ('ilha de itamaraca', 'Ilha de Itamaracá', 'PE', -7.7478, -34.8256),
  ('cabo de santo agostinho', 'Cabo de Santo Agostinho', 'PE', -8.2836, -35.0353),
  ('ipojuca', 'Ipojuca', 'PE', -8.3986, -35.0639),
  ('porto de galinhas', 'Porto de Galinhas', 'PE', -8.5039, -35.0047),
  ('escada', 'Escada', 'PE', -8.3592, -35.2236),
  ('sirinhaem', 'Sirinhaém', 'PE', -8.5908, -35.1161),
  ('tamandare', 'Tamandaré', 'PE', -8.76, -35.1047),
  ('palmares', 'Palmares', 'PE', -8.6833, -35.5917),
  ('vitoria de santo antao', 'Vitória de Santo Antão', 'PE', -8.1181, -35.2914),
  ('gravata', 'Gravatá', 'PE', -8.2011, -35.5647),
  ('bezerros', 'Bezerros', 'PE', -8.2333, -35.7967),
  ('caruaru', 'Caruaru', 'PE', -8.2836, -35.9761),
  ('bonito', 'Bonito', 'PE', -8.4703, -35.7286),
  ('bom jardim', 'Bom Jardim', 'PE', -7.7961, -35.5872),
  ('limoeiro', 'Limoeiro', 'PE', -7.8742, -35.45),
  ('carpina', 'Carpina', 'PE', -7.8508, -35.2544),
  ('surubim', 'Surubim', 'PE', -7.8331, -35.7547),
  ('goiana', 'Goiana', 'PE', -7.5606, -35.0025),
  ('timbauba', 'Timbaúba', 'PE', -7.505, -35.3183),
  ('santa cruz do capibaribe', 'Santa Cruz do Capibaribe', 'PE', -7.9572, -36.2047),
  ('toritama', 'Toritama', 'PE', -8.0067, -36.0567),
  ('belo jardim', 'Belo Jardim', 'PE', -8.3356, -36.4242),
  ('pesqueira', 'Pesqueira', 'PE', -8.3578, -36.6964),
  ('garanhuns', 'Garanhuns', 'PE', -8.8828, -36.4969),
  ('arcoverde', 'Arcoverde', 'PE', -8.4189, -37.0539),
  ('serra talhada', 'Serra Talhada', 'PE', -7.9858, -38.2958),
  ('sao jose do egito', 'São José do Egito', 'PE', -7.4789, -37.2742),
  ('petrolina', 'Petrolina', 'PE', -9.3986, -40.5008),
  ('joao pessoa', 'João Pessoa', 'PB', -7.1153, -34.861),
  ('cabedelo', 'Cabedelo', 'PB', -6.9811, -34.8339),
  ('bayeux', 'Bayeux', 'PB', -7.125, -34.9322),
  ('santa rita', 'Santa Rita', 'PB', -7.1139, -34.9781),
  ('conde', 'Conde', 'PB', -7.2597, -34.9075),
  ('mamanguape', 'Mamanguape', 'PB', -6.8386, -35.1261),
  ('sape', 'Sapé', 'PB', -7.0936, -35.2333),
  ('itabaiana', 'Itabaiana', 'PB', -7.3286, -35.3322),
  ('guarabira', 'Guarabira', 'PB', -6.8547, -35.49),
  ('campina grande', 'Campina Grande', 'PB', -7.2306, -35.8811),
  ('remigio', 'Remígio', 'PB', -6.9497, -35.8017),
  ('esperanca', 'Esperança', 'PB', -7.0225, -35.8597),
  ('areia', 'Areia', 'PB', -6.9628, -35.6919),
  ('queimadas', 'Queimadas', 'PB', -7.3583, -35.8981),
  ('monteiro', 'Monteiro', 'PB', -7.8894, -37.12),
  ('patos', 'Patos', 'PB', -7.0244, -37.28),
  ('pombal', 'Pombal', 'PB', -6.7703, -37.8017),
  ('sousa', 'Sousa', 'PB', -6.7592, -38.2311),
  ('cajazeiras', 'Cajazeiras', 'PB', -6.89, -38.5569),
  ('maceio', 'Maceió', 'AL', -9.6658, -35.735),
  ('arapiraca', 'Arapiraca', 'AL', -9.7525, -36.6611),
  ('penedo', 'Penedo', 'AL', -10.29, -36.5858),
  ('natal', 'Natal', 'RN', -5.7945, -35.211),
  ('parnamirim', 'Parnamirim', 'RN', -5.9156, -35.2628),
  ('mossoro', 'Mossoró', 'RN', -5.1875, -37.3442),
  ('aracaju', 'Aracaju', 'SE', -10.9472, -37.0731),
  ('fortaleza', 'Fortaleza', 'CE', -3.7319, -38.5267),
  ('salvador', 'Salvador', 'BA', -12.9714, -38.5014),
  ('sao paulo', 'São Paulo', 'SP', -23.5505, -46.6333)
on conflict (nome) do nothing;

alter table public.cidades_coordenadas enable row level security;
drop policy if exists "cidades_coordenadas_select" on public.cidades_coordenadas;
create policy "cidades_coordenadas_select" on public.cidades_coordenadas for select
  using (has_module_permission('agenda') or has_module_permission('dashboard') or has_module_permission('configuracoes'));
grant select on public.cidades_coordenadas to authenticated;
revoke all on public.cidades_coordenadas from anon;

drop trigger if exists trg_somente_leitura on public.cidades_coordenadas;
create trigger trg_somente_leitura before insert or update or delete on public.cidades_coordenadas
  for each statement execute function public.bloquear_somente_leitura();

-- Cria ou atualiza (pelo nome normalizado) uma cidade.
create or replace function public.salvar_cidade(
  p_nome text,
  p_latitude numeric,
  p_longitude numeric,
  p_uf text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exibir text := regexp_replace(btrim(regexp_replace(coalesce(p_nome, ''), '\s*[-/,(].*$', '')), '\s+', ' ', 'g');
  v_nome text := normalizar_cidade(p_nome);
  v_uf text := nullif(upper(btrim(coalesce(p_uf, ''))), '');
  v_antes cidades_coordenadas%rowtype;
  v_id uuid;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Sem permissão para mexer nas cidades.';
  end if;
  if v_nome = '' or length(v_exibir) > 80 then
    raise exception 'Escreva o nome da cidade.';
  end if;
  if p_latitude is null or p_longitude is null
     or p_latitude not between -90 and 90 or p_longitude not between -180 and 180 then
    raise exception 'Latitude ou longitude inválida.';
  end if;
  if v_uf is not null and v_uf !~ '^[A-Z]{2}$' then
    raise exception 'UF deve ter duas letras (ex.: PE).';
  end if;

  select * into v_antes from cidades_coordenadas where nome = v_nome for update;
  if found then
    update cidades_coordenadas
       set nome_exibicao = v_exibir, uf = coalesce(v_uf, uf), latitude = round(p_latitude, 6), longitude = round(p_longitude, 6)
     where id = v_antes.id;
    perform registrar_movimentacao('editado', 'cidades_coordenadas', v_antes.id,
      'Cidade alterada: ' || v_exibir,
      jsonb_build_object('antes', jsonb_build_object('lat', v_antes.latitude, 'lon', v_antes.longitude, 'uf', v_antes.uf),
                         'depois', jsonb_build_object('lat', round(p_latitude, 6), 'lon', round(p_longitude, 6), 'uf', coalesce(v_uf, v_antes.uf))));
    return v_antes.id;
  end if;

  insert into cidades_coordenadas (nome, nome_exibicao, uf, latitude, longitude)
  values (v_nome, v_exibir, v_uf, round(p_latitude, 6), round(p_longitude, 6))
  returning id into v_id;
  perform registrar_movimentacao('criado', 'cidades_coordenadas', v_id,
    'Cidade cadastrada: ' || v_exibir,
    jsonb_build_object('nome', v_nome, 'lat', round(p_latitude, 6), 'lon', round(p_longitude, 6), 'uf', v_uf));
  return v_id;
end;
$$;

create or replace function public.excluir_cidade(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c cidades_coordenadas%rowtype;
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Sem permissão para mexer nas cidades.';
  end if;
  select * into v_c from cidades_coordenadas where id = p_id for update;
  if not found then
    raise exception 'Cidade não encontrada.';
  end if;
  delete from cidades_coordenadas where id = p_id;
  perform registrar_movimentacao('excluido', 'cidades_coordenadas', p_id,
    'Cidade removida: ' || v_c.nome_exibicao,
    jsonb_build_object('nome', v_c.nome, 'lat', v_c.latitude, 'lon', v_c.longitude, 'uf', v_c.uf));
end;
$$;

revoke execute on function public.normalizar_cidade(text) from public, anon;
revoke execute on function public.salvar_cidade(text, numeric, numeric, text) from public, anon;
revoke execute on function public.excluir_cidade(uuid) from public, anon;
grant execute on function public.normalizar_cidade(text) to authenticated, service_role;
grant execute on function public.salvar_cidade(text, numeric, numeric, text) to authenticated, service_role;
grant execute on function public.excluir_cidade(uuid) to authenticated, service_role;

-- ------------------------------------------------------------
-- CAMPANHAS (migrations/2026-10-25-campanhas.sql)
-- ------------------------------------------------------------
-- Campanhas: arte e mensagem enviadas uma a uma pelo WhatsApp (25/10/2026)
-- Pedido do dono: um público escolhido recebe a mesma arte e a mesma mensagem.
-- Nada sai sozinho: o dono toca em cada contato e marca o que aconteceu.
--   1. campanhas: nome, mensagem, arte (caminho no Storage), filtros do
--      público (jsonb), limite diário (1 a 100, padrão 15) e arquivada.
--   2. campanha_envios: um por cliente e campanha, com o status
--      (enviado, respondeu, agendou, nao_quer, pulado) e o texto exato enviado.
--   3. Escrita só pelas funções salvar_campanha, arquivar_campanha,
--      excluir_campanha, registrar_envio_campanha e desfazer_envio_campanha.
--   4. Pasta privada "campanhas" no Storage para as artes (mesmo padrão de
--      "comprovantes"; quem é só de visualização já fica barrado pelas
--      políticas restritivas gerais de storage.objects).
-- Aditivo: não apaga nem altera dados existentes.

create table if not exists public.campanhas (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (length(btrim(nome)) between 1 and 80),
  mensagem text not null check (length(btrim(mensagem)) between 1 and 2000),
  arte_path text check (arte_path is null or arte_path ~ '^arte/[A-Za-z0-9_-]{1,80}\.(jpg|jpeg|png|webp)$'),
  arte_nome text check (arte_nome is null or length(arte_nome) <= 200),
  filtros jsonb not null default '{}'::jsonb check (jsonb_typeof(filtros) = 'object'),
  limite_diario integer not null default 15 check (limite_diario between 1 and 100),
  arquivada boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null
);
create index if not exists campanhas_lista_idx on public.campanhas (arquivada, created_at desc);

comment on table public.campanhas is
  'Campanhas de WhatsApp enviadas um a um (arte fixa + mensagem com {saudacao}, {nome}, {cidade}). Público em filtros (jsonb, regras em lib/campanhas.ts). Escrita só por salvar_campanha, arquivar_campanha e excluir_campanha.';

create table if not exists public.campanha_envios (
  id uuid primary key default gen_random_uuid(),
  campanha_id uuid not null references public.campanhas(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  status text not null check (status in ('enviado', 'respondeu', 'agendou', 'nao_quer', 'pulado')),
  mensagem text check (mensagem is null or length(mensagem) <= 4000),
  enviado_em timestamptz,
  atualizado_em timestamptz not null default now(),
  unique (campanha_id, client_id)
);
create index if not exists campanha_envios_campanha_idx on public.campanha_envios (campanha_id, status);
create index if not exists campanha_envios_cliente_idx on public.campanha_envios (client_id);

comment on table public.campanha_envios is
  'Um envio por campanha e cliente: enviado (com o texto exato), respondeu, agendou, nao_quer (sai de TODAS as campanhas) ou pulado. Escrita só por registrar_envio_campanha e desfazer_envio_campanha.';

alter table public.campanhas enable row level security;
alter table public.campanha_envios enable row level security;
drop policy if exists "campanhas_select" on public.campanhas;
create policy "campanhas_select" on public.campanhas for select
  using (has_module_permission('clientes'));
drop policy if exists "campanha_envios_select" on public.campanha_envios;
create policy "campanha_envios_select" on public.campanha_envios for select
  using (has_module_permission('clientes'));
grant select on public.campanhas to authenticated;
grant select on public.campanha_envios to authenticated;
revoke all on public.campanhas from anon;
revoke all on public.campanha_envios from anon;

drop trigger if exists trg_somente_leitura on public.campanhas;
create trigger trg_somente_leitura before insert or update or delete on public.campanhas
  for each statement execute function public.bloquear_somente_leitura();
drop trigger if exists trg_somente_leitura on public.campanha_envios;
create trigger trg_somente_leitura before insert or update or delete on public.campanha_envios
  for each statement execute function public.bloquear_somente_leitura();

-- Cria (p_id nulo) ou altera uma campanha. A mensagem só aceita as variáveis
-- {saudacao}, {nome} e {cidade} (a tela confere antes; aqui é a garantia).
create or replace function public.salvar_campanha(
  p_id uuid,
  p_nome text,
  p_mensagem text,
  p_arte_path text default null,
  p_arte_nome text default null,
  p_filtros jsonb default '{}'::jsonb,
  p_limite_diario integer default 15
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text := btrim(coalesce(p_nome, ''));
  v_msg text := btrim(replace(coalesce(p_mensagem, ''), E'\r', ''));
  v_arte text := nullif(btrim(coalesce(p_arte_path, '')), '');
  v_arte_nome text := left(nullif(btrim(coalesce(p_arte_nome, '')), ''), 200);
  v_filtros jsonb := coalesce(p_filtros, '{}'::jsonb);
  v_limite integer := coalesce(p_limite_diario, 15);
  v_antes campanhas%rowtype;
  v_id uuid;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para mexer em campanhas.';
  end if;
  if v_nome = '' or length(v_nome) > 80 then
    raise exception 'Dê um nome curto à campanha (até 80 caracteres).';
  end if;
  if v_msg = '' then
    raise exception 'Escreva a mensagem da campanha.';
  end if;
  if length(v_msg) > 2000 then
    raise exception 'Mensagem longa demais (máximo 2.000 caracteres).';
  end if;
  if regexp_replace(v_msg, '\{(saudacao|nome|cidade)\}', '', 'g') ~ '[{}]' then
    raise exception 'A mensagem tem variável desconhecida ou chave sem par. Use só {saudacao}, {nome} e {cidade}.';
  end if;
  if v_arte is not null and v_arte !~ '^arte/[A-Za-z0-9_-]{1,80}\.(jpg|jpeg|png|webp)$' then
    raise exception 'Caminho da arte inválido.';
  end if;
  if jsonb_typeof(v_filtros) <> 'object' then
    raise exception 'Filtros do público inválidos.';
  end if;
  if v_limite not between 1 and 100 then
    raise exception 'O limite diário vai de 1 a 100 envios.';
  end if;
  if v_arte is null then
    v_arte_nome := null;
  end if;

  if p_id is null then
    insert into campanhas (nome, mensagem, arte_path, arte_nome, filtros, limite_diario, created_by)
    values (v_nome, v_msg, v_arte, v_arte_nome, v_filtros, v_limite, auth.uid())
    returning id into v_id;
    perform registrar_movimentacao('criado', 'campanha', v_id,
      'Campanha criada: ' || v_nome,
      jsonb_build_object('limite_diario', v_limite, 'com_arte', v_arte is not null));
    return v_id;
  end if;

  select * into v_antes from campanhas where id = p_id for update;
  if not found then
    raise exception 'Campanha não encontrada.';
  end if;
  update campanhas
     set nome = v_nome, mensagem = v_msg, arte_path = v_arte, arte_nome = v_arte_nome,
         filtros = v_filtros, limite_diario = v_limite, updated_at = now()
   where id = p_id;
  perform registrar_movimentacao('editado', 'campanha', p_id,
    'Campanha alterada: ' || v_nome,
    jsonb_build_object(
      'antes', jsonb_build_object('nome', v_antes.nome, 'mensagem', v_antes.mensagem, 'arte_path', v_antes.arte_path,
                                  'limite_diario', v_antes.limite_diario, 'filtros', v_antes.filtros),
      'depois', jsonb_build_object('nome', v_nome, 'mensagem', v_msg, 'arte_path', v_arte,
                                   'limite_diario', v_limite, 'filtros', v_filtros)));
  return p_id;
end;
$$;

-- Arquiva ou desarquiva (alterna). Devolve o novo estado.
create or replace function public.arquivar_campanha(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c campanhas%rowtype;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para mexer em campanhas.';
  end if;
  select * into v_c from campanhas where id = p_id for update;
  if not found then
    raise exception 'Campanha não encontrada.';
  end if;
  update campanhas set arquivada = not v_c.arquivada, updated_at = now() where id = p_id;
  perform registrar_movimentacao('editado', 'campanha', p_id,
    case when v_c.arquivada then 'Campanha desarquivada: ' else 'Campanha arquivada: ' end || v_c.nome,
    jsonb_build_object('arquivada', not v_c.arquivada));
  return not v_c.arquivada;
end;
$$;

-- Apaga só campanha sem nenhum envio registrado; com envios, arquivar.
-- Devolve o caminho da arte para a tela apagar o arquivo do Storage.
create or replace function public.excluir_campanha(p_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c campanhas%rowtype;
  v_qtd int;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para mexer em campanhas.';
  end if;
  select * into v_c from campanhas where id = p_id for update;
  if not found then
    raise exception 'Campanha não encontrada.';
  end if;
  select count(*) into v_qtd from campanha_envios where campanha_id = p_id;
  if v_qtd > 0 then
    raise exception 'A campanha "%" já tem % envio(s) registrado(s): arquive em vez de apagar.', v_c.nome, v_qtd;
  end if;
  delete from campanhas where id = p_id;
  perform registrar_movimentacao('excluido', 'campanha', p_id,
    'Campanha apagada: ' || v_c.nome,
    jsonb_build_object('mensagem', v_c.mensagem, 'arte_path', v_c.arte_path));
  return v_c.arte_path;
end;
$$;

-- (versão da migration 2026-10-26-campanha-registra-anotacao.sql: grava anotação na cliente)
-- Cria ou atualiza o envio de uma cliente numa campanha. 'enviado' grava a
-- hora do envio (a primeira) e o texto exato; os outros status mantêm a hora.
-- Campanha arquivada não recebe envio novo (só muda o que já existe).
-- Cada mudança de status (menos 'pulado') vira anotação da cliente.
create or replace function public.registrar_envio_campanha(
  p_campanha uuid,
  p_client uuid,
  p_status text,
  p_mensagem text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_msg text := nullif(btrim(coalesce(p_mensagem, '')), '');
  v_c campanhas%rowtype;
  v_cliente text;
  v_antes campanha_envios%rowtype;
  v_id uuid;
  v_rotulo text;
  v_enviado_em timestamptz;
  v_texto_enviado text;
  v_anotacao text;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para registrar envios de campanha.';
  end if;
  if v_status not in ('enviado', 'respondeu', 'agendou', 'nao_quer', 'pulado') then
    raise exception 'Situação inválida.';
  end if;
  if v_msg is not null and length(v_msg) > 4000 then
    raise exception 'Mensagem longa demais.';
  end if;
  select * into v_c from campanhas where id = p_campanha;
  if not found then
    raise exception 'Campanha não encontrada.';
  end if;
  select name into v_cliente from clients where id = p_client;
  if v_cliente is null then
    raise exception 'Cliente não encontrada.';
  end if;
  if v_status = 'enviado' and v_msg is null then
    raise exception 'Mensagem vazia.';
  end if;

  v_rotulo := case v_status
    when 'enviado' then 'enviada para '
    when 'respondeu' then 'respondida por '
    when 'agendou' then 'virou agendamento de '
    when 'nao_quer' then 'recusada (não quer receber) por '
    else 'pulada para ' end;

  select * into v_antes from campanha_envios where campanha_id = p_campanha and client_id = p_client for update;
  if not found then
    if v_c.arquivada then
      raise exception 'Campanha arquivada: desarquive para continuar enviando.';
    end if;
    insert into campanha_envios (campanha_id, client_id, status, mensagem, enviado_em, atualizado_em)
    values (p_campanha, p_client, v_status, v_msg,
            case when v_status = 'enviado' then now() end, now())
    returning id, enviado_em, mensagem into v_id, v_enviado_em, v_texto_enviado;
    perform registrar_movimentacao('criado', 'envio_campanha', v_id,
      'Campanha "' || v_c.nome || '" ' || v_rotulo || v_cliente,
      jsonb_build_object('client_id', p_client, 'campanha_id', p_campanha, 'status', v_status));
  else
    update campanha_envios
       set status = v_status,
           mensagem = coalesce(v_msg, mensagem),
           enviado_em = case when v_status = 'enviado' then coalesce(enviado_em, now()) else enviado_em end,
           atualizado_em = now()
     where id = v_antes.id
    returning id, enviado_em, mensagem into v_id, v_enviado_em, v_texto_enviado;
    perform registrar_movimentacao('editado', 'envio_campanha', v_antes.id,
      'Campanha "' || v_c.nome || '" ' || v_rotulo || v_cliente,
      jsonb_build_object('client_id', p_client, 'campanha_id', p_campanha, 'antes', v_antes.status, 'depois', v_status));
  end if;

  -- Anotação na cliente: só quando o status muda (v_antes.status é nulo se o
  -- envio é novo) e nunca para 'pulado'.
  if v_status <> 'pulado' and v_status is distinct from v_antes.status then
    v_anotacao := 'Campanha «' || v_c.nome || '»: ' || case v_status
      when 'enviado' then
        'mensagem enviada em '
        || to_char(v_enviado_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY')
        || ' às ' || to_char(v_enviado_em at time zone 'America/Sao_Paulo', 'HH24:MI')
        || ' (horário de Brasília). Texto enviado: ' || coalesce(v_texto_enviado, '')
      when 'respondeu' then 'respondeu.'
      when 'agendou' then 'agendou.'
      else 'pediu para não receber campanhas.' end;
    if length(v_anotacao) > 2000 then
      v_anotacao := left(v_anotacao, 1999) || '…';
    end if;
    insert into cliente_anotacoes (client_id, texto, origem, created_by)
    values (p_client, v_anotacao, 'campanha', auth.uid());
  end if;

  return v_id;
end;
$$;

-- Desfaz o envio (apaga a linha): a cliente volta para a fila da campanha.
-- Se houve contato, a anotação "envio desfeito" fica no histórico da cliente.
create or replace function public.desfazer_envio_campanha(p_campanha uuid, p_client uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_e campanha_envios%rowtype;
  v_nome_campanha text;
  v_cliente text;
begin
  if not has_module_permission('clientes') then
    raise exception 'Sem permissão para mexer em envios de campanha.';
  end if;
  select * into v_e from campanha_envios where campanha_id = p_campanha and client_id = p_client for update;
  if not found then
    raise exception 'Envio não encontrado.';
  end if;
  select nome into v_nome_campanha from campanhas where id = p_campanha;
  select name into v_cliente from clients where id = p_client;
  delete from campanha_envios where id = v_e.id;
  perform registrar_movimentacao('excluido', 'envio_campanha', v_e.id,
    'Envio desfeito: campanha "' || coalesce(v_nome_campanha, '') || '" para ' || coalesce(v_cliente, 'cliente'),
    jsonb_build_object('client_id', p_client, 'campanha_id', p_campanha, 'status', v_e.status,
                       'mensagem', v_e.mensagem, 'enviado_em', v_e.enviado_em));
  if v_e.status <> 'pulado' or v_e.enviado_em is not null then
    insert into cliente_anotacoes (client_id, texto, origem, created_by)
    values (p_client, 'Campanha «' || coalesce(v_nome_campanha, '') || '»: envio desfeito (voltou para a fila).',
            'campanha', auth.uid());
  end if;
end;
$$;

revoke execute on function public.salvar_campanha(uuid, text, text, text, text, jsonb, integer) from public, anon;
revoke execute on function public.arquivar_campanha(uuid) from public, anon;
revoke execute on function public.excluir_campanha(uuid) from public, anon;
revoke execute on function public.registrar_envio_campanha(uuid, uuid, text, text) from public, anon;
revoke execute on function public.desfazer_envio_campanha(uuid, uuid) from public, anon;
grant execute on function public.salvar_campanha(uuid, text, text, text, text, jsonb, integer) to authenticated, service_role;
grant execute on function public.arquivar_campanha(uuid) to authenticated, service_role;
grant execute on function public.excluir_campanha(uuid) to authenticated, service_role;
grant execute on function public.registrar_envio_campanha(uuid, uuid, text, text) to authenticated, service_role;
grant execute on function public.desfazer_envio_campanha(uuid, uuid) to authenticated, service_role;

-- Pasta privada "campanhas" no Storage (artes das campanhas), com o módulo
-- clientes. Mesmo padrão de "comprovantes". As políticas restritivas gerais
-- (somente_leitura_nao_envia/altera/apaga) já barram quem é só de visualização.
do $campanhas$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sem Storage do Supabase: pasta de campanhas não criada.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('campanhas', 'campanhas', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "campanhas_ler" on storage.objects;
  drop policy if exists "campanhas_enviar" on storage.objects;
  drop policy if exists "campanhas_apagar" on storage.objects;

  create policy "campanhas_ler" on storage.objects for select to authenticated
    using (bucket_id = 'campanhas' and public.has_module_permission('clientes'));
  create policy "campanhas_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'campanhas' and public.has_module_permission('clientes'));
  create policy "campanhas_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'campanhas' and public.has_module_permission('clientes'));
end
$campanhas$;


-- ============================================================
-- migrations/2026-10-30-pacientes.sql
-- ============================================================
-- Cadastro de pacientes do Planejador HIPRO (pedido do dono, 30/10/2026).
--
-- Cada paciente pertence à cliente (profissional) que o atende: o paciente da
-- Dra. Ana fica com a Dra. Ana, e no portal ela vê só os dela. Todo
-- planejamento com nome de paciente fica ligado a um cadastro
-- (planejamentos.paciente_id), então a ficha do paciente junta todas as
-- sessões, mesmo quando o procedimento se repete ou muda de área.
--
-- salvar_planejamento não muda de assinatura: o editor manda o id escolhido
-- dentro do estado (estado.pacienteId). Sem id, a função acha o paciente da
-- mesma cliente pelo nome (sem acento, maiúscula nem espaço sobrando) ou cria.
-- Os planejamentos que já existem ganham o cadastro no fim deste script.

-- 1. Nome comparável: "  JOÃO  da Silva " = "joao da silva" (igual a normalizarNome em lib/historico-paciente.ts).
create or replace function public.normalizar_nome_paciente(p_nome text)
returns text
language sql
immutable
set search_path = public
as $$
  select btrim(regexp_replace(
    lower(translate(coalesce(p_nome, ''),
      'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
      'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN')),
    '\s+', ' ', 'g'));
$$;
revoke execute on function public.normalizar_nome_paciente(text) from public, anon;
grant execute on function public.normalizar_nome_paciente(text) to authenticated, service_role;

-- 2. Tabela.
create table if not exists public.pacientes (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.clients(id) on delete cascade,
  nome text not null check (btrim(nome) <> ''),
  whatsapp text,
  nascimento date,
  observacoes text,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pacientes_cliente_nome_idx on public.pacientes (client_id, public.normalizar_nome_paciente(nome));
alter table public.pacientes enable row level security;
drop policy if exists "pacientes_select" on public.pacientes;
create policy "pacientes_select" on public.pacientes for select using (has_module_permission('agenda'));
drop policy if exists "pacientes_select_cliente" on public.pacientes;
create policy "pacientes_select_cliente" on public.pacientes for select
  using (client_id is not null and client_id = public.cliente_do_usuario());
grant select on public.pacientes to authenticated;
drop trigger if exists trg_somente_leitura on public.pacientes;
create trigger trg_somente_leitura before insert or update or delete on public.pacientes
  for each statement execute function public.bloquear_somente_leitura();
comment on table public.pacientes is
  'Pacientes do Planejador HIPRO, cada um da cliente (profissional) que o atende. planejamentos.paciente_id liga cada planejamento ao cadastro. Escrito só por salvar_paciente, juntar_pacientes, excluir_paciente e salvar_planejamento.';

alter table public.planejamentos add column if not exists paciente_id uuid references public.pacientes(id) on delete set null;
create index if not exists planejamentos_paciente_idx on public.planejamentos (paciente_id) where paciente_id is not null;

-- 3. Salvar planejamento: liga ao paciente (escolhido ou achado pelo nome).
create or replace function public.salvar_planejamento(p_id uuid, p_client_id uuid, p_calendar_event_id uuid, p_estado jsonb, p_total integer default 0)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_id;
  v_e jsonb := coalesce(p_estado, '{}'::jsonb);
  v_data date;
  v_retorno date;
  v_saldo integer;
  v_cliente uuid := cliente_do_usuario();
  v_client_id uuid := p_client_id;
  v_evento uuid := p_calendar_event_id;
  v_nome text;
  v_paciente uuid;
  v_antigo uuid;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para salvar planejamentos.';
  end if;
  if v_cliente is not null then
    v_client_id := v_cliente;
    if v_id is null then
      v_evento := null;
    else
      select calendar_event_id into v_evento from planejamentos where id = v_id and client_id = v_cliente;
      if not found then raise exception 'Planejamento não encontrado.'; end if;
    end if;
  end if;
  if jsonb_typeof(v_e) <> 'object' then
    raise exception 'Planejamento inválido.';
  end if;
  if pg_column_size(v_e) > 2000000 then
    raise exception 'Planejamento grande demais.';
  end if;
  begin v_data := nullif(v_e ->> 'data', '')::date; exception when others then v_data := null; end;
  begin v_retorno := nullif(v_e ->> 'dataRetorno', '')::date; exception when others then v_retorno := null; end;
  begin v_saldo := coalesce(nullif(v_e ->> 'saldoTotal', '')::integer, 0); exception when others then v_saldo := 0; end;

  -- Paciente: o escolhido na tela (se for da mesma cliente) ou o de mesmo nome; sem nenhum, cria.
  v_nome := nullif(btrim(regexp_replace(coalesce(v_e ->> 'paciente', ''), '\s+', ' ', 'g')), '');
  if v_nome is not null then
    begin
      select id, nome into v_paciente, v_nome from pacientes
       where id = nullif(v_e ->> 'pacienteId', '')::uuid and client_id is not distinct from v_client_id;
    exception when others then v_paciente := null;
    end;
    if v_paciente is null then
      v_nome := nullif(btrim(regexp_replace(coalesce(v_e ->> 'paciente', ''), '\s+', ' ', 'g')), '');
      select id, nome into v_paciente, v_nome from pacientes
       where client_id is not distinct from v_client_id
         and normalizar_nome_paciente(nome) = normalizar_nome_paciente(v_nome)
       order by created_at limit 1;
      if v_paciente is null then
        v_nome := nullif(btrim(regexp_replace(coalesce(v_e ->> 'paciente', ''), '\s+', ' ', 'g')), '');
        insert into pacientes (client_id, nome) values (v_client_id, v_nome) returning id into v_paciente;
      end if;
    end if;
    v_e := v_e || jsonb_build_object('paciente', v_nome, 'pacienteId', v_paciente::text);
  else
    v_e := v_e - 'pacienteId';
  end if;

  if v_id is null then
    insert into planejamentos (client_id, calendar_event_id, paciente, paciente_id, data, data_retorno, procedimento, saldo_total, total_disparos, estado)
    values (v_client_id, v_evento, v_nome, v_paciente, coalesce(v_data, hoje_local()), v_retorno,
            nullif(btrim(v_e ->> 'procNome'), ''), v_saldo, greatest(coalesce(p_total, 0), 0), v_e)
    returning id into v_id;
    perform registrar_movimentacao('criado', 'planejamento', v_id,
      'Planejamento HIPRO criado' || coalesce(' para ' || v_nome, '')
        || case when v_cliente is not null then ' (pela cliente)' else '' end,
      jsonb_build_object('client_id', v_client_id, 'calendar_event_id', v_evento, 'paciente_id', v_paciente));
  else
    select paciente_id into v_antigo from planejamentos where id = v_id;
    update planejamentos set
      client_id = v_client_id,
      calendar_event_id = v_evento,
      paciente = v_nome,
      paciente_id = v_paciente,
      data = coalesce(v_data, data),
      data_retorno = v_retorno,
      procedimento = nullif(btrim(v_e ->> 'procNome'), ''),
      saldo_total = v_saldo,
      total_disparos = greatest(coalesce(p_total, 0), 0),
      estado = v_e,
      updated_at = now()
    where id = v_id and (v_cliente is null or client_id = v_cliente);
    if not found then raise exception 'Planejamento não encontrado.'; end if;
    -- Digitar o nome salva o plano várias vezes (R, RI, RIA...) e cada pausa criava um paciente.
    -- O cadastro que ficou para trás, recente, sem dados e sem outro planejamento, é apagado.
    if v_antigo is not null and v_antigo is distinct from v_paciente then
      delete from pacientes pa
       where pa.id = v_antigo
         and pa.created_at > now() - interval '1 day'
         and pa.whatsapp is null and pa.nascimento is null and pa.observacoes is null
         and pa.fotos_autorizadas_em is null
         and not exists (select 1 from planejamentos p where p.paciente_id = pa.id)
         and not exists (select 1 from paciente_fotos f where f.paciente_id = pa.id);
    end if;
  end if;
  return v_id;
end;
$$;
revoke execute on function public.salvar_planejamento(uuid, uuid, uuid, jsonb, integer) from public, anon;
grant execute on function public.salvar_planejamento(uuid, uuid, uuid, jsonb, integer) to authenticated, service_role;

-- 4. Ficha do paciente: criar ou editar. Trocar o nome leva junto os planejamentos dele.
create or replace function public.salvar_paciente(
  p_id uuid,
  p_client_id uuid,
  p_nome text,
  p_whatsapp text default null,
  p_nascimento date default null,
  p_observacoes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente uuid := cliente_do_usuario();
  v_client_id uuid := p_client_id;
  v_nome text := nullif(btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
  v_id uuid := p_id;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para salvar pacientes.';
  end if;
  if v_nome is null then raise exception 'Escreva o nome do paciente.'; end if;
  if length(v_nome) > 120 then raise exception 'Nome grande demais.'; end if;
  if v_cliente is not null then v_client_id := v_cliente; end if;

  if v_id is null then
    if exists (select 1 from pacientes where client_id is not distinct from v_client_id
                and normalizar_nome_paciente(nome) = normalizar_nome_paciente(v_nome)) then
      raise exception 'Já existe um paciente com esse nome.';
    end if;
    insert into pacientes (client_id, nome, whatsapp, nascimento, observacoes)
    values (v_client_id, v_nome, nullif(btrim(p_whatsapp), ''), p_nascimento, nullif(btrim(left(p_observacoes, 2000)), ''))
    returning id into v_id;
    perform registrar_movimentacao('criado', 'paciente', v_id, 'Paciente cadastrado: ' || v_nome,
      jsonb_build_object('client_id', v_client_id));
  else
    update pacientes set
      nome = v_nome,
      whatsapp = nullif(btrim(p_whatsapp), ''),
      nascimento = p_nascimento,
      observacoes = nullif(btrim(left(p_observacoes, 2000)), ''),
      updated_at = now()
    where id = v_id and (v_cliente is null or client_id = v_cliente);
    if not found then raise exception 'Paciente não encontrado.'; end if;
    update planejamentos set paciente = v_nome, estado = estado || jsonb_build_object('paciente', v_nome)
     where paciente_id = v_id and paciente is distinct from v_nome;
    perform registrar_movimentacao('editado', 'paciente', v_id, 'Ficha do paciente atualizada: ' || v_nome, '{}'::jsonb);
  end if;
  return v_id;
end;
$$;
revoke execute on function public.salvar_paciente(uuid, uuid, text, text, date, text) from public, anon;
grant execute on function public.salvar_paciente(uuid, uuid, text, text, date, text) to authenticated, service_role;

-- 5. Juntar dois cadastros do mesmo paciente (nome escrito de dois jeitos).
create or replace function public.juntar_pacientes(p_manter uuid, p_juntar uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente uuid := cliente_do_usuario();
  m pacientes%rowtype;
  j pacientes%rowtype;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para juntar pacientes.';
  end if;
  if p_manter = p_juntar then raise exception 'Escolha outro paciente.'; end if;
  select * into m from pacientes where id = p_manter and (v_cliente is null or client_id = v_cliente);
  select * into j from pacientes where id = p_juntar and (v_cliente is null or client_id = v_cliente);
  if m.id is null or j.id is null then raise exception 'Paciente não encontrado.'; end if;
  if m.client_id is distinct from j.client_id then raise exception 'Os dois pacientes precisam ser da mesma cliente.'; end if;

  update planejamentos set paciente_id = m.id, paciente = m.nome, estado = estado || jsonb_build_object('paciente', m.nome, 'pacienteId', m.id::text)
   where paciente_id = j.id;
  update pacientes set
    whatsapp = coalesce(whatsapp, j.whatsapp),
    nascimento = coalesce(nascimento, j.nascimento),
    observacoes = case when j.observacoes is null then observacoes
                       when observacoes is null then j.observacoes
                       else observacoes || E'\n' || j.observacoes end,
    updated_at = now()
   where id = m.id;
  delete from pacientes where id = j.id;
  perform registrar_movimentacao('editado', 'paciente', m.id,
    'Paciente ' || j.nome || ' juntado com ' || m.nome, jsonb_build_object('juntado', j.id));
end;
$$;
revoke execute on function public.juntar_pacientes(uuid, uuid) from public, anon;
grant execute on function public.juntar_pacientes(uuid, uuid) to authenticated, service_role;

-- 6. Excluir cadastro: só sem planejamento.
create or replace function public.excluir_paciente(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente uuid := cliente_do_usuario();
  v_nome text;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para excluir pacientes.';
  end if;
  if exists (select 1 from planejamentos where paciente_id = p_id) then
    raise exception 'Este paciente tem planejamentos. Apague os planejamentos antes, ou junte com outro paciente.';
  end if;
  delete from pacientes where id = p_id and (v_cliente is null or client_id = v_cliente) returning nome into v_nome;
  if not found then raise exception 'Paciente não encontrado.'; end if;
  perform registrar_movimentacao('excluido', 'paciente', p_id, 'Paciente excluído: ' || v_nome, '{}'::jsonb);
end;
$$;
revoke execute on function public.excluir_paciente(uuid) from public, anon;
grant execute on function public.excluir_paciente(uuid) to authenticated, service_role;

-- 7. Planejamentos que já existem: um cadastro por cliente e nome, com o nome mais recente.
insert into public.pacientes (client_id, nome, created_by, created_at)
select distinct on (pl.client_id, public.normalizar_nome_paciente(pl.paciente))
       pl.client_id, btrim(regexp_replace(pl.paciente, '\s+', ' ', 'g')), pl.created_by, pl.created_at
  from public.planejamentos pl
 where pl.paciente_id is null and coalesce(btrim(pl.paciente), '') <> ''
   and not exists (select 1 from public.pacientes pa
                    where pa.client_id is not distinct from pl.client_id
                      and public.normalizar_nome_paciente(pa.nome) = public.normalizar_nome_paciente(pl.paciente))
 order by pl.client_id, public.normalizar_nome_paciente(pl.paciente), pl.updated_at desc;

update public.planejamentos pl set
  paciente_id = pa.id,
  estado = pl.estado || jsonb_build_object('pacienteId', pa.id::text)
  from public.pacientes pa
 where pl.paciente_id is null and coalesce(btrim(pl.paciente), '') <> ''
   and pa.client_id is not distinct from pl.client_id
   and public.normalizar_nome_paciente(pa.nome) = public.normalizar_nome_paciente(pl.paciente);


-- ============================================================
-- migrations/2026-10-31-fotos-pacientes.sql
-- ============================================================
-- Fotos dos pacientes do Planejador HIPRO (piloto só para o dono, 31/10/2026).
--
-- Cada foto é de um paciente (tabela pacientes), de uma etapa (antes, imediato,
-- 30, 60 e 90 dias) e, se quiser, de uma área tratada e de um planejamento.
-- Os arquivos ficam na pasta privada "fotos-pacientes" do Storage:
--   p/<paciente_id>/<etapa>/<id>.jpg e p/<paciente_id>/<etapa>/<id>_mini.jpg
--
-- Piloto: só o dono (administrador ativo, que não é só de visualização nem
-- login de cliente) vê e envia. Clientes do portal e o acesso de
-- visualização não veem nada, nem a lista, nem os arquivos.
--
-- Foto só entra depois de marcar que o paciente autorizou o uso de imagem
-- (pacientes.fotos_autorizadas_em). O backup guarda a lista das fotos, não
-- os arquivos (como os comprovantes).

-- 1. Quem pode ver e enviar fotos: só o dono.
create or replace function public.pode_ver_fotos_paciente()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from profiles
     where id = auth.uid()
       and active
       and is_admin
       and not coalesce(somente_leitura, false)
       and cliente_id is null
  );
$$;
revoke execute on function public.pode_ver_fotos_paciente() from public, anon;
grant execute on function public.pode_ver_fotos_paciente() to authenticated, service_role;

-- 2. Autorização de uso de imagem do paciente.
alter table public.pacientes add column if not exists fotos_autorizadas_em timestamptz;
comment on column public.pacientes.fotos_autorizadas_em is
  'Quando o dono confirmou que o paciente autorizou o uso de imagem. Nulo: não autorizou, e nenhuma foto pode entrar.';

-- 3. Tabela das fotos.
create table if not exists public.paciente_fotos (
  id uuid primary key default gen_random_uuid(),
  paciente_id uuid not null references public.pacientes(id) on delete cascade,
  planejamento_id uuid references public.planejamentos(id) on delete set null,
  etapa text not null check (etapa in ('antes', 'imediato', 'd30', 'd60', 'd90')),
  area text check (area is null or length(area) <= 60),
  caminho text not null unique,
  miniatura text not null,
  largura int,
  altura int,
  tamanho_bytes int not null default 0,
  tirada_em date not null default public.hoje_local(),
  observacao text,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists paciente_fotos_paciente_etapa_idx on public.paciente_fotos (paciente_id, etapa, tirada_em);
alter table public.paciente_fotos enable row level security;
drop policy if exists "paciente_fotos_select" on public.paciente_fotos;
create policy "paciente_fotos_select" on public.paciente_fotos for select
  using (public.pode_ver_fotos_paciente());
grant select on public.paciente_fotos to authenticated;
drop trigger if exists trg_somente_leitura on public.paciente_fotos;
create trigger trg_somente_leitura before insert or update or delete on public.paciente_fotos
  for each statement execute function public.bloquear_somente_leitura();
comment on table public.paciente_fotos is
  'Fotos dos pacientes do Planejador HIPRO por etapa (antes, imediato, d30, d60, d90) e área. Arquivos na pasta privada fotos-pacientes do Storage. Piloto só para o dono (pode_ver_fotos_paciente). Escrita só por registrar_foto_paciente e excluir_foto_paciente.';

-- 4. Funções.
create or replace function public.definir_autorizacao_fotos(p_paciente_id uuid, p_autorizado boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
begin
  if not pode_ver_fotos_paciente() then
    raise exception 'Sem permissão para as fotos dos pacientes.';
  end if;
  select nome into v_nome from pacientes where id = p_paciente_id;
  if not found then raise exception 'Paciente não encontrado.'; end if;
  if not coalesce(p_autorizado, false)
     and exists (select 1 from paciente_fotos where paciente_id = p_paciente_id) then
    raise exception 'Apague as fotos antes de tirar a autorização.';
  end if;
  update pacientes set
    fotos_autorizadas_em = case when coalesce(p_autorizado, false) then now() else null end,
    updated_at = now()
   where id = p_paciente_id;
  perform registrar_movimentacao('editado', 'paciente', p_paciente_id,
    case when coalesce(p_autorizado, false)
         then 'Uso de imagem autorizado: ' || v_nome
         else 'Autorização de uso de imagem retirada: ' || v_nome end,
    jsonb_build_object('fotos_autorizadas', coalesce(p_autorizado, false)));
end;
$$;
revoke execute on function public.definir_autorizacao_fotos(uuid, boolean) from public, anon;
grant execute on function public.definir_autorizacao_fotos(uuid, boolean) to authenticated, service_role;

create or replace function public.registrar_foto_paciente(
  p_paciente_id uuid,
  p_etapa text,
  p_area text,
  p_caminho text,
  p_miniatura text,
  p_largura int,
  p_altura int,
  p_tamanho_bytes int,
  p_tirada_em date default null,
  p_planejamento_id uuid default null,
  p_observacao text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pac pacientes%rowtype;
  v_prefixo text;
  v_area text := nullif(left(btrim(coalesce(p_area, '')), 60), '');
  v_id uuid;
begin
  if not pode_ver_fotos_paciente() then
    raise exception 'Sem permissão para as fotos dos pacientes.';
  end if;
  select * into v_pac from pacientes where id = p_paciente_id;
  if v_pac.id is null then raise exception 'Paciente não encontrado.'; end if;
  if v_pac.fotos_autorizadas_em is null then
    raise exception 'Marque primeiro que o paciente autorizou as fotos.';
  end if;
  if p_etapa is null or p_etapa not in ('antes', 'imediato', 'd30', 'd60', 'd90') then
    raise exception 'Etapa inválida.';
  end if;
  v_prefixo := 'p/' || p_paciente_id::text || '/';
  if p_caminho is null or left(p_caminho, length(v_prefixo)) <> v_prefixo
     or p_miniatura is null or left(p_miniatura, length(v_prefixo)) <> v_prefixo then
    raise exception 'Caminho da foto inválido.';
  end if;
  if p_planejamento_id is not null
     and not exists (select 1 from planejamentos where id = p_planejamento_id and paciente_id = p_paciente_id) then
    raise exception 'Este planejamento não é deste paciente.';
  end if;

  insert into paciente_fotos (paciente_id, planejamento_id, etapa, area, caminho, miniatura,
                              largura, altura, tamanho_bytes, tirada_em, observacao)
  values (p_paciente_id, p_planejamento_id, p_etapa, v_area, p_caminho, p_miniatura,
          p_largura, p_altura, greatest(coalesce(p_tamanho_bytes, 0), 0),
          coalesce(p_tirada_em, hoje_local()), nullif(btrim(left(p_observacao, 1000)), ''))
  returning id into v_id;
  perform registrar_movimentacao('criado', 'paciente_foto', v_id,
    'Foto do paciente ' || v_pac.nome || ' (' || p_etapa || coalesce(', ' || v_area, '') || ')',
    jsonb_build_object('paciente_id', p_paciente_id, 'etapa', p_etapa, 'planejamento_id', p_planejamento_id));
  return v_id;
end;
$$;
revoke execute on function public.registrar_foto_paciente(uuid, text, text, text, text, int, int, int, date, uuid, text) from public, anon;
grant execute on function public.registrar_foto_paciente(uuid, text, text, text, text, int, int, int, date, uuid, text) to authenticated, service_role;

create or replace function public.excluir_foto_paciente(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  f paciente_fotos%rowtype;
  v_nome text;
begin
  if not pode_ver_fotos_paciente() then
    raise exception 'Sem permissão para as fotos dos pacientes.';
  end if;
  delete from paciente_fotos where id = p_id returning * into f;
  if f.id is null then raise exception 'Foto não encontrada.'; end if;
  select nome into v_nome from pacientes where id = f.paciente_id;
  perform registrar_movimentacao('excluido', 'paciente_foto', p_id,
    'Foto do paciente ' || coalesce(v_nome, '') || ' apagada (' || f.etapa || coalesce(', ' || f.area, '') || ')',
    jsonb_build_object('paciente_id', f.paciente_id, 'etapa', f.etapa));
  return jsonb_build_object('caminho', f.caminho, 'miniatura', f.miniatura);
end;
$$;
revoke execute on function public.excluir_foto_paciente(uuid) from public, anon;
grant execute on function public.excluir_foto_paciente(uuid) to authenticated, service_role;

create or replace function public.uso_fotos_pacientes()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  if not pode_ver_fotos_paciente() then
    raise exception 'Sem permissão para as fotos dos pacientes.';
  end if;
  select jsonb_build_object('fotos', count(*), 'bytes', coalesce(sum(tamanho_bytes), 0))
    into v from paciente_fotos;
  return v;
end;
$$;
revoke execute on function public.uso_fotos_pacientes() from public, anon;
grant execute on function public.uso_fotos_pacientes() to authenticated, service_role;

-- 5. Excluir e juntar pacientes passam a cuidar das fotos.
create or replace function public.juntar_pacientes(p_manter uuid, p_juntar uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente uuid := cliente_do_usuario();
  m pacientes%rowtype;
  j pacientes%rowtype;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para juntar pacientes.';
  end if;
  if p_manter = p_juntar then raise exception 'Escolha outro paciente.'; end if;
  select * into m from pacientes where id = p_manter and (v_cliente is null or client_id = v_cliente);
  select * into j from pacientes where id = p_juntar and (v_cliente is null or client_id = v_cliente);
  if m.id is null or j.id is null then raise exception 'Paciente não encontrado.'; end if;
  if m.client_id is distinct from j.client_id then raise exception 'Os dois pacientes precisam ser da mesma cliente.'; end if;

  update planejamentos set paciente_id = m.id, paciente = m.nome, estado = estado || jsonb_build_object('paciente', m.nome, 'pacienteId', m.id::text)
   where paciente_id = j.id;
  -- As fotos vão para o paciente mantido (os arquivos continuam no caminho antigo).
  update paciente_fotos set paciente_id = m.id where paciente_id = j.id;
  update pacientes set
    whatsapp = coalesce(whatsapp, j.whatsapp),
    nascimento = coalesce(nascimento, j.nascimento),
    observacoes = case when j.observacoes is null then observacoes
                       when observacoes is null then j.observacoes
                       else observacoes || E'\n' || j.observacoes end,
    fotos_autorizadas_em = coalesce(fotos_autorizadas_em, j.fotos_autorizadas_em),
    updated_at = now()
   where id = m.id;
  delete from pacientes where id = j.id;
  perform registrar_movimentacao('editado', 'paciente', m.id,
    'Paciente ' || j.nome || ' juntado com ' || m.nome, jsonb_build_object('juntado', j.id));
end;
$$;
revoke execute on function public.juntar_pacientes(uuid, uuid) from public, anon;
grant execute on function public.juntar_pacientes(uuid, uuid) to authenticated, service_role;

create or replace function public.excluir_paciente(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente uuid := cliente_do_usuario();
  v_nome text;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para excluir pacientes.';
  end if;
  if exists (select 1 from planejamentos where paciente_id = p_id) then
    raise exception 'Este paciente tem planejamentos. Apague os planejamentos antes, ou junte com outro paciente.';
  end if;
  if exists (select 1 from paciente_fotos where paciente_id = p_id) then
    raise exception 'Este paciente tem fotos. Apague as fotos antes.';
  end if;
  delete from pacientes where id = p_id and (v_cliente is null or client_id = v_cliente) returning nome into v_nome;
  if not found then raise exception 'Paciente não encontrado.'; end if;
  perform registrar_movimentacao('excluido', 'paciente', p_id, 'Paciente excluído: ' || v_nome, '{}'::jsonb);
end;
$$;
revoke execute on function public.excluir_paciente(uuid) from public, anon;
grant execute on function public.excluir_paciente(uuid) to authenticated, service_role;

-- 6. Pasta privada "fotos-pacientes" no Storage, só para o dono.
-- As políticas restritivas gerais (somente_leitura_nao_envia/altera/apaga)
-- também barram quem é só de visualização.
do $fotospac$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sem Storage do Supabase: pasta de fotos dos pacientes não criada.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('fotos-pacientes', 'fotos-pacientes', false, 5242880, array['image/jpeg', 'image/webp'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "fotos_pacientes_ler" on storage.objects;
  drop policy if exists "fotos_pacientes_enviar" on storage.objects;
  drop policy if exists "fotos_pacientes_apagar" on storage.objects;

  create policy "fotos_pacientes_ler" on storage.objects for select to authenticated
    using (bucket_id = 'fotos-pacientes' and public.pode_ver_fotos_paciente());
  create policy "fotos_pacientes_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'fotos-pacientes' and public.pode_ver_fotos_paciente());
  create policy "fotos_pacientes_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'fotos-pacientes' and public.pode_ver_fotos_paciente());
end
$fotospac$;


-- ============================================================
-- migrations/2026-10-31-importar-fatura-melhorias.sql
-- ============================================================
-- Importar fatura do cartão: melhorias pedidas pelo dono (31/10/2026).
--
-- Mesma assinatura de antes (importar_compras_cartao(uuid, jsonb)); a tela
-- antiga, que não manda a marca "real", continua funcionando como antes.
--
-- 1. Fatura real manda: a linha marcada com "real": true (está de verdade no
--    arquivo da fatura, não é parcela futura gerada pela tela) e que já existe
--    no cartão com a mesma chave e na MESMA fatura passa a ter o valor, a
--    descrição e o dia da compra do arquivo (o banco muda centavos entre
--    parcelas e o dono renomeia compras). A categoria não muda. Parcela futura
--    gerada pela tela nunca sobrescreve a que já existe.
--    Continua valendo: parcela antecipada (a mesma chave numa fatura anterior)
--    é movida para a fatura anterior com o valor novo.
-- 2. Pagamento repetido: pagamento importado não entra se o cartão já tem um
--    pagamento de fatura (cartao_mov = 'pagamento') com a mesma data e o mesmo
--    valor, seja importado, seja do "Pagar fatura". Exceção: dois pagamentos
--    iguais no mesmo dia vindos do mesmo arquivo (chave "...#2"). Também não
--    entra a parte ("...|parte1", "...|parte2") de um pagamento que já foi
--    lançado inteiro com a chave de antes, nem o inteiro de um já dividido.
--
-- Devolve também "atualizados" (linhas reais com valor, descrição ou data
-- novos) e "pagamentos_repetidos".

create or replace function public.importar_compras_cartao(p_cartao_id uuid, p_itens jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cartao record;
  v_item jsonb;
  v_ins int := 0;
  v_rep int := 0;
  v_mov int := 0;
  v_atu int := 0;
  v_pag_rep int := 0;
  v_novo boolean;
  v_cat uuid;
  v_valor numeric;
  v_data date;
  v_desc text;
  v_pn int;
  v_pt int;
  v_pag boolean;
  v_real boolean;
  v_chave text;
  v_familia text;
  v_ref text;
  v_ref_antes text;
  v_cat_pag uuid;
begin
  select * into v_cartao from cartoes where id = p_cartao_id;
  if v_cartao.id is null then
    raise exception 'Cartão não encontrado.';
  end if;
  if (v_cartao.scope = 'harmonize' and not has_module_permission('financeiro'))
     or (v_cartao.scope = 'pessoal' and not has_module_permission('pessoal')) then
    raise exception 'Sem permissão para lançar neste cartão.';
  end if;
  select id into v_cat_pag from categories where name = 'Pagamento de fatura' and scope = v_cartao.scope and type = 'saida' limit 1;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Nada para importar.';
  end if;
  if jsonb_array_length(p_itens) > 800 then
    raise exception 'Muitas linhas de uma vez (máximo 800).';
  end if;

  for v_item in select * from jsonb_array_elements(p_itens) loop
    v_valor := (v_item->>'valor')::numeric;
    v_data := (v_item->>'data')::date;
    v_desc := left(nullif(trim(v_item->>'descricao'), ''), 200);
    v_cat := nullif(v_item->>'category_id', '')::uuid;
    v_pn := nullif(v_item->>'parcela_num', '')::int;
    v_pt := nullif(v_item->>'parcelas_total', '')::int;
    v_pag := coalesce(v_item->>'tipo', 'compra') = 'pagamento';
    -- Sem a marca (tela antiga), nada é atualizado: igual a antes.
    v_real := coalesce(v_item->>'real', 'false') = 'true';
    v_chave := nullif(v_item->>'chave', '');
    v_ref := v_item->>'fatura_ref';
    if v_pag then
      -- Pagamento de fatura feito no banco: igual ao "Pagar fatura" (sai do saldo, fora do resultado).
      v_desc := 'Fatura ' || v_cartao.nome || ' ' || substr(coalesce(v_ref, ''), 6, 2) || '/' || substr(coalesce(v_ref, ''), 1, 4);
      v_cat := v_cat_pag;
    end if;

    if v_valor is null or v_valor <= 0 then
      raise exception 'Valor inválido na linha %.', coalesce(v_desc, '?');
    end if;
    if v_desc is null then
      raise exception 'Linha sem descrição.';
    end if;
    if coalesce(v_ref, '') !~ '^\d{4}-\d{2}$' then
      raise exception 'Fatura inválida na linha %.', v_desc;
    end if;
    if v_chave is null or nullif(v_item->>'grupo', '') is null then
      raise exception 'Linha sem chave: %.', v_desc;
    end if;
    if not v_pag and v_cat is not null and not exists (select 1 from categories c where c.id = v_cat and c.scope = v_cartao.scope) then
      raise exception 'Categoria que não é deste lado, na linha %.', v_desc;
    end if;

    -- Pagamento que já está lançado no cartão (mesma data e mesmo valor) não entra de novo.
    if v_pag then
      v_familia := regexp_replace(v_chave, '#\d+$', '');
      if exists (
        select 1 from transactions t
         where t.cartao_id = p_cartao_id
           and t.cartao_mov = 'pagamento'
           and t.date = v_data
           and t.amount = v_valor
           and t.importacao_chave is distinct from v_chave
           -- O "#2" do mesmo arquivo é outro pagamento igual no mesmo dia, não repetição.
           and (t.importacao_chave is null or regexp_replace(t.importacao_chave, '#\d+$', '') <> v_familia)
      ) or exists (
        -- O mesmo pagamento já lançado inteiro (antes da divisão do rotativo) ou já dividido.
        select 1 from transactions t
         where t.cartao_id = p_cartao_id
           and t.cartao_mov = 'pagamento'
           and ((v_chave ~ '\|parte\d+$' and t.importacao_chave = regexp_replace(v_chave, '\|parte\d+$', ''))
                or (v_chave !~ '\|parte\d+$' and t.importacao_chave like replace(replace(v_chave, '%', '\%'), '_', '\_') || '|parte%'))
      ) then
        v_pag_rep := v_pag_rep + 1;
        continue;
      end if;
    end if;

    select fatura_ref into v_ref_antes
      from transactions
     where cartao_id = p_cartao_id and importacao_chave = v_chave;

    insert into transactions (
      type, category_id, description, amount, payment_method, date, scope, notes, created_by,
      cartao_id, cartao_mov, fatura_ref, parcela_num, parcelas_total, compra_grupo, importacao_chave
    ) values (
      'saida', v_cat, v_desc, v_valor, case when v_pag then 'pix'::payment_method_type else 'credito'::payment_method_type end,
      v_data, v_cartao.scope, 'Importado da fatura', auth.uid(),
      p_cartao_id, case when v_pag then 'pagamento' else 'compra' end, v_ref, v_pn, v_pt,
      case when v_pag then null else md5(p_cartao_id::text || '|' || (v_item->>'grupo'))::uuid end, v_chave
    )
    on conflict (cartao_id, importacao_chave) where importacao_chave is not null do update
      set fatura_ref = excluded.fatura_ref,
          amount = excluded.amount,
          data_compra = excluded.data_compra,
          -- Só a linha real da mesma fatura troca a descrição; a antecipada mantém a sua.
          description = case when excluded.fatura_ref = transactions.fatura_ref then excluded.description else transactions.description end
      where excluded.fatura_ref < transactions.fatura_ref
         or (v_real and not v_pag
             and transactions.cartao_mov = 'compra'
             and excluded.fatura_ref = transactions.fatura_ref
             and (transactions.amount is distinct from excluded.amount
                  or transactions.description is distinct from excluded.description
                  or transactions.data_compra is distinct from excluded.data_compra))
    returning (xmax = 0) into v_novo;
    if v_novo is null then
      v_rep := v_rep + 1;
    elsif v_novo then
      v_ins := v_ins + 1;
    elsif v_ref_antes is not null and v_ref < v_ref_antes then
      v_mov := v_mov + 1;
    else
      v_atu := v_atu + 1;
    end if;
  end loop;

  perform public.registrar_movimentacao(
    'criado', 'cartoes', p_cartao_id, 'Importação de fatura no cartão ' || v_cartao.nome,
    jsonb_build_object('inseridos', v_ins, 'repetidos', v_rep, 'movidos', v_mov, 'atualizados', v_atu, 'pagamentos_repetidos', v_pag_rep)
  );
  return jsonb_build_object('inseridos', v_ins, 'repetidos', v_rep, 'movidos', v_mov, 'atualizados', v_atu, 'pagamentos_repetidos', v_pag_rep);
end;
$$;

revoke execute on function public.importar_compras_cartao(uuid, jsonb) from public, anon;
grant execute on function public.importar_compras_cartao(uuid, jsonb) to authenticated, service_role;

-- ============================================================
-- migrations/2026-10-31-emprestimo-compra-cartao.sql
-- ============================================================
-- Compra no cartão da Harmonize que é da Laser Dream vira empréstimo (31/10/2026).
--
-- Pedido do dono: muita coisa no cartão de crédito é paga pela Harmonize mas
-- pertence à Laser Dream; isso também é empréstimo. Decisões dele:
--   - Cada parcela vira um empréstimo no mês em que a fatura dela vence
--     (emprestimos.data = transactions.date, que o gatilho do cartão já põe no
--     vencimento da fatura).
--   - Resultado e lucro da Harmonize continuam sem empréstimo: a parcela marcada
--     passa para a categoria "Empréstimo concedido", que as telas já deixam fora
--     de Entradas/Saídas/Resultado. A compra continua no cartão e na fatura (o
--     dinheiro sai quando a fatura é paga), então o saldo do caixa não muda.
--
-- O que muda no banco:
--   1. emprestimos ganha `origem` ('manual' = lançado em Empréstimos ou no Novo
--      lançamento, como sempre; 'cartao' = parcela de compra no cartão) e
--      `categoria_anterior` (categoria que a parcela tinha antes, para desfazer).
--      Índice único: uma linha de empréstimo por parcela de cartão.
--   2. marcar_compra_emprestimo(compra, devedor, todas_parcelas): marca a compra
--      (todas as parcelas do mesmo compra_grupo, ou só aquela). Idempotente:
--      parcela já marcada só troca o devedor, se for outro.
--   3. desmarcar_compra_emprestimo(compra, todas_parcelas): devolve a categoria
--      anterior e apaga os empréstimos ligados.
--   4. Gatilhos em transactions mantêm tudo junto:
--      - mudou valor, data (reimportação, edição, vencimento do cartão) ou
--        descrição da parcela: o empréstimo acompanha;
--      - a parcela deixou de ser compra da Harmonize ou saiu da categoria
--        "Empréstimo concedido": o empréstimo ligado sai (equivale a desmarcar);
--      - parcela apagada (Apagar compra, Desfazer importação): o empréstimo some;
--      - parcela nova de uma compra já marcada (importação da fatura seguinte):
--        já nasce marcada, com o mesmo devedor.
--   5. editar_emprestimo e remover_emprestimo recusam linha de origem cartão
--      (desfaz no cartão, com "Não é da Laser Dream"), nunca apagam a compra.
--
-- Pode rodar mais de uma vez.

-- ------------------------------------------------------------
-- 1. Colunas e índice
-- ------------------------------------------------------------
alter table public.emprestimos add column if not exists origem text not null default 'manual';
alter table public.emprestimos add column if not exists categoria_anterior uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'emprestimos_origem_check') then
    alter table public.emprestimos
      add constraint emprestimos_origem_check check (origem in ('manual', 'cartao'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'emprestimos_categoria_anterior_fkey') then
    alter table public.emprestimos
      add constraint emprestimos_categoria_anterior_fkey
      foreign key (categoria_anterior) references public.categories(id) on delete set null;
  end if;
end;
$$;

comment on column public.emprestimos.origem is
  'De onde veio: manual (Empréstimos ou Novo lançamento, com ou sem lançamento no caixa) ou cartao (parcela de compra no cartão da Harmonize marcada como da Laser Dream; transaction_id é a parcela).';
comment on column public.emprestimos.categoria_anterior is
  'Origem cartão: categoria que a parcela tinha antes de virar "Empréstimo concedido". Desmarcar devolve esta categoria.';

create unique index if not exists emprestimos_cartao_transacao_uidx
  on public.emprestimos (transaction_id) where origem = 'cartao';

-- A categoria de sempre precisa existir (a migration de 06/10 já cria).
insert into public.categories (name, type, scope, is_default, sistema)
select 'Empréstimo concedido', 'saida', 'harmonize', true, true
 where not exists (
   select 1 from public.categories
    where name = 'Empréstimo concedido' and type = 'saida' and scope = 'harmonize'
 );

-- ------------------------------------------------------------
-- 2. Peças internas (sem EXECUTE para quem está logado)
-- ------------------------------------------------------------

-- Descrição do empréstimo: "Loja X · parcela 2/3 · cartão NUBANK".
create or replace function public.emprestimo_cartao_descricao(
  p_descricao text, p_parcela int, p_parcelas int, p_cartao_id uuid
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select left(
    coalesce(nullif(trim(regexp_replace(coalesce(p_descricao, ''), '\s*\(\d+/\d+\)\s*$', '')), ''), 'Compra no cartão')
    || case when coalesce(p_parcelas, 1) > 1 then ' · parcela ' || p_parcela || '/' || p_parcelas else '' end
    || coalesce(' · cartão ' || (select nome from cartoes where id = p_cartao_id), ''),
    300
  );
$$;

revoke execute on function public.emprestimo_cartao_descricao(text, int, int, uuid) from public, anon, authenticated;

create or replace function public.categoria_emprestimo_concedido()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from categories
   where name = 'Empréstimo concedido' and type = 'saida' and scope = 'harmonize'
   order by created_at
   limit 1;
$$;

revoke execute on function public.categoria_emprestimo_concedido() from public, anon, authenticated;

-- Marca uma parcela. Devolve true quando criou ou mudou o devedor.
create or replace function public.marcar_parcela_emprestimo(p_transaction_id uuid, p_devedor text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t transactions%rowtype;
  v_cat uuid := public.categoria_emprestimo_concedido();
  v_existente emprestimos%rowtype;
begin
  if v_cat is null then
    raise exception 'Falta a categoria "Empréstimo concedido" da Harmonize.';
  end if;
  select * into v_t from transactions where id = p_transaction_id;
  if v_t.id is null or v_t.cartao_mov is distinct from 'compra' or v_t.scope <> 'harmonize' then
    return false;
  end if;

  select * into v_existente from emprestimos where transaction_id = p_transaction_id and origem = 'cartao';
  if v_existente.id is not null then
    if v_existente.devedor <> p_devedor then
      update emprestimos set devedor = p_devedor where id = v_existente.id;
      return true;
    end if;
    -- Já marcada: só garante a categoria.
    if v_t.category_id is distinct from v_cat then
      update transactions set category_id = v_cat where id = p_transaction_id;
    end if;
    return false;
  end if;

  insert into emprestimos (devedor, tipo, valor, data, descricao, transaction_id, is_test, created_by, origem, categoria_anterior)
  values (
    p_devedor, 'concedido', v_t.amount, v_t.date,
    public.emprestimo_cartao_descricao(v_t.description, v_t.parcela_num, v_t.parcelas_total, v_t.cartao_id),
    v_t.id, v_t.is_test, auth.uid(), 'cartao',
    case when v_t.category_id is distinct from v_cat then v_t.category_id end
  );
  if v_t.category_id is distinct from v_cat then
    update transactions set category_id = v_cat where id = p_transaction_id;
  end if;
  return true;
end;
$$;

revoke execute on function public.marcar_parcela_emprestimo(uuid, text) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. Funções chamadas pela tela Cartões
-- ------------------------------------------------------------
create or replace function public.marcar_compra_emprestimo(
  p_transaction_id uuid,
  p_devedor text,
  p_todas_parcelas boolean default true
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t transactions%rowtype;
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
  v_parcela record;
  v_qtd int := 0;
  v_total numeric := 0;
  v_primeiro uuid;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para lançar empréstimos.';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  select * into v_t from transactions where id = p_transaction_id;
  if v_t.id is null then
    raise exception 'Compra não encontrada.';
  end if;
  if v_t.cartao_mov is distinct from 'compra' then
    raise exception 'Só compra no cartão pode virar empréstimo por aqui.';
  end if;
  if v_t.scope <> 'harmonize' then
    raise exception 'Só compra num cartão da Harmonize vira empréstimo.';
  end if;

  for v_parcela in
    select id, amount from transactions
     where cartao_mov = 'compra' and scope = 'harmonize'
       and (id = v_t.id
            or (coalesce(p_todas_parcelas, true) and v_t.compra_grupo is not null
                and compra_grupo = v_t.compra_grupo and cartao_id = v_t.cartao_id))
     order by parcela_num nulls first, date
  loop
    if public.marcar_parcela_emprestimo(v_parcela.id, v_devedor) then
      v_qtd := v_qtd + 1;
      v_total := v_total + v_parcela.amount;
    end if;
  end loop;

  if v_qtd > 0 then
    select id into v_primeiro from emprestimos where transaction_id = v_t.id and origem = 'cartao';
    perform public.registrar_movimentacao(
      'criado', 'emprestimos', v_primeiro,
      'Compra no cartão vira empréstimo para ' || v_devedor || ': '
        || public.emprestimo_cartao_descricao(v_t.description, null, null, v_t.cartao_id)
        || ' (' || v_qtd || case when v_qtd = 1 then ' parcela, ' else ' parcelas, ' end
        || public.formatar_reais(v_total) || ')',
      jsonb_build_object('transaction_id', v_t.id, 'compra_grupo', v_t.compra_grupo, 'devedor', v_devedor,
                         'parcelas', v_qtd, 'total', v_total)
    );
  end if;
  return v_qtd;
end;
$$;

revoke execute on function public.marcar_compra_emprestimo(uuid, text, boolean) from public, anon;
grant execute on function public.marcar_compra_emprestimo(uuid, text, boolean) to authenticated, service_role;

create or replace function public.desmarcar_compra_emprestimo(
  p_transaction_id uuid,
  p_todas_parcelas boolean default true
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t transactions%rowtype;
  v_linha record;
  v_qtd int := 0;
  v_total numeric := 0;
  v_devedores text[] := '{}';
  v_devedor text;
  v_saldo numeric;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;
  select * into v_t from transactions where id = p_transaction_id;
  if v_t.id is null then
    raise exception 'Compra não encontrada.';
  end if;

  for v_linha in
    select e.id, e.devedor, e.valor, e.categoria_anterior, t.id as tid
      from emprestimos e
      join transactions t on t.id = e.transaction_id
     where e.origem = 'cartao'
       and (t.id = v_t.id
            or (coalesce(p_todas_parcelas, true) and v_t.compra_grupo is not null
                and t.compra_grupo = v_t.compra_grupo and t.cartao_id = v_t.cartao_id))
  loop
    delete from emprestimos where id = v_linha.id;
    -- Volta para a categoria de antes (nula se a parcela não tinha categoria).
    update transactions set category_id = v_linha.categoria_anterior where id = v_linha.tid;
    v_qtd := v_qtd + 1;
    v_total := v_total + v_linha.valor;
    if not v_linha.devedor = any (v_devedores) then
      v_devedores := v_devedores || v_linha.devedor;
    end if;
  end loop;

  if v_qtd = 0 then
    return 0;
  end if;

  -- Nenhum devedor pode ficar devolvendo mais do que pegou.
  foreach v_devedor in array v_devedores loop
    select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0) into v_saldo
      from emprestimos where devedor = v_devedor;
    if round(v_saldo, 2) < 0 then
      raise exception 'Com isso, % teria devolvido mais do que pegou emprestado. Ajuste a devolução em Empréstimos antes.', v_devedor;
    end if;
  end loop;

  perform public.registrar_movimentacao(
    'excluido', 'emprestimos', null,
    'Compra no cartão deixou de ser empréstimo: '
      || public.emprestimo_cartao_descricao(v_t.description, null, null, v_t.cartao_id)
      || ' (' || v_qtd || case when v_qtd = 1 then ' parcela, ' else ' parcelas, ' end
      || public.formatar_reais(v_total) || ')',
    jsonb_build_object('transaction_id', v_t.id, 'compra_grupo', v_t.compra_grupo, 'devedores', to_jsonb(v_devedores),
                       'parcelas', v_qtd, 'total', v_total)
  );
  return v_qtd;
end;
$$;

revoke execute on function public.desmarcar_compra_emprestimo(uuid, boolean) from public, anon;
grant execute on function public.desmarcar_compra_emprestimo(uuid, boolean) to authenticated, service_role;

-- ------------------------------------------------------------
-- 4. Gatilhos em transactions
-- ------------------------------------------------------------

-- Parcela mudou: o empréstimo acompanha (ou sai, se ela deixou de ser empréstimo).
create or replace function public.emprestimo_cartao_sincronizar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  select id into v_id from emprestimos where transaction_id = new.id and origem = 'cartao';
  if v_id is null then
    return null;
  end if;
  if new.cartao_mov is distinct from 'compra' or new.scope <> 'harmonize'
     or new.category_id is distinct from public.categoria_emprestimo_concedido() then
    delete from emprestimos where id = v_id;
    return null;
  end if;
  update emprestimos
     set valor = new.amount,
         data = new.date,
         is_test = new.is_test,
         descricao = public.emprestimo_cartao_descricao(new.description, new.parcela_num, new.parcelas_total, new.cartao_id)
   where id = v_id
     and (valor is distinct from new.amount or data is distinct from new.date or is_test is distinct from new.is_test
          or descricao is distinct from public.emprestimo_cartao_descricao(new.description, new.parcela_num, new.parcelas_total, new.cartao_id));
  return null;
end;
$$;

revoke execute on function public.emprestimo_cartao_sincronizar() from public, anon, authenticated;

drop trigger if exists trg_emprestimo_cartao_sincronizar on public.transactions;
-- Sem lista de colunas de propósito: a data muda pelo gatilho do cartão quando
-- só fatura_ref está no SET (salvar_cartao), e lista de colunas não vê isso.
create trigger trg_emprestimo_cartao_sincronizar
  after update on public.transactions
  for each row
  when (old.amount is distinct from new.amount or old.date is distinct from new.date
        or old.description is distinct from new.description or old.category_id is distinct from new.category_id
        or old.scope is distinct from new.scope or old.cartao_mov is distinct from new.cartao_mov
        or old.cartao_id is distinct from new.cartao_id or old.parcela_num is distinct from new.parcela_num
        or old.parcelas_total is distinct from new.parcelas_total or old.is_test is distinct from new.is_test)
  execute function public.emprestimo_cartao_sincronizar();

-- Parcela apagada (Apagar compra, Desfazer importação): o empréstimo some junto.
create or replace function public.emprestimo_cartao_apagar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from emprestimos where transaction_id = old.id and origem = 'cartao';
  return old;
end;
$$;

revoke execute on function public.emprestimo_cartao_apagar() from public, anon, authenticated;

drop trigger if exists trg_emprestimo_cartao_apagar on public.transactions;
create trigger trg_emprestimo_cartao_apagar
  before delete on public.transactions
  for each row execute function public.emprestimo_cartao_apagar();

-- Parcela nova de uma compra já marcada (importação da fatura seguinte): nasce marcada.
create or replace function public.emprestimo_cartao_parcela_nova()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_devedor text;
begin
  if new.cartao_mov is distinct from 'compra' or new.scope <> 'harmonize' or new.compra_grupo is null then
    return null;
  end if;
  select e.devedor into v_devedor
    from emprestimos e
    join transactions t on t.id = e.transaction_id
   where e.origem = 'cartao'
     and t.compra_grupo = new.compra_grupo
     and t.cartao_id = new.cartao_id
     and t.id <> new.id
   order by e.created_at desc
   limit 1;
  if v_devedor is not null then
    perform public.marcar_parcela_emprestimo(new.id, v_devedor);
  end if;
  return null;
end;
$$;

revoke execute on function public.emprestimo_cartao_parcela_nova() from public, anon, authenticated;

drop trigger if exists trg_emprestimo_cartao_parcela_nova on public.transactions;
create trigger trg_emprestimo_cartao_parcela_nova
  after insert on public.transactions
  for each row execute function public.emprestimo_cartao_parcela_nova();

-- ------------------------------------------------------------
-- 5. Editar e apagar empréstimo: origem cartão se desfaz no cartão
-- ------------------------------------------------------------
create or replace function public.remover_emprestimo(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_linha emprestimos%rowtype;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;

  select * into v_linha from emprestimos where id = p_id;
  if not found then
    raise exception 'Lançamento de empréstimo não encontrado.';
  end if;
  if v_linha.origem = 'cartao' then
    raise exception 'Este empréstimo é uma compra no cartão. Para desfazer, abra a compra em Cartões e toque em "Não é da Laser Dream".';
  end if;

  delete from emprestimos where id = p_id;
  if v_linha.transaction_id is not null then
    delete from transactions where id = v_linha.transaction_id;
  end if;

  perform public.registrar_movimentacao(
    'excluido', 'emprestimos', p_id,
    case when v_linha.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_linha.devedor
      || ' (' || public.formatar_reais(v_linha.valor) || ')',
    jsonb_build_object('tipo', v_linha.tipo, 'valor', v_linha.valor, 'data', v_linha.data)
  );
end;
$$;

revoke execute on function public.remover_emprestimo(uuid) from public, anon;
grant execute on function public.remover_emprestimo(uuid) to authenticated, service_role;

create or replace function public.editar_emprestimo(
  p_id uuid,
  p_devedor text,
  p_valor numeric,
  p_forma payment_method_type,
  p_data date,
  p_descricao text default null,
  p_sem_caixa boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes emprestimos%rowtype;
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
  v_saldo numeric;
begin
  if not has_module_permission('financeiro') then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;
  select * into v_antes from emprestimos where id = p_id;
  if not found then
    raise exception 'Lançamento de empréstimo não encontrado.';
  end if;
  if v_antes.origem = 'cartao' then
    raise exception 'Este empréstimo é uma compra no cartão: valor e data vêm da fatura. Para mudar, abra a compra em Cartões (lá também tem "Não é da Laser Dream").';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;
  if p_data is null then
    raise exception 'Informe a data.';
  end if;

  update emprestimos
     set devedor = v_devedor, valor = p_valor, data = p_data, descricao = nullif(trim(p_descricao), '')
   where id = p_id;

  -- Nenhum devedor pode ficar devolvendo mais do que pegou.
  select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0) into v_saldo
    from emprestimos where devedor = v_devedor;
  if round(v_saldo, 2) < 0 then
    raise exception 'Com essa mudança, % teria devolvido mais do que pegou emprestado.', v_devedor;
  end if;
  if v_antes.devedor <> v_devedor then
    select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0) into v_saldo
      from emprestimos where devedor = v_antes.devedor;
    if round(v_saldo, 2) < 0 then
      raise exception 'Com essa mudança, % teria devolvido mais do que pegou emprestado.', v_antes.devedor;
    end if;
  end if;

  -- Só a pendência: tira o lançamento do caixa.
  if coalesce(p_sem_caixa, false) and v_antes.transaction_id is not null then
    update emprestimos set transaction_id = null where id = p_id;
    delete from transactions where id = v_antes.transaction_id;
    v_antes.transaction_id := null;
  end if;
  -- Voltou a mexer no caixa: cria o lançamento.
  if p_sem_caixa is false and v_antes.transaction_id is null then
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
    values (
      case when v_antes.tipo = 'concedido' then 'saida' else 'entrada' end::entry_type,
      (select id from categories where scope = 'harmonize'
          and name = case when v_antes.tipo = 'concedido' then 'Empréstimo concedido' else 'Devolução de empréstimo' end limit 1),
      case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor,
      p_valor, p_forma, p_data, 'harmonize', nullif(trim(p_descricao), ''), auth.uid()
    )
    returning id into v_antes.transaction_id;
    update emprestimos set transaction_id = v_antes.transaction_id where id = p_id;
  elsif v_antes.transaction_id is not null then
    update transactions
       set amount = p_valor, date = p_data, payment_method = p_forma, notes = nullif(trim(p_descricao), ''),
           description = case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor
     where id = v_antes.transaction_id;
  end if;

  perform public.registrar_movimentacao(
    'editado', 'emprestimos', p_id,
    case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_devedor
      || ' (' || public.formatar_reais(p_valor) || ')',
    jsonb_build_object('antes', jsonb_build_object('devedor', v_antes.devedor, 'valor', v_antes.valor, 'data', v_antes.data),
                       'depois', jsonb_build_object('devedor', v_devedor, 'valor', round(p_valor, 2), 'data', p_data))
  );
end;
$$;

revoke execute on function public.editar_emprestimo(uuid, text, numeric, payment_method_type, date, text, boolean) from public, anon;
grant execute on function public.editar_emprestimo(uuid, text, numeric, payment_method_type, date, text, boolean) to authenticated, service_role;


-- ------------------------------------------------------------
-- AJUSTE DE SALDO, migration 2026-10-31-ajuste-de-saldo.sql
-- ------------------------------------------------------------
-- 1. Categorias -----------------------------------------------------------
insert into public.categories (name, type, scope, is_default, sistema, arquivada, ordem)
select 'Ajuste de saldo', s.type::entry_type, s.scope::scope_type, false, true, false, 0
  from (values ('harmonize', 'entrada'), ('harmonize', 'saida'), ('pessoal', 'entrada'), ('pessoal', 'saida')) as s(scope, type)
 where not exists (
   select 1 from public.categories c
    where c.scope::text = s.scope and c.type::text = s.type
      and lower(btrim(c.name)) = 'ajuste de saldo'
 );

-- Se o dono já tinha criado uma com esse nome, ela vira a do sistema (cadeado).
update public.categories
   set sistema = true, arquivada = false
 where lower(btrim(name)) = 'ajuste de saldo'
   and (not sistema or arquivada);

-- 2. Função -----------------------------------------------------------------
-- Saldo com a mesma regra das telas:
--   Harmonize (Dashboard "Saldo em caixa"): transactions_contabilizaveis do
--     scope harmonize (sem teste, sem cliente "excluir do financeiro", sem
--     lançamento de locação cancelada).
--   Pessoal (Início e Lançamentos): transactions do scope pessoal sem teste.
--   Nos dois, fora do saldo: compra no cartão (cartao_mov = 'compra', só sai
--   quando a fatura é paga) e permuta (payment_method = 'permuta').
create or replace function public.saldo_do_caixa(p_scope text)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_saldo numeric;
begin
  if p_scope = 'harmonize' then
    if not has_module_permission('financeiro') then
      raise exception 'Sem permissão para ver o saldo da Harmonize.';
    end if;
    select coalesce(sum(case when t.type = 'entrada' then t.amount else -t.amount end), 0)
      into v_saldo
      from transactions_contabilizaveis t
     where t.scope = 'harmonize'
       and coalesce(t.cartao_mov, '') <> 'compra'
       and t.payment_method::text <> 'permuta';
  elsif p_scope = 'pessoal' then
    if not has_module_permission('pessoal') then
      raise exception 'Sem permissão para ver o saldo pessoal.';
    end if;
    select coalesce(sum(case when t.type = 'entrada' then t.amount else -t.amount end), 0)
      into v_saldo
      from transactions t
     where t.scope = 'pessoal'
       and t.is_test = false
       and coalesce(t.cartao_mov, '') <> 'compra'
       and t.payment_method::text <> 'permuta';
  else
    raise exception 'Espaço inválido (use harmonize ou pessoal).';
  end if;
  return round(v_saldo, 2);
end;
$$;

revoke execute on function public.saldo_do_caixa(text) from public, anon;
grant execute on function public.saldo_do_caixa(text) to authenticated, service_role;

create or replace function public.ajustar_saldo(
  p_scope text,
  p_saldo_real numeric,
  p_observacao text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := lower(btrim(coalesce(p_scope, '')));
  v_real numeric;
  v_anterior numeric;
  v_dif numeric;
  v_tipo entry_type;
  v_categoria uuid;
  v_id uuid;
  v_obs text := nullif(btrim(coalesce(p_observacao, '')), '');
begin
  if v_scope = 'harmonize' then
    if not has_module_permission('financeiro') then
      raise exception 'Sem permissão para ajustar o saldo da Harmonize.';
    end if;
  elsif v_scope = 'pessoal' then
    if not has_module_permission('pessoal') then
      raise exception 'Sem permissão para ajustar o saldo pessoal.';
    end if;
  else
    raise exception 'Espaço inválido (use harmonize ou pessoal).';
  end if;
  if p_saldo_real is null then
    raise exception 'Informe o saldo real de hoje.';
  end if;
  if abs(p_saldo_real) >= 100000000 then
    raise exception 'Valor fora do esperado. Confira o saldo digitado.';
  end if;
  if v_obs is not null and length(v_obs) > 300 then
    raise exception 'Observação longa demais (máximo 300 caracteres).';
  end if;
  -- Com o modo teste ligado o lançamento nasceria como teste (gatilho
  -- apply_test_mode) e não mudaria o saldo: melhor avisar do que fingir.
  if coalesce((select s.test_mode from settings s limit 1), false) then
    raise exception 'O modo teste está ligado: o ajuste não mudaria o saldo. Desligue o modo teste e tente de novo.';
  end if;

  v_real := round(p_saldo_real, 2);
  v_anterior := public.saldo_do_caixa(v_scope);
  v_dif := round(v_real - v_anterior, 2);

  if v_dif <> 0 then
    v_tipo := case when v_dif > 0 then 'entrada' else 'saida' end;
    select id into v_categoria
      from categories
     where scope::text = v_scope and type = v_tipo and lower(btrim(name)) = 'ajuste de saldo'
     limit 1;
    if v_categoria is null then
      raise exception 'Categoria "Ajuste de saldo" não encontrada. Rode o SQL do ajuste de saldo.';
    end if;

    insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by, is_test)
    values (
      v_tipo, v_categoria,
      'Ajuste de saldo: saldo informado ' || public.formatar_reais(v_real),
      abs(v_dif), 'outros', public.hoje_local(), v_scope::scope_type, v_obs, auth.uid(), false
    )
    returning id into v_id;

    perform public.registrar_movimentacao(
      'criado', 'transactions', v_id,
      'Ajuste de saldo (' || case when v_scope = 'pessoal' then 'Pessoal' else 'Harmonize' end || '): de '
        || public.formatar_reais(v_anterior) || ' para ' || public.formatar_reais(v_real),
      jsonb_build_object('escopo', v_scope, 'saldo_anterior', v_anterior, 'saldo_real', v_real,
                         'diferenca', v_dif, 'observacao', v_obs)
    );
  end if;

  return jsonb_build_object(
    'saldo_anterior', v_anterior,
    'saldo_real', v_real,
    'diferenca', v_dif,
    'transaction_id', v_id
  );
end;
$$;

revoke execute on function public.ajustar_saldo(text, numeric, text) from public, anon;
grant execute on function public.ajustar_saldo(text, numeric, text) to authenticated, service_role;

-- ============================================================
-- migrations/2026-10-31-pessoal-emprestimos-e-categorias.sql
-- ============================================================
-- Empréstimos também no espaço Pessoal e categorias do importador no Pessoal (31/10/2026).
--
-- Pedido do dono: "Tudo que fizemos no Harmonize quero que esteja disponível no
-- Pessoal também." Sobre compra da Laser Dream no cartão pessoal: "pode ser que
-- aconteça", então entra.
--
-- O que muda no banco:
--   1. emprestimos ganha `scope` ('harmonize' ou 'pessoal', padrão 'harmonize').
--      As linhas que já existem ficam 'harmonize'. O saldo de cada devedor passa
--      a ser contado por espaço: devolução no Pessoal abate o que foi emprestado
--      do Pessoal, e na Harmonize o da Harmonize (hoje tudo é Harmonize, então
--      nada muda nos saldos atuais).
--   2. Leitura (RLS): Harmonize com a permissão financeiro (como sempre),
--      Pessoal com a permissão pessoal.
--   3. Categorias do Pessoal: "Empréstimo concedido" (saída) e "Devolução de
--      empréstimo" (entrada), do sistema; "Juros e encargos do cartão" e
--      "Hospedagem" (saída, comuns), para o importador de fatura sugerir no
--      cartão pessoal. Só cria o que falta (nome único por espaço e tipo).
--   4. Funções de empréstimo aceitam o espaço:
--      - registrar_emprestimo ganha p_scope (último parâmetro, padrão
--        'harmonize'): chamada antiga, sem p_scope, continua igual.
--      - editar_emprestimo e remover_emprestimo (mesma assinatura) usam o espaço
--        da linha (permissão, categoria e scope do lançamento do caixa).
--      - marcar_compra_emprestimo / desmarcar_compra_emprestimo (mesma
--        assinatura) aceitam compra de cartão pessoal; o empréstimo nasce com o
--        espaço da compra e a parcela vai para "Empréstimo concedido" do mesmo
--        espaço.
--      - categoria_emprestimo_concedido passa a receber o espaço (padrão
--        'harmonize'); a versão sem parâmetro sai (só as funções daqui a usam).
--      - Gatilhos: a parcela perde o empréstimo quando muda de espaço em relação
--        ao empréstimo (antes: quando deixava de ser da Harmonize); parcela nova
--        de compra marcada nasce marcada em qualquer espaço.
--
-- Não altera nem apaga dado existente (só cria categorias que faltam).
-- Pode rodar mais de uma vez.

-- ------------------------------------------------------------
-- 1. Coluna scope
-- ------------------------------------------------------------
alter table public.emprestimos add column if not exists scope text not null default 'harmonize';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'emprestimos_scope_check') then
    alter table public.emprestimos
      add constraint emprestimos_scope_check check (scope in ('harmonize', 'pessoal'));
  end if;
end;
$$;

comment on column public.emprestimos.scope is
  'Espaço do empréstimo: harmonize (caixa e cartões da Harmonize) ou pessoal (conta e cartões pessoais). O saldo de cada devedor é contado por espaço.';

create index if not exists emprestimos_scope_devedor_idx on public.emprestimos (scope, devedor);

-- ------------------------------------------------------------
-- 2. Leitura por espaço
-- ------------------------------------------------------------
drop policy if exists "emprestimos_select" on public.emprestimos;
create policy "emprestimos_select" on public.emprestimos for select
  using ((scope = 'harmonize' and has_module_permission('financeiro'))
      or (scope = 'pessoal' and has_module_permission('pessoal')));

-- ------------------------------------------------------------
-- 3. Categorias do Pessoal
-- ------------------------------------------------------------
insert into public.categories (name, type, scope, is_default, sistema, arquivada, ordem)
select s.name, s.type::entry_type, 'pessoal'::scope_type, s.sistema, s.sistema, false, 0
  from (values
    ('Empréstimo concedido', 'saida', true),
    ('Devolução de empréstimo', 'entrada', true),
    ('Juros e encargos do cartão', 'saida', false),
    ('Hospedagem', 'saida', false)
  ) as s(name, type, sistema)
 where not exists (
   select 1 from public.categories c
    where c.scope::text = 'pessoal' and c.type::text = s.type
      and lower(btrim(c.name)) = lower(s.name)
 );

-- As duas de empréstimo são do sistema (as funções procuram pelo nome).
update public.categories set sistema = true
 where scope = 'pessoal' and sistema is distinct from true
   and ((name = 'Empréstimo concedido' and type = 'saida') or (name = 'Devolução de empréstimo' and type = 'entrada'));

-- ------------------------------------------------------------
-- 4. Peças internas (sem EXECUTE para quem está logado)
-- ------------------------------------------------------------

-- Permissão para mexer em empréstimo do espaço.
create or replace function public.pode_mexer_emprestimo(p_scope text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case when p_scope = 'pessoal' then has_module_permission('pessoal') else has_module_permission('financeiro') end;
$$;

revoke execute on function public.pode_mexer_emprestimo(text) from public, anon, authenticated;

-- Categoria de empréstimo/devolução do espaço.
create or replace function public.categoria_de_emprestimo(p_scope text, p_tipo text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from categories
   where scope::text = coalesce(p_scope, 'harmonize')
     and type::text = case when p_tipo = 'concedido' then 'saida' else 'entrada' end
     and name = case when p_tipo = 'concedido' then 'Empréstimo concedido' else 'Devolução de empréstimo' end
   order by created_at
   limit 1;
$$;

revoke execute on function public.categoria_de_emprestimo(text, text) from public, anon, authenticated;

-- A versão sem parâmetro sai: a nova tem o espaço com padrão 'harmonize'
-- (manter as duas deixaria a chamada sem argumento ambígua).
drop function if exists public.categoria_emprestimo_concedido();
create or replace function public.categoria_emprestimo_concedido(p_scope text default 'harmonize')
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select public.categoria_de_emprestimo(p_scope, 'concedido');
$$;

revoke execute on function public.categoria_emprestimo_concedido(text) from public, anon, authenticated;

-- Saldo de um devedor num espaço (concedido menos devolvido).
create or replace function public.saldo_emprestimo_devedor(p_devedor text, p_scope text)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(case when tipo = 'concedido' then valor else -valor end), 0)
    from emprestimos where devedor = p_devedor and scope = coalesce(p_scope, 'harmonize');
$$;

revoke execute on function public.saldo_emprestimo_devedor(text, text) from public, anon, authenticated;

-- Marca uma parcela. Devolve true quando criou ou mudou o devedor.
create or replace function public.marcar_parcela_emprestimo(p_transaction_id uuid, p_devedor text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t transactions%rowtype;
  v_cat uuid;
  v_existente emprestimos%rowtype;
begin
  select * into v_t from transactions where id = p_transaction_id;
  if v_t.id is null or v_t.cartao_mov is distinct from 'compra' then
    return false;
  end if;
  v_cat := public.categoria_emprestimo_concedido(v_t.scope::text);
  if v_cat is null then
    raise exception 'Falta a categoria "Empréstimo concedido" do espaço %.',
      case when v_t.scope::text = 'pessoal' then 'Pessoal' else 'Harmonize' end;
  end if;

  select * into v_existente from emprestimos where transaction_id = p_transaction_id and origem = 'cartao';
  if v_existente.id is not null then
    if v_existente.devedor <> p_devedor or v_existente.scope <> v_t.scope::text then
      update emprestimos set devedor = p_devedor, scope = v_t.scope::text where id = v_existente.id;
      if v_t.category_id is distinct from v_cat then
        update transactions set category_id = v_cat where id = p_transaction_id;
      end if;
      return true;
    end if;
    -- Já marcada: só garante a categoria.
    if v_t.category_id is distinct from v_cat then
      update transactions set category_id = v_cat where id = p_transaction_id;
    end if;
    return false;
  end if;

  insert into emprestimos (devedor, tipo, valor, data, descricao, transaction_id, is_test, created_by, origem, categoria_anterior, scope)
  values (
    p_devedor, 'concedido', v_t.amount, v_t.date,
    public.emprestimo_cartao_descricao(v_t.description, v_t.parcela_num, v_t.parcelas_total, v_t.cartao_id),
    v_t.id, v_t.is_test, auth.uid(), 'cartao',
    case when v_t.category_id is distinct from v_cat then v_t.category_id end,
    v_t.scope::text
  );
  if v_t.category_id is distinct from v_cat then
    update transactions set category_id = v_cat where id = p_transaction_id;
  end if;
  return true;
end;
$$;

revoke execute on function public.marcar_parcela_emprestimo(uuid, text) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 5. Funções chamadas pela tela Cartões (mesma assinatura)
-- ------------------------------------------------------------
create or replace function public.marcar_compra_emprestimo(
  p_transaction_id uuid,
  p_devedor text,
  p_todas_parcelas boolean default true
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t transactions%rowtype;
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
  v_parcela record;
  v_qtd int := 0;
  v_total numeric := 0;
  v_primeiro uuid;
begin
  select * into v_t from transactions where id = p_transaction_id;
  if v_t.id is null then
    if not has_module_permission('financeiro') and not has_module_permission('pessoal') then
      raise exception 'Sem permissão para lançar empréstimos.';
    end if;
    raise exception 'Compra não encontrada.';
  end if;
  if not public.pode_mexer_emprestimo(v_t.scope::text) then
    raise exception 'Sem permissão para lançar empréstimos.';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  if v_t.cartao_mov is distinct from 'compra' then
    raise exception 'Só compra no cartão pode virar empréstimo por aqui.';
  end if;

  for v_parcela in
    select id, amount from transactions
     where cartao_mov = 'compra' and scope = v_t.scope
       and (id = v_t.id
            or (coalesce(p_todas_parcelas, true) and v_t.compra_grupo is not null
                and compra_grupo = v_t.compra_grupo and cartao_id = v_t.cartao_id))
     order by parcela_num nulls first, date
  loop
    if public.marcar_parcela_emprestimo(v_parcela.id, v_devedor) then
      v_qtd := v_qtd + 1;
      v_total := v_total + v_parcela.amount;
    end if;
  end loop;

  if v_qtd > 0 then
    select id into v_primeiro from emprestimos where transaction_id = v_t.id and origem = 'cartao';
    perform public.registrar_movimentacao(
      'criado', 'emprestimos', v_primeiro,
      'Compra no cartão ' || case when v_t.scope::text = 'pessoal' then '(Pessoal) ' else '' end
        || 'vira empréstimo para ' || v_devedor || ': '
        || public.emprestimo_cartao_descricao(v_t.description, null, null, v_t.cartao_id)
        || ' (' || v_qtd || case when v_qtd = 1 then ' parcela, ' else ' parcelas, ' end
        || public.formatar_reais(v_total) || ')',
      jsonb_build_object('transaction_id', v_t.id, 'compra_grupo', v_t.compra_grupo, 'devedor', v_devedor,
                         'parcelas', v_qtd, 'total', v_total, 'escopo', v_t.scope)
    );
  end if;
  return v_qtd;
end;
$$;

revoke execute on function public.marcar_compra_emprestimo(uuid, text, boolean) from public, anon;
grant execute on function public.marcar_compra_emprestimo(uuid, text, boolean) to authenticated, service_role;

create or replace function public.desmarcar_compra_emprestimo(
  p_transaction_id uuid,
  p_todas_parcelas boolean default true
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t transactions%rowtype;
  v_linha record;
  v_qtd int := 0;
  v_total numeric := 0;
  v_devedores text[] := '{}';
  v_devedor text;
begin
  select * into v_t from transactions where id = p_transaction_id;
  if v_t.id is null then
    if not has_module_permission('financeiro') and not has_module_permission('pessoal') then
      raise exception 'Sem permissão para alterar empréstimos.';
    end if;
    raise exception 'Compra não encontrada.';
  end if;
  if not public.pode_mexer_emprestimo(v_t.scope::text) then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;

  for v_linha in
    select e.id, e.devedor, e.valor, e.categoria_anterior, t.id as tid
      from emprestimos e
      join transactions t on t.id = e.transaction_id
     where e.origem = 'cartao'
       and (t.id = v_t.id
            or (coalesce(p_todas_parcelas, true) and v_t.compra_grupo is not null
                and t.compra_grupo = v_t.compra_grupo and t.cartao_id = v_t.cartao_id))
  loop
    delete from emprestimos where id = v_linha.id;
    -- Volta para a categoria de antes (nula se a parcela não tinha categoria).
    update transactions set category_id = v_linha.categoria_anterior where id = v_linha.tid;
    v_qtd := v_qtd + 1;
    v_total := v_total + v_linha.valor;
    if not v_linha.devedor = any (v_devedores) then
      v_devedores := v_devedores || v_linha.devedor;
    end if;
  end loop;

  if v_qtd = 0 then
    return 0;
  end if;

  -- Nenhum devedor pode ficar devolvendo mais do que pegou (no espaço da compra).
  foreach v_devedor in array v_devedores loop
    if round(public.saldo_emprestimo_devedor(v_devedor, v_t.scope::text), 2) < 0 then
      raise exception 'Com isso, % teria devolvido mais do que pegou emprestado. Ajuste a devolução em Empréstimos antes.', v_devedor;
    end if;
  end loop;

  perform public.registrar_movimentacao(
    'excluido', 'emprestimos', null,
    'Compra no cartão ' || case when v_t.scope::text = 'pessoal' then '(Pessoal) ' else '' end
      || 'deixou de ser empréstimo: '
      || public.emprestimo_cartao_descricao(v_t.description, null, null, v_t.cartao_id)
      || ' (' || v_qtd || case when v_qtd = 1 then ' parcela, ' else ' parcelas, ' end
      || public.formatar_reais(v_total) || ')',
    jsonb_build_object('transaction_id', v_t.id, 'compra_grupo', v_t.compra_grupo, 'devedores', to_jsonb(v_devedores),
                       'parcelas', v_qtd, 'total', v_total, 'escopo', v_t.scope)
  );
  return v_qtd;
end;
$$;

revoke execute on function public.desmarcar_compra_emprestimo(uuid, boolean) from public, anon;
grant execute on function public.desmarcar_compra_emprestimo(uuid, boolean) to authenticated, service_role;

-- ------------------------------------------------------------
-- 6. Gatilhos em transactions (os gatilhos continuam os mesmos; muda a função)
-- ------------------------------------------------------------

-- Parcela mudou: o empréstimo acompanha (ou sai, se ela deixou de ser empréstimo
-- ou mudou de espaço em relação ao empréstimo).
create or replace function public.emprestimo_cartao_sincronizar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_e emprestimos%rowtype;
begin
  select * into v_e from emprestimos where transaction_id = new.id and origem = 'cartao';
  if v_e.id is null then
    return null;
  end if;
  if new.cartao_mov is distinct from 'compra' or new.scope::text <> v_e.scope
     or new.category_id is distinct from public.categoria_emprestimo_concedido(v_e.scope) then
    delete from emprestimos where id = v_e.id;
    return null;
  end if;
  update emprestimos
     set valor = new.amount,
         data = new.date,
         is_test = new.is_test,
         descricao = public.emprestimo_cartao_descricao(new.description, new.parcela_num, new.parcelas_total, new.cartao_id)
   where id = v_e.id
     and (valor is distinct from new.amount or data is distinct from new.date or is_test is distinct from new.is_test
          or descricao is distinct from public.emprestimo_cartao_descricao(new.description, new.parcela_num, new.parcelas_total, new.cartao_id));
  return null;
end;
$$;

revoke execute on function public.emprestimo_cartao_sincronizar() from public, anon, authenticated;

-- Parcela nova de uma compra já marcada (importação da fatura seguinte): nasce
-- marcada, em qualquer espaço (o empréstimo leva o espaço da parcela).
create or replace function public.emprestimo_cartao_parcela_nova()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_devedor text;
begin
  if new.cartao_mov is distinct from 'compra' or new.compra_grupo is null then
    return null;
  end if;
  select e.devedor into v_devedor
    from emprestimos e
    join transactions t on t.id = e.transaction_id
   where e.origem = 'cartao'
     and e.scope = new.scope::text
     and t.compra_grupo = new.compra_grupo
     and t.cartao_id = new.cartao_id
     and t.id <> new.id
   order by e.created_at desc
   limit 1;
  if v_devedor is not null then
    perform public.marcar_parcela_emprestimo(new.id, v_devedor);
  end if;
  return null;
end;
$$;

revoke execute on function public.emprestimo_cartao_parcela_nova() from public, anon, authenticated;

-- ------------------------------------------------------------
-- 7. Registrar, editar e apagar empréstimo pelo espaço
-- ------------------------------------------------------------

-- registrar_emprestimo ganha p_scope no fim (padrão 'harmonize'). Sai a de 7
-- parâmetros: com as duas, a chamada sem p_scope ficaria ambígua.
drop function if exists public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text, boolean);
create or replace function public.registrar_emprestimo(
  p_devedor text,
  p_tipo text,
  p_valor numeric,
  p_forma payment_method_type,
  p_data date default public.hoje_local(),
  p_descricao text default null,
  p_sem_caixa boolean default false,
  p_scope text default 'harmonize'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
  v_scope text := coalesce(nullif(trim(p_scope), ''), 'harmonize');
  v_categoria uuid;
  v_transacao uuid;
  v_id uuid;
  v_saldo numeric;
begin
  if v_scope not in ('harmonize', 'pessoal') then
    raise exception 'Espaço inválido.';
  end if;
  if not public.pode_mexer_emprestimo(v_scope) then
    raise exception 'Sem permissão para lançar empréstimos.';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  if p_tipo not in ('concedido', 'devolucao') then
    raise exception 'Tipo inválido.';
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;

  if p_tipo = 'devolucao' then
    v_saldo := public.saldo_emprestimo_devedor(v_devedor, v_scope);
    if round(p_valor, 2) > round(v_saldo, 2) then
      raise exception 'A devolução (%) é maior que o saldo devido por % (%).',
        public.formatar_reais(p_valor), v_devedor, public.formatar_reais(v_saldo);
    end if;
  end if;

  v_categoria := public.categoria_de_emprestimo(v_scope, p_tipo);

  -- Só a pendência: empréstimo antigo, registra quem deve sem mexer no caixa.
  if not coalesce(p_sem_caixa, false) then
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
    values (
      case when p_tipo = 'concedido' then 'saida' else 'entrada' end::entry_type,
      v_categoria,
      case when p_tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor,
      p_valor, p_forma, coalesce(p_data, hoje_local()), v_scope::scope_type, nullif(trim(p_descricao), ''), auth.uid()
    )
    returning id into v_transacao;
  end if;

  insert into emprestimos (devedor, tipo, valor, data, descricao, transaction_id, created_by, scope)
  values (v_devedor, p_tipo, p_valor, coalesce(p_data, hoje_local()), nullif(trim(p_descricao), ''), v_transacao, auth.uid(), v_scope)
  returning id into v_id;

  perform public.registrar_movimentacao(
    'criado', 'emprestimos', v_id,
    case when p_tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_devedor
      || ' (' || public.formatar_reais(p_valor) || ')'
      || case when v_scope = 'pessoal' then ' · Pessoal' else '' end,
    jsonb_build_object('tipo', p_tipo, 'valor', round(p_valor, 2), 'devedor', v_devedor, 'escopo', v_scope)
  );

  return v_id;
end;
$$;

revoke execute on function public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text, boolean, text) from public, anon;
grant execute on function public.registrar_emprestimo(text, text, numeric, payment_method_type, date, text, boolean, text) to authenticated, service_role;

create or replace function public.remover_emprestimo(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_linha emprestimos%rowtype;
begin
  select * into v_linha from emprestimos where id = p_id;
  if not found then
    if not has_module_permission('financeiro') and not has_module_permission('pessoal') then
      raise exception 'Sem permissão para alterar empréstimos.';
    end if;
    raise exception 'Lançamento de empréstimo não encontrado.';
  end if;
  if not public.pode_mexer_emprestimo(v_linha.scope) then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;
  if v_linha.origem = 'cartao' then
    raise exception 'Este empréstimo é uma compra no cartão. Para desfazer, abra a compra em Cartões e toque em "Não é da Laser Dream".';
  end if;

  delete from emprestimos where id = p_id;
  if v_linha.transaction_id is not null then
    delete from transactions where id = v_linha.transaction_id;
  end if;

  perform public.registrar_movimentacao(
    'excluido', 'emprestimos', p_id,
    case when v_linha.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_linha.devedor
      || ' (' || public.formatar_reais(v_linha.valor) || ')'
      || case when v_linha.scope = 'pessoal' then ' · Pessoal' else '' end,
    jsonb_build_object('tipo', v_linha.tipo, 'valor', v_linha.valor, 'data', v_linha.data, 'escopo', v_linha.scope)
  );
end;
$$;

revoke execute on function public.remover_emprestimo(uuid) from public, anon;
grant execute on function public.remover_emprestimo(uuid) to authenticated, service_role;

create or replace function public.editar_emprestimo(
  p_id uuid,
  p_devedor text,
  p_valor numeric,
  p_forma payment_method_type,
  p_data date,
  p_descricao text default null,
  p_sem_caixa boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes emprestimos%rowtype;
  v_devedor text := upper(trim(coalesce(p_devedor, '')));
begin
  select * into v_antes from emprestimos where id = p_id;
  if not found then
    if not has_module_permission('financeiro') and not has_module_permission('pessoal') then
      raise exception 'Sem permissão para alterar empréstimos.';
    end if;
    raise exception 'Lançamento de empréstimo não encontrado.';
  end if;
  if not public.pode_mexer_emprestimo(v_antes.scope) then
    raise exception 'Sem permissão para alterar empréstimos.';
  end if;
  if v_antes.origem = 'cartao' then
    raise exception 'Este empréstimo é uma compra no cartão: valor e data vêm da fatura. Para mudar, abra a compra em Cartões (lá também tem "Não é da Laser Dream").';
  end if;
  if v_devedor = '' then
    raise exception 'Informe para quem foi o empréstimo.';
  end if;
  if p_valor is null or p_valor <= 0 then
    raise exception 'O valor precisa ser maior que zero.';
  end if;
  if p_data is null then
    raise exception 'Informe a data.';
  end if;

  update emprestimos
     set devedor = v_devedor, valor = p_valor, data = p_data, descricao = nullif(trim(p_descricao), '')
   where id = p_id;

  -- Nenhum devedor pode ficar devolvendo mais do que pegou (no mesmo espaço).
  if round(public.saldo_emprestimo_devedor(v_devedor, v_antes.scope), 2) < 0 then
    raise exception 'Com essa mudança, % teria devolvido mais do que pegou emprestado.', v_devedor;
  end if;
  if v_antes.devedor <> v_devedor
     and round(public.saldo_emprestimo_devedor(v_antes.devedor, v_antes.scope), 2) < 0 then
    raise exception 'Com essa mudança, % teria devolvido mais do que pegou emprestado.', v_antes.devedor;
  end if;

  -- Só a pendência: tira o lançamento do caixa.
  if coalesce(p_sem_caixa, false) and v_antes.transaction_id is not null then
    update emprestimos set transaction_id = null where id = p_id;
    delete from transactions where id = v_antes.transaction_id;
    v_antes.transaction_id := null;
  end if;
  -- Voltou a mexer no caixa: cria o lançamento (no espaço do empréstimo).
  if p_sem_caixa is false and v_antes.transaction_id is null then
    insert into transactions (type, category_id, description, amount, payment_method, date, scope, notes, created_by)
    values (
      case when v_antes.tipo = 'concedido' then 'saida' else 'entrada' end::entry_type,
      public.categoria_de_emprestimo(v_antes.scope, v_antes.tipo),
      case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor,
      p_valor, p_forma, p_data, v_antes.scope::scope_type, nullif(trim(p_descricao), ''), auth.uid()
    )
    returning id into v_antes.transaction_id;
    update emprestimos set transaction_id = v_antes.transaction_id where id = p_id;
  elsif v_antes.transaction_id is not null then
    update transactions
       set amount = p_valor, date = p_data, payment_method = p_forma, notes = nullif(trim(p_descricao), ''),
           description = case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de empréstimo - ' end || v_devedor
     where id = v_antes.transaction_id;
  end if;

  perform public.registrar_movimentacao(
    'editado', 'emprestimos', p_id,
    case when v_antes.tipo = 'concedido' then 'Empréstimo para ' else 'Devolução de ' end || v_devedor
      || ' (' || public.formatar_reais(p_valor) || ')'
      || case when v_antes.scope = 'pessoal' then ' · Pessoal' else '' end,
    jsonb_build_object('antes', jsonb_build_object('devedor', v_antes.devedor, 'valor', v_antes.valor, 'data', v_antes.data),
                       'depois', jsonb_build_object('devedor', v_devedor, 'valor', round(p_valor, 2), 'data', p_data),
                       'escopo', v_antes.scope)
  );
end;
$$;

revoke execute on function public.editar_emprestimo(uuid, text, numeric, payment_method_type, date, text, boolean) from public, anon;
grant execute on function public.editar_emprestimo(uuid, text, numeric, payment_method_type, date, text, boolean) to authenticated, service_role;


-- ============================================================
-- migrations/2026-10-31-profissionais-e-assinaturas.sql
-- ============================================================
-- Profissionais da clínica e assinatura da sessão no Planejador HIPRO
-- (pedidos do dono, 31/10/2026).
--
-- A) Profissionais: cada cliente (clínica) cadastra as profissionais que
--    atendem (ex.: três atendentes). No planejamento, em vez de escrever o
--    nome toda vez, escolhe uma da lista ou cria mais uma. O planejamento
--    continua guardando o nome em estado.profissional (o prontuário antigo
--    sai igual) e passa a guardar também estado.profissionalId e
--    estado.profissionalRegistro (retrato da época; renomear depois não muda
--    planejamento feito). salvar_planejamento não muda.
--    O dono e a equipe com acesso à agenda veem todas; o login de cliente
--    (portal) vê e grava só as da clínica dela.
--    Os nomes já digitados nos planejamentos viram cadastro (um por cliente
--    e nome, sem duplicar).
--
-- B) Assinatura da sessão: o paciente e a profissional assinam com o dedo na
--    tela do celular do dono. Cada assinatura guarda a imagem (pasta privada
--    "assinaturas" do Storage, s/<planejamento>/<sessao>/<papel>-<id>.png),
--    o resumo assinado (resumo) e o sha256 desse resumo (conteudo_hash), para
--    a tela avisar quando a sessão mudou depois de assinada. Só o dono
--    (pode_assinar_sessao: admin ativo, não visualização, não cliente); nada
--    no portal por enquanto. Assinar de novo substitui a anterior (a função
--    devolve o caminho do arquivo antigo para a tela apagar); o histórico fica
--    nas movimentações.
--
-- Pode rodar mais de uma vez.

-- ============================================================
-- A) PROFISSIONAIS
-- ============================================================

create table if not exists public.profissionais (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  nome text not null check (btrim(nome) <> '' and length(nome) <= 120),
  registro text check (registro is null or length(registro) <= 60),
  ativo boolean not null default true,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Nome único por clínica, sem acento, maiúscula nem espaço sobrando (mesma regra dos pacientes).
create unique index if not exists profissionais_cliente_nome_uidx
  on public.profissionais (client_id, public.normalizar_nome_paciente(nome));
alter table public.profissionais enable row level security;
drop policy if exists "profissionais_select" on public.profissionais;
create policy "profissionais_select" on public.profissionais for select
  using (has_module_permission('agenda'));
drop policy if exists "profissionais_select_cliente" on public.profissionais;
create policy "profissionais_select_cliente" on public.profissionais for select
  using (client_id = public.cliente_do_usuario());
revoke all on public.profissionais from anon;
grant select on public.profissionais to authenticated;
drop trigger if exists trg_somente_leitura on public.profissionais;
create trigger trg_somente_leitura before insert or update or delete on public.profissionais
  for each statement execute function public.bloquear_somente_leitura();
comment on table public.profissionais is
  'Profissionais de cada clínica (cliente) que atendem os pacientes do Planejador HIPRO. O planejamento guarda o nome em estado.profissional e o id em estado.profissionalId. Escrita só por salvar_profissional e excluir_profissional.';

-- Criar ou editar. Login de cliente: sempre na clínica dela. Criar com um nome
-- que já existe na clínica devolve o cadastro que existe (e o reativa).
create or replace function public.salvar_profissional(
  p_id uuid,
  p_client_id uuid,
  p_nome text,
  p_registro text default null,
  p_ativo boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente uuid := cliente_do_usuario();
  v_client_id uuid := p_client_id;
  v_nome text := nullif(btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
  v_registro text := nullif(btrim(regexp_replace(coalesce(p_registro, ''), '\s+', ' ', 'g')), '');
  v_id uuid := p_id;
  v_existe profissionais%rowtype;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para cadastrar profissionais.';
  end if;
  if v_nome is null then raise exception 'Escreva o nome da profissional.'; end if;
  if length(v_nome) > 120 then raise exception 'Nome grande demais.'; end if;
  if length(coalesce(v_registro, '')) > 60 then raise exception 'Registro grande demais.'; end if;
  if v_cliente is not null then v_client_id := v_cliente; end if;

  if v_id is null then
    if v_client_id is null or not exists (select 1 from clients where id = v_client_id) then
      raise exception 'Escolha a cliente (clínica) da profissional.';
    end if;
    select * into v_existe from profissionais
     where client_id = v_client_id and normalizar_nome_paciente(nome) = normalizar_nome_paciente(v_nome);
    if v_existe.id is not null then
      update profissionais set
        ativo = true,
        registro = coalesce(v_registro, registro),
        updated_at = now()
       where id = v_existe.id;
      return v_existe.id;
    end if;
    insert into profissionais (client_id, nome, registro, ativo)
    values (v_client_id, v_nome, v_registro, coalesce(p_ativo, true))
    returning id into v_id;
    perform registrar_movimentacao('criado', 'profissional', v_id,
      'Profissional cadastrada: ' || v_nome
        || case when v_cliente is not null then ' (pela cliente)' else '' end,
      jsonb_build_object('client_id', v_client_id, 'registro', v_registro));
  else
    select * into v_existe from profissionais where id = v_id and (v_cliente is null or client_id = v_cliente);
    if v_existe.id is null then raise exception 'Profissional não encontrada.'; end if;
    if exists (select 1 from profissionais
                where client_id = v_existe.client_id and id <> v_id
                  and normalizar_nome_paciente(nome) = normalizar_nome_paciente(v_nome)) then
      raise exception 'Já existe uma profissional com esse nome nesta clínica.';
    end if;
    update profissionais set
      nome = v_nome,
      registro = v_registro,
      ativo = coalesce(p_ativo, ativo),
      updated_at = now()
     where id = v_id;
    perform registrar_movimentacao('editado', 'profissional', v_id,
      'Profissional atualizada: ' || v_nome
        || case when not coalesce(p_ativo, v_existe.ativo) then ' (desativada)' else '' end,
      jsonb_build_object('client_id', v_existe.client_id, 'registro', v_registro, 'ativo', coalesce(p_ativo, v_existe.ativo)));
  end if;
  return v_id;
end;
$$;
revoke execute on function public.salvar_profissional(uuid, uuid, text, text, boolean) from public, anon;
grant execute on function public.salvar_profissional(uuid, uuid, text, text, boolean) to authenticated, service_role;

-- Apaga só a que nunca foi usada (em planejamento, pelo id ou pelo nome, ou
-- em assinatura); a usada é desativada. Devolve 'excluida' ou 'desativada'.
create or replace function public.excluir_profissional(p_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente uuid := cliente_do_usuario();
  v profissionais%rowtype;
  v_usada boolean;
begin
  if v_cliente is null and not has_module_permission('agenda') then
    raise exception 'Sem permissão para excluir profissionais.';
  end if;
  select * into v from profissionais where id = p_id and (v_cliente is null or client_id = v_cliente);
  if v.id is null then raise exception 'Profissional não encontrada.'; end if;

  v_usada := exists (
      select 1 from planejamentos pl
       where pl.client_id = v.client_id
         and (pl.estado ->> 'profissionalId' = v.id::text
              or normalizar_nome_paciente(pl.estado ->> 'profissional') = normalizar_nome_paciente(v.nome)))
    or exists (select 1 from assinaturas_sessao a where a.profissional_id = v.id);

  if v_usada then
    update profissionais set ativo = false, updated_at = now() where id = v.id;
    perform registrar_movimentacao('editado', 'profissional', v.id,
      'Profissional desativada (já usada em planejamento): ' || v.nome, jsonb_build_object('client_id', v.client_id));
    return 'desativada';
  end if;
  delete from profissionais where id = v.id;
  perform registrar_movimentacao('excluido', 'profissional', v.id,
    'Profissional excluída: ' || v.nome, jsonb_build_object('client_id', v.client_id));
  return 'excluida';
end;
$$;
revoke execute on function public.excluir_profissional(uuid) from public, anon;
grant execute on function public.excluir_profissional(uuid) to authenticated, service_role;

-- ============================================================
-- B) ASSINATURA DA SESSÃO (só o dono)
-- ============================================================

create or replace function public.pode_assinar_sessao()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from profiles
     where id = auth.uid()
       and active
       and is_admin
       and not coalesce(somente_leitura, false)
       and cliente_id is null
  );
$$;
revoke execute on function public.pode_assinar_sessao() from public, anon;
grant execute on function public.pode_assinar_sessao() to authenticated, service_role;

create table if not exists public.assinaturas_sessao (
  id uuid primary key default gen_random_uuid(),
  planejamento_id uuid not null references public.planejamentos(id) on delete cascade,
  sessao int not null check (sessao between 1 and 50),
  papel text not null check (papel in ('paciente', 'profissional')),
  nome text not null check (btrim(nome) <> '' and length(nome) <= 120),
  profissional_id uuid references public.profissionais(id) on delete set null,
  registro text check (registro is null or length(registro) <= 60),
  imagem text not null,
  conteudo_hash text not null check (conteudo_hash ~ '^[0-9a-f]{64}$'),
  resumo jsonb not null default '{}'::jsonb check (jsonb_typeof(resumo) = 'object'),
  assinada_em timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  aparelho text check (aparelho is null or length(aparelho) <= 300),
  constraint assinaturas_sessao_unica unique (planejamento_id, sessao, papel)
);
alter table public.assinaturas_sessao enable row level security;
drop policy if exists "assinaturas_sessao_select" on public.assinaturas_sessao;
create policy "assinaturas_sessao_select" on public.assinaturas_sessao for select
  using (public.pode_assinar_sessao());
revoke all on public.assinaturas_sessao from anon;
grant select on public.assinaturas_sessao to authenticated;
drop trigger if exists trg_somente_leitura on public.assinaturas_sessao;
create trigger trg_somente_leitura before insert or update or delete on public.assinaturas_sessao
  for each statement execute function public.bloquear_somente_leitura();
comment on table public.assinaturas_sessao is
  'Assinaturas (paciente e profissional) de cada sessão de um planejamento do Planejador HIPRO, colhidas com o dedo no celular do dono. imagem = caminho na pasta privada assinaturas do Storage; resumo = o que foi assinado; conteudo_hash = sha256 do resumo canônico. Uma por sessão e papel (assinar de novo substitui). Só pode_assinar_sessao(). Escrita só por registrar_assinatura_sessao e excluir_assinatura_sessao.';

-- Registra (ou substitui) a assinatura de um papel numa sessão. Devolve o id
-- novo e o caminho da imagem anterior (para a tela apagar o arquivo).
create or replace function public.registrar_assinatura_sessao(
  p_planejamento_id uuid,
  p_sessao int,
  p_papel text,
  p_nome text,
  p_profissional_id uuid,
  p_registro text,
  p_imagem text,
  p_conteudo_hash text,
  p_resumo jsonb,
  p_aparelho text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plano planejamentos%rowtype;
  v_prof profissionais%rowtype;
  v_nome text := nullif(btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
  v_registro text := nullif(btrim(regexp_replace(coalesce(p_registro, ''), '\s+', ' ', 'g')), '');
  v_prof_id uuid;
  v_max int;
  v_prefixo text;
  v_anterior text;
  v_id uuid;
begin
  if not pode_assinar_sessao() then
    raise exception 'Sem permissão para colher assinaturas.';
  end if;
  select * into v_plano from planejamentos where id = p_planejamento_id;
  if v_plano.id is null then raise exception 'Planejamento não encontrado.'; end if;
  if p_papel is null or p_papel not in ('paciente', 'profissional') then
    raise exception 'Papel inválido.';
  end if;
  begin
    v_max := greatest(coalesce(nullif(v_plano.estado ->> 'sessoesTotal', '')::int, 1),
                      coalesce(nullif(v_plano.estado ->> 'sessaoAtual', '')::int, 1), 1);
  exception when others then v_max := 1;
  end;
  if p_sessao is null or p_sessao < 1 or p_sessao > least(v_max, 50) then
    raise exception 'Sessão inválida.';
  end if;
  if v_nome is null then raise exception 'Escreva o nome de quem assina.'; end if;
  if length(v_nome) > 120 then raise exception 'Nome grande demais.'; end if;
  if length(coalesce(v_registro, '')) > 60 then raise exception 'Registro grande demais.'; end if;
  v_prefixo := 's/' || p_planejamento_id::text || '/' || p_sessao::text || '/' || p_papel || '-';
  if p_imagem is null or left(p_imagem, length(v_prefixo)) <> v_prefixo or right(p_imagem, 4) <> '.png' then
    raise exception 'Caminho da assinatura inválido.';
  end if;
  if p_conteudo_hash is null or p_conteudo_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Conferência do conteúdo inválida.';
  end if;
  if p_resumo is null or jsonb_typeof(p_resumo) <> 'object' or pg_column_size(p_resumo) > 200000 then
    raise exception 'Resumo da sessão inválido.';
  end if;

  if p_papel = 'profissional' and p_profissional_id is not null then
    select * into v_prof from profissionais where id = p_profissional_id;
    if v_prof.id is null or v_prof.client_id is distinct from v_plano.client_id then
      raise exception 'Esta profissional não é da clínica deste planejamento.';
    end if;
    v_prof_id := v_prof.id;
    v_registro := coalesce(v_registro, v_prof.registro);
  end if;
  if p_papel = 'paciente' then v_registro := null; end if;

  delete from assinaturas_sessao
   where planejamento_id = p_planejamento_id and sessao = p_sessao and papel = p_papel
   returning imagem into v_anterior;

  insert into assinaturas_sessao (planejamento_id, sessao, papel, nome, profissional_id, registro,
                                  imagem, conteudo_hash, resumo, aparelho)
  values (p_planejamento_id, p_sessao, p_papel, v_nome, v_prof_id, v_registro,
          p_imagem, p_conteudo_hash, p_resumo, nullif(left(btrim(coalesce(p_aparelho, '')), 300), ''))
  returning id into v_id;

  perform registrar_movimentacao('criado', 'assinatura_sessao', v_id,
    case when p_papel = 'paciente' then 'Assinatura do paciente ' else 'Assinatura da profissional ' end
      || v_nome || ' na Sessão ' || p_sessao
      || coalesce(' de ' || nullif(v_plano.paciente, ''), '')
      || case when v_anterior is not null then ' (substituiu a anterior)' else '' end,
    jsonb_build_object('planejamento_id', p_planejamento_id, 'sessao', p_sessao, 'papel', p_papel,
                       'conteudo_hash', p_conteudo_hash, 'profissional_id', v_prof_id));
  return jsonb_build_object('id', v_id, 'anterior', v_anterior);
end;
$$;
revoke execute on function public.registrar_assinatura_sessao(uuid, int, text, text, uuid, text, text, text, jsonb, text) from public, anon;
grant execute on function public.registrar_assinatura_sessao(uuid, int, text, text, uuid, text, text, text, jsonb, text) to authenticated, service_role;

-- Apaga uma assinatura e devolve o caminho da imagem (a tela apaga o arquivo).
create or replace function public.excluir_assinatura_sessao(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a assinaturas_sessao%rowtype;
begin
  if not pode_assinar_sessao() then
    raise exception 'Sem permissão para apagar assinaturas.';
  end if;
  delete from assinaturas_sessao where id = p_id returning * into a;
  if a.id is null then raise exception 'Assinatura não encontrada.'; end if;
  perform registrar_movimentacao('excluido', 'assinatura_sessao', a.id,
    case when a.papel = 'paciente' then 'Assinatura do paciente ' else 'Assinatura da profissional ' end
      || a.nome || ' na Sessão ' || a.sessao || ' apagada',
    jsonb_build_object('planejamento_id', a.planejamento_id, 'sessao', a.sessao, 'papel', a.papel));
  return jsonb_build_object('caminho', a.imagem);
end;
$$;
revoke execute on function public.excluir_assinatura_sessao(uuid) from public, anon;
grant execute on function public.excluir_assinatura_sessao(uuid) to authenticated, service_role;

-- Pasta privada "assinaturas" no Storage (PNG até 500 KB), só para o dono.
-- As políticas restritivas gerais (somente_leitura_nao_envia/altera/apaga)
-- também barram quem é só de visualização.
do $assinaturas$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sem Storage do Supabase: pasta das assinaturas não criada.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('assinaturas', 'assinaturas', false, 512000, array['image/png'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "assinaturas_ler" on storage.objects;
  drop policy if exists "assinaturas_enviar" on storage.objects;
  drop policy if exists "assinaturas_apagar" on storage.objects;

  create policy "assinaturas_ler" on storage.objects for select to authenticated
    using (bucket_id = 'assinaturas' and public.pode_assinar_sessao());
  create policy "assinaturas_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'assinaturas' and public.pode_assinar_sessao());
  create policy "assinaturas_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'assinaturas' and public.pode_assinar_sessao());
end
$assinaturas$;

-- ============================================================
-- SEMENTE: nomes já digitados nos planejamentos viram cadastro
-- (um por cliente e nome; fica o jeito escrito no mais recente).
-- ============================================================
insert into public.profissionais (client_id, nome, created_by, created_at)
select distinct on (pl.client_id, public.normalizar_nome_paciente(pl.estado ->> 'profissional'))
       pl.client_id,
       left(btrim(regexp_replace(pl.estado ->> 'profissional', '\s+', ' ', 'g')), 120),
       pl.created_by,
       pl.created_at
  from public.planejamentos pl
 where pl.client_id is not null
   and coalesce(btrim(pl.estado ->> 'profissional'), '') <> ''
   and not exists (select 1 from public.profissionais pr
                    where pr.client_id = pl.client_id
                      and public.normalizar_nome_paciente(pr.nome) = public.normalizar_nome_paciente(pl.estado ->> 'profissional'))
 order by pl.client_id, public.normalizar_nome_paciente(pl.estado ->> 'profissional'), pl.updated_at desc
on conflict do nothing;

-- ------------------------------------------------------------
-- MANUTENÇÃO DO HIPRO: TROCA DE ÁGUA (migrations/2026-11-01-manutencao-equipamento.sql)
-- ------------------------------------------------------------

-- Manutenção do HIPRO com lembretes (pedido do dono, 01/11/2026; e-book do
-- HIPRO, capítulo 26 "Manutenção e cuidados operacionais").
--
-- Cada linha é um cuidado de rotina feito num HIPRO. Por enquanto só a troca
-- de água do circuito (a cada 15 dias, com água destilada, deionizada,
-- desmineralizada ou para autoclave). O check de tipo é uma lista: tipo novo
-- (ex.: limpeza do filtro) entra trocando o check e as telas.
--
-- Escrita só por registrar_manutencao_equipamento e
-- excluir_manutencao_equipamento (desfazer engano). Idempotente.

create table if not exists public.manutencoes_equipamento (
  id uuid primary key default gen_random_uuid(),
  equipment_id uuid not null references public.equipments(id) on delete cascade,
  tipo text not null,
  feita_em date not null default public.hoje_local(),
  observacao text,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);

alter table public.manutencoes_equipamento drop constraint if exists manutencoes_equipamento_tipo_check;
alter table public.manutencoes_equipamento
  add constraint manutencoes_equipamento_tipo_check check (tipo in ('troca_agua'));

create index if not exists manutencoes_equipamento_equip_idx
  on public.manutencoes_equipamento (equipment_id, tipo, feita_em desc);

comment on table public.manutencoes_equipamento is
  'Cuidados de rotina feitos em cada HIPRO (hoje só troca_agua, a cada 15 dias). Escrita só por registrar_manutencao_equipamento e excluir_manutencao_equipamento.';

alter table public.manutencoes_equipamento enable row level security;
drop policy if exists "manutencoes_equipamento_select" on public.manutencoes_equipamento;
create policy "manutencoes_equipamento_select" on public.manutencoes_equipamento
  for select using (
    has_module_permission('equipamentos') or has_module_permission('agenda') or has_module_permission('dashboard')
  );

revoke all on public.manutencoes_equipamento from anon;
grant select on public.manutencoes_equipamento to authenticated, service_role;

drop trigger if exists trg_somente_leitura on public.manutencoes_equipamento;
create trigger trg_somente_leitura before insert or update or delete on public.manutencoes_equipamento
  for each statement execute function public.bloquear_somente_leitura();

-- Rótulo do tipo, para mensagens.
create or replace function public.rotulo_manutencao_equipamento(p_tipo text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_tipo when 'troca_agua' then 'Troca de água' else p_tipo end;
$$;
revoke execute on function public.rotulo_manutencao_equipamento(text) from public, anon;
grant execute on function public.rotulo_manutencao_equipamento(text) to authenticated, service_role;

create or replace function public.registrar_manutencao_equipamento(
  p_equipment_id uuid,
  p_tipo text,
  p_data date default null,
  p_observacao text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_data date := coalesce(p_data, public.hoje_local());
  v_obs text := nullif(btrim(coalesce(p_observacao, '')), '');
  v_id uuid;
begin
  if not has_module_permission('equipamentos') then
    raise exception 'Sem permissão para mexer nos equipamentos.';
  end if;
  if p_tipo is null or p_tipo not in ('troca_agua') then
    raise exception 'Tipo de manutenção desconhecido.';
  end if;
  if v_data > public.hoje_local() then
    raise exception 'A manutenção não pode ser numa data futura.';
  end if;
  if v_data < public.hoje_local() - 365 then
    raise exception 'Data muito antiga. Confira o dia.';
  end if;
  if v_obs is not null and length(v_obs) > 500 then
    raise exception 'Observação muito longa (máximo 500 caracteres).';
  end if;

  select name into v_nome from equipments where id = p_equipment_id;
  if v_nome is null then
    raise exception 'Equipamento não encontrado.';
  end if;

  insert into manutencoes_equipamento (equipment_id, tipo, feita_em, observacao)
  values (p_equipment_id, p_tipo, v_data, v_obs)
  returning id into v_id;

  perform public.registrar_movimentacao(
    'editado', 'equipments', p_equipment_id, 'Equipamento ' || v_nome,
    jsonb_build_object(
      'acao_detalhada', rotulo_manutencao_equipamento(p_tipo) || ' feita em ' || to_char(v_data, 'DD/MM/YYYY'),
      'manutencao_id', v_id,
      'observacao', v_obs
    )
  );
  return v_id;
end;
$$;
revoke execute on function public.registrar_manutencao_equipamento(uuid, text, date, text) from public, anon;
grant execute on function public.registrar_manutencao_equipamento(uuid, text, date, text) to authenticated, service_role;

create or replace function public.excluir_manutencao_equipamento(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_m record;
  v_nome text;
begin
  if not has_module_permission('equipamentos') then
    raise exception 'Sem permissão para mexer nos equipamentos.';
  end if;
  select * into v_m from manutencoes_equipamento where id = p_id;
  if v_m.id is null then
    raise exception 'Registro não encontrado.';
  end if;
  select name into v_nome from equipments where id = v_m.equipment_id;

  delete from manutencoes_equipamento where id = p_id;

  perform public.registrar_movimentacao(
    'excluido', 'equipments', v_m.equipment_id, 'Equipamento ' || coalesce(v_nome, ''),
    jsonb_build_object(
      'acao_detalhada', rotulo_manutencao_equipamento(v_m.tipo) || ' de ' || to_char(v_m.feita_em, 'DD/MM/YYYY') || ' desfeita'
    )
  );
end;
$$;
revoke execute on function public.excluir_manutencao_equipamento(uuid) from public, anon;
grant execute on function public.excluir_manutencao_equipamento(uuid) to authenticated, service_role;

-- ===== 2026-11-01-triagem-assinatura.sql =====
-- Triagem de contraindicações e termo de consentimento na assinatura do
-- paciente (Planejador HIPRO, "Colher assinaturas"; pedido do dono a partir
-- do e-book do HIPRO, cap. 8, 22 e 24). 01/11/2026.
--
-- 1) assinaturas_sessao.triagem (jsonb, nulo nas assinaturas antigas e na da
--    profissional): condições marcadas (absolutas e relativas), confirmação
--    da profissional, disparo teste, versão e texto do termo aceito.
--    Fica FORA do conteudo_hash (o hash continua só do atendimento).
-- 2) registrar_assinatura_sessao ganha p_triagem jsonb default null no fim.
--    Chamada sem ele funciona como antes. A assinatura antiga (10 parâmetros)
--    é apagada para não haver duas versões; revoke/grant na nova.
-- Pode rodar mais de uma vez.

alter table public.assinaturas_sessao add column if not exists triagem jsonb;
alter table public.assinaturas_sessao drop constraint if exists assinaturas_sessao_triagem_objeto;
alter table public.assinaturas_sessao add constraint assinaturas_sessao_triagem_objeto
  check (triagem is null or jsonb_typeof(triagem) = 'object');
comment on column public.assinaturas_sessao.triagem is
  'Só na assinatura do paciente: triagem de contraindicações (situacao sem/relativa/absoluta, marcadas, absolutas, relativas, nomes, disparoTeste, relativaLiberada, absolutaConfirmada) e termo de consentimento aceito (termo.versao, termo.texto, termo.resumo). Fora do conteudo_hash.';

drop function if exists public.registrar_assinatura_sessao(uuid, int, text, text, uuid, text, text, text, jsonb, text);

-- Registra (ou substitui) a assinatura de um papel numa sessão. Devolve o id
-- novo e o caminho da imagem anterior (para a tela apagar o arquivo).
create or replace function public.registrar_assinatura_sessao(
  p_planejamento_id uuid,
  p_sessao int,
  p_papel text,
  p_nome text,
  p_profissional_id uuid,
  p_registro text,
  p_imagem text,
  p_conteudo_hash text,
  p_resumo jsonb,
  p_aparelho text default null,
  p_triagem jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plano planejamentos%rowtype;
  v_prof profissionais%rowtype;
  v_nome text := nullif(btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
  v_registro text := nullif(btrim(regexp_replace(coalesce(p_registro, ''), '\s+', ' ', 'g')), '');
  v_prof_id uuid;
  v_max int;
  v_prefixo text;
  v_anterior text;
  v_id uuid;
  v_triagem jsonb;
begin
  if not pode_assinar_sessao() then
    raise exception 'Sem permissão para colher assinaturas.';
  end if;
  select * into v_plano from planejamentos where id = p_planejamento_id;
  if v_plano.id is null then raise exception 'Planejamento não encontrado.'; end if;
  if p_papel is null or p_papel not in ('paciente', 'profissional') then
    raise exception 'Papel inválido.';
  end if;
  begin
    v_max := greatest(coalesce(nullif(v_plano.estado ->> 'sessoesTotal', '')::int, 1),
                      coalesce(nullif(v_plano.estado ->> 'sessaoAtual', '')::int, 1), 1);
  exception when others then v_max := 1;
  end;
  if p_sessao is null or p_sessao < 1 or p_sessao > least(v_max, 50) then
    raise exception 'Sessão inválida.';
  end if;
  if v_nome is null then raise exception 'Escreva o nome de quem assina.'; end if;
  if length(v_nome) > 120 then raise exception 'Nome grande demais.'; end if;
  if length(coalesce(v_registro, '')) > 60 then raise exception 'Registro grande demais.'; end if;
  v_prefixo := 's/' || p_planejamento_id::text || '/' || p_sessao::text || '/' || p_papel || '-';
  if p_imagem is null or left(p_imagem, length(v_prefixo)) <> v_prefixo or right(p_imagem, 4) <> '.png' then
    raise exception 'Caminho da assinatura inválido.';
  end if;
  if p_conteudo_hash is null or p_conteudo_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Conferência do conteúdo inválida.';
  end if;
  if p_resumo is null or jsonb_typeof(p_resumo) <> 'object' or pg_column_size(p_resumo) > 200000 then
    raise exception 'Resumo da sessão inválido.';
  end if;

  if p_papel = 'profissional' and p_profissional_id is not null then
    select * into v_prof from profissionais where id = p_profissional_id;
    if v_prof.id is null or v_prof.client_id is distinct from v_plano.client_id then
      raise exception 'Esta profissional não é da clínica deste planejamento.';
    end if;
    v_prof_id := v_prof.id;
    v_registro := coalesce(v_registro, v_prof.registro);
  end if;
  if p_papel = 'paciente' then v_registro := null; end if;

  -- Triagem de contraindicações e termo de consentimento: só na assinatura
  -- do paciente. Absoluta marcada exige a confirmação da profissional.
  if p_papel = 'paciente' and p_triagem is not null then
    if jsonb_typeof(p_triagem) <> 'object' or pg_column_size(p_triagem) > 50000 then
      raise exception 'Triagem inválida.';
    end if;
    v_triagem := p_triagem;
    if jsonb_typeof(v_triagem -> 'absolutas') = 'array' and jsonb_array_length(v_triagem -> 'absolutas') > 0
       and coalesce(v_triagem ->> 'absolutaConfirmada', 'false') <> 'true' then
      raise exception 'Contraindicação absoluta marcada: falta a confirmação da profissional.';
    end if;
    if coalesce(v_triagem #>> '{termo,aceito}', 'false') <> 'true' then
      raise exception 'Falta o paciente concordar com o termo de consentimento.';
    end if;
  end if;

  delete from assinaturas_sessao
   where planejamento_id = p_planejamento_id and sessao = p_sessao and papel = p_papel
   returning imagem into v_anterior;

  insert into assinaturas_sessao (planejamento_id, sessao, papel, nome, profissional_id, registro,
                                  imagem, conteudo_hash, resumo, aparelho, triagem)
  values (p_planejamento_id, p_sessao, p_papel, v_nome, v_prof_id, v_registro,
          p_imagem, p_conteudo_hash, p_resumo, nullif(left(btrim(coalesce(p_aparelho, '')), 300), ''), v_triagem)
  returning id into v_id;

  perform registrar_movimentacao('criado', 'assinatura_sessao', v_id,
    case when p_papel = 'paciente' then 'Assinatura do paciente ' else 'Assinatura da profissional ' end
      || v_nome || ' na Sessão ' || p_sessao
      || coalesce(' de ' || nullif(v_plano.paciente, ''), '')
      || case when v_anterior is not null then ' (substituiu a anterior)' else '' end,
    jsonb_build_object('planejamento_id', p_planejamento_id, 'sessao', p_sessao, 'papel', p_papel,
                       'conteudo_hash', p_conteudo_hash, 'profissional_id', v_prof_id,
                       'triagem', v_triagem ->> 'situacao', 'termo_versao', v_triagem #>> '{termo,versao}'));
  return jsonb_build_object('id', v_id, 'anterior', v_anterior);
end;
$$;
revoke execute on function public.registrar_assinatura_sessao(uuid, int, text, text, uuid, text, text, text, jsonb, text, jsonb) from public, anon;
grant execute on function public.registrar_assinatura_sessao(uuid, int, text, text, uuid, text, text, text, jsonb, text, jsonb) to authenticated, service_role;

-- ============================================================
-- 2026-11-02-fotos-no-portal.sql
-- ============================================================
-- Fotos dos pacientes no portal, só para quem o dono liberar (02/11/2026).
--
-- Até aqui só o dono via e enviava fotos. Agora cada cliente pode ganhar a
-- permissão de ver, enviar e apagar as fotos DOS PACIENTES DELA no portal
-- (clients.portal_fotos, desligada para todas). O resto não muda: só entra foto
-- de paciente que autorizou, o acesso de visualização não vê nada e a conta do
-- uso (uso_fotos_pacientes) continua só do dono.

-- 1. A chave por cliente.
alter table public.clients add column if not exists portal_fotos boolean not null default false;
comment on column public.clients.portal_fotos is
  'Liberada pelo dono (tela Acessos ao Planejador): o login desta cliente no portal vê, envia e apaga as fotos dos pacientes dela.';

-- 2. Pode mexer nas fotos DESTE paciente? O dono sempre; a cliente do portal só
--    nos pacientes dela, com o portal válido e a chave ligada.
create or replace function public.pode_fotos_do_paciente(p_paciente_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.pode_ver_fotos_paciente()
      or exists (
        select 1
          from pacientes pa
          join clients c on c.id = pa.client_id
         where pa.id = p_paciente_id
           and c.portal_fotos
           and pa.client_id = public.cliente_do_usuario()
      );
$$;
revoke execute on function public.pode_fotos_do_paciente(uuid) from public, anon;
grant execute on function public.pode_fotos_do_paciente(uuid) to authenticated, service_role;

-- Paciente pelo caminho do arquivo (p/<paciente_id>/<etapa>/<id>.jpg); nulo se não for desse jeito.
create or replace function public.paciente_do_caminho_foto(p_nome text)
returns uuid
language plpgsql
immutable
set search_path = public
as $$
begin
  if split_part(coalesce(p_nome, ''), '/', 1) <> 'p' then return null; end if;
  return split_part(p_nome, '/', 2)::uuid;
exception when others then
  return null;
end;
$$;
revoke execute on function public.paciente_do_caminho_foto(text) from public, anon;
grant execute on function public.paciente_do_caminho_foto(text) to authenticated, service_role;

-- Para a tela do portal: a cliente logada pode usar as fotos?
create or replace function public.portal_fotos_liberadas()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select c.portal_fotos from clients c where c.id = public.cliente_do_usuario()), false);
$$;
revoke execute on function public.portal_fotos_liberadas() from public, anon;
grant execute on function public.portal_fotos_liberadas() to authenticated, service_role;

-- 3. O dono liga e desliga.
create or replace function public.definir_fotos_portal(p_client_id uuid, p_liberado boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('configuracoes') then
    raise exception 'Só o administrador libera as fotos.';
  end if;
  update clients set portal_fotos = coalesce(p_liberado, false) where id = p_client_id;
  if not found then raise exception 'Cliente não encontrada.'; end if;
  perform registrar_movimentacao('editado', 'cliente', p_client_id, descrever_registro('clients', p_client_id),
    jsonb_build_object('acao_detalhada', case when coalesce(p_liberado, false)
      then 'Fotos dos pacientes liberadas no portal' else 'Fotos dos pacientes retiradas do portal' end));
end;
$$;
revoke execute on function public.definir_fotos_portal(uuid, boolean) from public, anon;
grant execute on function public.definir_fotos_portal(uuid, boolean) to authenticated, service_role;

-- 4. Leitura da lista de fotos.
drop policy if exists "paciente_fotos_select" on public.paciente_fotos;
create policy "paciente_fotos_select" on public.paciente_fotos for select
  using (public.pode_fotos_do_paciente(paciente_id));

-- 5. Funções de escrita: mesma regra, por paciente.
create or replace function public.definir_autorizacao_fotos(p_paciente_id uuid, p_autorizado boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
begin
  if not pode_fotos_do_paciente(p_paciente_id) then
    raise exception 'Sem permissão para as fotos dos pacientes.';
  end if;
  select nome into v_nome from pacientes where id = p_paciente_id;
  if not found then raise exception 'Paciente não encontrado.'; end if;
  if not coalesce(p_autorizado, false)
     and exists (select 1 from paciente_fotos where paciente_id = p_paciente_id) then
    raise exception 'Apague as fotos antes de tirar a autorização.';
  end if;
  update pacientes set
    fotos_autorizadas_em = case when coalesce(p_autorizado, false) then now() else null end,
    updated_at = now()
   where id = p_paciente_id;
  perform registrar_movimentacao('editado', 'paciente', p_paciente_id,
    case when coalesce(p_autorizado, false)
         then 'Uso de imagem autorizado: ' || v_nome
         else 'Autorização de uso de imagem retirada: ' || v_nome end,
    jsonb_build_object('fotos_autorizadas', coalesce(p_autorizado, false)));
end;
$$;
revoke execute on function public.definir_autorizacao_fotos(uuid, boolean) from public, anon;
grant execute on function public.definir_autorizacao_fotos(uuid, boolean) to authenticated, service_role;

create or replace function public.registrar_foto_paciente(
  p_paciente_id uuid,
  p_etapa text,
  p_area text,
  p_caminho text,
  p_miniatura text,
  p_largura int,
  p_altura int,
  p_tamanho_bytes int,
  p_tirada_em date default null,
  p_planejamento_id uuid default null,
  p_observacao text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pac pacientes%rowtype;
  v_prefixo text;
  v_area text := nullif(left(btrim(coalesce(p_area, '')), 60), '');
  v_id uuid;
begin
  if not pode_fotos_do_paciente(p_paciente_id) then
    raise exception 'Sem permissão para as fotos dos pacientes.';
  end if;
  select * into v_pac from pacientes where id = p_paciente_id;
  if v_pac.id is null then raise exception 'Paciente não encontrado.'; end if;
  if v_pac.fotos_autorizadas_em is null then
    raise exception 'Marque primeiro que o paciente autorizou as fotos.';
  end if;
  if p_etapa is null or p_etapa not in ('antes', 'imediato', 'd30', 'd60', 'd90') then
    raise exception 'Etapa inválida.';
  end if;
  v_prefixo := 'p/' || p_paciente_id::text || '/';
  if p_caminho is null or left(p_caminho, length(v_prefixo)) <> v_prefixo
     or p_miniatura is null or left(p_miniatura, length(v_prefixo)) <> v_prefixo then
    raise exception 'Caminho da foto inválido.';
  end if;
  if p_planejamento_id is not null
     and not exists (select 1 from planejamentos where id = p_planejamento_id and paciente_id = p_paciente_id) then
    raise exception 'Este planejamento não é deste paciente.';
  end if;

  insert into paciente_fotos (paciente_id, planejamento_id, etapa, area, caminho, miniatura,
                              largura, altura, tamanho_bytes, tirada_em, observacao)
  values (p_paciente_id, p_planejamento_id, p_etapa, v_area, p_caminho, p_miniatura,
          p_largura, p_altura, greatest(coalesce(p_tamanho_bytes, 0), 0),
          coalesce(p_tirada_em, hoje_local()), nullif(btrim(left(p_observacao, 1000)), ''))
  returning id into v_id;
  perform registrar_movimentacao('criado', 'paciente_foto', v_id,
    'Foto do paciente ' || v_pac.nome || ' (' || p_etapa || coalesce(', ' || v_area, '') || ')',
    jsonb_build_object('paciente_id', p_paciente_id, 'etapa', p_etapa, 'planejamento_id', p_planejamento_id));
  return v_id;
end;
$$;
revoke execute on function public.registrar_foto_paciente(uuid, text, text, text, text, int, int, int, date, uuid, text) from public, anon;
grant execute on function public.registrar_foto_paciente(uuid, text, text, text, text, int, int, int, date, uuid, text) to authenticated, service_role;

create or replace function public.excluir_foto_paciente(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  f paciente_fotos%rowtype;
  v_nome text;
begin
  select * into f from paciente_fotos where id = p_id;
  if f.id is null then raise exception 'Foto não encontrada.'; end if;
  if not pode_fotos_do_paciente(f.paciente_id) then
    raise exception 'Sem permissão para as fotos dos pacientes.';
  end if;
  delete from paciente_fotos where id = p_id;
  select nome into v_nome from pacientes where id = f.paciente_id;
  perform registrar_movimentacao('excluido', 'paciente_foto', p_id,
    'Foto do paciente ' || coalesce(v_nome, '') || ' apagada (' || f.etapa || coalesce(', ' || f.area, '') || ')',
    jsonb_build_object('paciente_id', f.paciente_id, 'etapa', f.etapa));
  return jsonb_build_object('caminho', f.caminho, 'miniatura', f.miniatura);
end;
$$;
revoke execute on function public.excluir_foto_paciente(uuid) from public, anon;
grant execute on function public.excluir_foto_paciente(uuid) to authenticated, service_role;

-- 6. Arquivos da pasta privada: o paciente vem do caminho.
do $fotosportal$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    return;
  end if;
  drop policy if exists "fotos_pacientes_ler" on storage.objects;
  drop policy if exists "fotos_pacientes_enviar" on storage.objects;
  drop policy if exists "fotos_pacientes_apagar" on storage.objects;
  create policy "fotos_pacientes_ler" on storage.objects for select to authenticated
    using (bucket_id = 'fotos-pacientes' and public.pode_fotos_do_paciente(public.paciente_do_caminho_foto(name)));
  create policy "fotos_pacientes_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'fotos-pacientes' and public.pode_fotos_do_paciente(public.paciente_do_caminho_foto(name)));
  create policy "fotos_pacientes_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'fotos-pacientes' and public.pode_fotos_do_paciente(public.paciente_do_caminho_foto(name)));
end
$fotosportal$;

-- ============================================================
-- 2026-11-02-cadastro-como-conheceu.sql
-- ============================================================
-- Formulário de cadastro da cliente: "Como conheceu a Harmonize?" (02/11/2026).
--
-- O formulário (/cadastro/<token>) pergunta como ela conheceu a Harmonize e,
-- se foi indicação, o nome de quem indicou. convite_cadastro_receber passa a:
--  - gravar a origem na ficha (lead novo já nasce com ela; ficha existente só
--    recebe se ainda não tinha origem ou se era "formulario");
--  - ligar clients.indicado_por quando um único cadastro tem exatamente o nome
--    informado (sem acento nem maiúscula); senão fica só na anotação;
--  - criar uma anotação da cliente (origem nova 'formulario') com a resposta.
-- Mesma assinatura e mesmas permissões (só service_role). Não altera dado existente.
--
-- convite_cadastro_abrir passa a devolver também nome completo, documento,
-- clínica, endereço, cidade e UF da ficha ligada ao link, para o formulário
-- já vir preenchido quando o dono puxa um lead ou cliente que já existe.

alter table public.cliente_anotacoes drop constraint if exists cliente_anotacoes_origem_check;
alter table public.cliente_anotacoes add constraint cliente_anotacoes_origem_check
  check (origem in ('digitada', 'voz', 'assistente', 'campanha', 'formulario'));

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
  -- Como conheceu a Harmonize (código da lista de origens) e, se foi indicação, quem indicou.
  v_origem text := lower(nullif(btrim(p_dados ->> 'como_conheceu'), ''));
  v_origem_rotulo text := left(nullif(btrim(p_dados ->> 'como_conheceu_rotulo'), ''), 40);
  v_indicou text := left(nullif(btrim(p_dados ->> 'indicado_por'), ''), 120);
  v_indicou_id uuid;
  v_nota text;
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
  if v_origem is not null and v_origem !~ '^[a-z0-9_]{1,40}$' then v_origem := null; v_origem_rotulo := null; end if;
  if v_origem is distinct from 'indicacao' then v_indicou := null; end if;

  -- Quem é: a cliente do link; senão, o mesmo WhatsApp (11 ou 10 dígitos finais; 8 se só um bater).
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
                              'city', city, 'state', state)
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
      -- A resposta dela vale quando a ficha ainda não tinha origem (ou só "formulário").
      origem = case when origem is null or origem = 'formulario' then coalesce(v_origem, origem) else origem end
    where id = v_client;
  else
    v_novo := true;
    insert into clients (name, treatment, display_name, whatsapp, email, document, clinic_name, address, city, state, origem, stage)
    values (v_nome, v_trat, v_exib, v_whats, v_email, v_doc, v_clinica, v_end, v_cidade, v_uf, coalesce(v_origem, 'formulario'), 'lead')
    returning id into v_client;
  end if;

  -- Quem indicou: liga à ficha só quando um único cadastro tem exatamente esse nome.
  if v_indicou is not null then
    select min(id::text)::uuid into v_indicou_id from clients
     where not is_test and id <> v_client
       and (normalizar_nome_paciente(name) = normalizar_nome_paciente(v_indicou)
            or normalizar_nome_paciente(display_name) = normalizar_nome_paciente(v_indicou))
    having count(*) = 1;
    if v_indicou_id is not null then
      update clients set indicado_por = v_indicou_id where id = v_client and indicado_por is null;
    end if;
  end if;
  if v_origem is not null then
    v_nota := 'Pelo formulário: conheceu a Harmonize por '
      || case when v_indicou is not null then 'indicação de ' || v_indicou
              else coalesce(v_origem_rotulo, v_origem) end || '.';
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
    when cv.expira_em <= now() then jsonb_build_object('valido', false, 'motivo', 'Este link venceu. Peça um novo para a Harmonize.')
    else jsonb_build_object('valido', true,
           'tratamento', c.treatment, 'nome_exibicao', c.display_name, 'whatsapp', c.whatsapp, 'email', c.email,
           -- O resto da ficha, para o formulário já vir preenchido (02/11/2026).
           'nome_completo', c.name, 'documento', c.document, 'clinica', c.clinic_name,
           'endereco', c.address, 'cidade', c.city, 'uf', c.state)
  end
  from (select 1) x
  left join convites_cadastro cv on cv.token = p_token
  left join clients c on c.id = cv.client_id;
$$;

revoke execute on function public.convite_cadastro_abrir(text) from public, anon, authenticated;
grant execute on function public.convite_cadastro_abrir(text) to service_role;

-- ============================================================
-- 2026-11-02-programa-indicacao.sql
-- ============================================================
-- Programa de indicação (02/11/2026, pedido do dono).
--
-- Regras do dono:
--  - Quem indica ganha 10% de desconto quando a indicada faz a PRIMEIRA locação
--    de HIPRO (mentoria não conta). A indicada também ganha 10% na primeira locação.
--  - Um desconto por locação: 2 indicações = 10% numa locação e 10% na seguinte.
--  - O desconto vale 90 dias. Entra sozinho na finalização da locação, com opção
--    de tirar (a tela marca como usado por usar_desconto_indicacao).
--  - Cada cliente tem o seu link (/indicacao/<codigo>): a indicada preenche o
--    cadastro em até 7 dias e já fica amarrada a quem indicou.
--  - Indicação digitada no formulário que não bate com um cadastro só (nenhum
--    ou mais de um com o nome) fica em clients.indicacao_nome para o dono ligar.
--
-- Tudo novo; não altera nem apaga dado existente.

-- 1. Colunas novas.
alter table public.clients add column if not exists codigo_indicacao text;
alter table public.clients add column if not exists indicacao_nome text;
create unique index if not exists clients_codigo_indicacao_uk on public.clients (codigo_indicacao) where codigo_indicacao is not null;
comment on column public.clients.codigo_indicacao is 'Código do link de indicação da cliente (/indicacao/<codigo>), gerado por codigo_indicacao_cliente.';
comment on column public.clients.indicacao_nome is 'Nome de quem indicou, digitado no formulário, quando não deu para ligar a um cadastro só. O dono liga (definir_indicacao) ou dispensa.';

alter table public.convites_cadastro add column if not exists indicador_id uuid references public.clients(id) on delete set null;
comment on column public.convites_cadastro.indicador_id is 'Link de indicação: a cliente dona do link (a indicada fica com indicado_por = ela).';

alter table public.cliente_anotacoes drop constraint if exists cliente_anotacoes_origem_check;
alter table public.cliente_anotacoes add constraint cliente_anotacoes_origem_check
  check (origem in ('digitada', 'voz', 'assistente', 'campanha', 'formulario', 'indicacao'));

-- 2. Descontos ganhos.
create table if not exists public.descontos_indicacao (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  tipo text not null check (tipo in ('indicou', 'indicado')),
  outro_client_id uuid references public.clients(id) on delete set null,
  percentual numeric(5,2) not null default 10 check (percentual > 0 and percentual <= 100),
  valido_ate date not null,
  origem_rental_id uuid references public.rentals(id) on delete set null,
  usado_rental_id uuid references public.rentals(id) on delete set null,
  usado_em timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists descontos_indicacao_indicado_uk on public.descontos_indicacao (client_id) where tipo = 'indicado';
create unique index if not exists descontos_indicacao_indicou_uk on public.descontos_indicacao (client_id, outro_client_id) where tipo = 'indicou';
create index if not exists descontos_indicacao_cliente_idx on public.descontos_indicacao (client_id, valido_ate);
comment on table public.descontos_indicacao is
  'Descontos do programa de indicação: indicou (quem indicou, nasce na primeira locação da indicada) e indicado (a indicada, nasce ao ser ligada). 10%, 90 dias, um por locação. Escrita só pelos gatilhos e por usar/desfazer_uso_desconto_indicacao.';
alter table public.descontos_indicacao enable row level security;
drop policy if exists "descontos_indicacao_select" on public.descontos_indicacao;
create policy "descontos_indicacao_select" on public.descontos_indicacao for select using (has_module_permission('clientes'));
grant select on public.descontos_indicacao to authenticated;
drop trigger if exists trg_somente_leitura on public.descontos_indicacao;
create trigger trg_somente_leitura before insert or update or delete on public.descontos_indicacao
  for each statement execute function public.bloquear_somente_leitura();

-- 3. Nome curto (Dra. Ana) para as mensagens do link.
create or replace function public.nome_curto_cliente(p_client_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select nullif(btrim(coalesce(c.treatment || ' ', '') ||
           coalesce(nullif(btrim(c.display_name), ''), initcap(split_part(lower(btrim(c.name)), ' ', 1)))), '')
    from clients c where c.id = p_client_id;
$$;
revoke execute on function public.nome_curto_cliente(uuid) from public, anon;
grant execute on function public.nome_curto_cliente(uuid) to authenticated, service_role;

-- 4. Gatilhos.
-- 4a. A indicada ganha 10% ao ser ligada a quem indicou (se ainda não alugou).
create or replace function public.indicacao_ao_ligar_cliente()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_test then return new; end if;
  if tg_op = 'UPDATE' and new.indicado_por is not distinct from old.indicado_por then return new; end if;
  if new.indicado_por is null then
    delete from descontos_indicacao where client_id = new.id and tipo = 'indicado' and usado_em is null;
    return new;
  end if;
  if exists (select 1 from descontos_indicacao where client_id = new.id and tipo = 'indicado') then
    update descontos_indicacao set outro_client_id = new.indicado_por
     where client_id = new.id and tipo = 'indicado' and usado_em is null;
    return new;
  end if;
  if exists (select 1 from rentals where client_id = new.id and status::text <> 'cancelada' and not is_test) then
    return new; -- já alugou antes: não é a primeira locação
  end if;
  insert into descontos_indicacao (client_id, tipo, outro_client_id, valido_ate)
  values (new.id, 'indicado', new.indicado_por, hoje_local() + 90)
  on conflict do nothing;
  insert into cliente_anotacoes (client_id, texto, origem)
  values (new.id, 'Ganhou 10% de desconto na primeira locação por indicação de '
    || coalesce(nome_curto_cliente(new.indicado_por), 'uma cliente') || ' (vale até '
    || to_char(hoje_local() + 90, 'DD/MM/YYYY') || ').', 'indicacao');
  return new;
end;
$$;
revoke execute on function public.indicacao_ao_ligar_cliente() from public, anon, authenticated;
drop trigger if exists trg_indicacao_ao_ligar_cliente on public.clients;
create trigger trg_indicacao_ao_ligar_cliente after insert or update of indicado_por on public.clients
  for each row execute function public.indicacao_ao_ligar_cliente();

-- 4b. Quem indicou ganha 10% quando a indicada faz a primeira locação de HIPRO.
create or replace function public.indicacao_ao_ligar_locacao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_indicador uuid;
  v_ate date := hoje_local() + 90;
  v_antes int;
  v_pct numeric(5,2);
begin
  if new.rental_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.rental_id is not distinct from old.rental_id then return new; end if;
  if coalesce(new.is_test, false) or coalesce(new.is_mentoria, false) then return new; end if;
  if new.event_type::text not in ('hipro_1', 'hipro_2') or new.status::text = 'cancelada' then return new; end if;
  select indicado_por into v_indicador from clients where id = new.client_id and not is_test;
  if v_indicador is null then return new; end if;
  -- Primeira locação: nenhuma outra locação de HIPRO dela que conte.
  if exists (
    select 1 from rentals r
     where r.client_id = new.client_id and r.id <> new.rental_id
       and r.status::text <> 'cancelada' and not r.is_test
       and not exists (select 1 from calendar_events ce where ce.rental_id = r.id and coalesce(ce.is_mentoria, false))
  ) then
    return new;
  end if;
  select count(*) into v_antes from descontos_indicacao where client_id = v_indicador and tipo = 'indicou';
  v_pct := case when v_antes >= 9 then 20 when v_antes >= 4 then 15 else 10 end;
  insert into descontos_indicacao (client_id, tipo, outro_client_id, percentual, valido_ate, origem_rental_id)
  values (v_indicador, 'indicou', new.client_id, v_pct, v_ate, new.rental_id)
  on conflict do nothing;
  if found then
    insert into cliente_anotacoes (client_id, texto, origem)
    values (v_indicador, 'Ganhou ' || v_pct::int || '% de desconto na próxima locação: ' || coalesce(nome_curto_cliente(new.client_id), 'a indicada')
      || ' fez a primeira locação (vale até ' || to_char(v_ate, 'DD/MM/YYYY') || ').'
      || case when v_antes = 4 then ' Chegou a 5 indicações: a partir de agora cada indicação vale 15%.'
              when v_antes = 9 then ' Chegou a 10 indicações: a partir de agora cada indicação vale 20%.' else '' end, 'indicacao');
  end if;
  return new;
end;
$$;
revoke execute on function public.indicacao_ao_ligar_locacao() from public, anon, authenticated;
drop trigger if exists trg_indicacao_ao_ligar_locacao on public.calendar_events;
create trigger trg_indicacao_ao_ligar_locacao after insert or update of rental_id on public.calendar_events
  for each row execute function public.indicacao_ao_ligar_locacao();

-- Nível de 15% e "Minhas indicações" (migration 2026-12-03-indicacao-nivel-e-portal.sql).
-- 2. Resumo das indicações de uma cliente (interna: só as duas abaixo chamam).
create or replace function public.indicacoes_resumo(p_cli uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_codigo text;
  v_letras text := 'abcdefghjkmnpqrstuvwxyz23456789';
  v_alugaram int;
  i int;
begin
  select codigo_indicacao into v_codigo from clients where id = p_cli;
  if not found then raise exception 'Cliente não encontrada.'; end if;
  if v_codigo is null then
    loop
      v_codigo := '';
      for i in 1..8 loop
        v_codigo := v_codigo || substr(v_letras, 1 + floor(random() * length(v_letras))::int, 1);
      end loop;
      exit when not exists (select 1 from clients where codigo_indicacao = v_codigo);
    end loop;
    update clients set codigo_indicacao = v_codigo where id = p_cli;
  end if;
  select count(*) into v_alugaram from descontos_indicacao where client_id = p_cli and tipo = 'indicou';
  return jsonb_build_object(
    'codigo', v_codigo,
    'alugaram', v_alugaram,
    'indicadas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'nome', coalesce(nome_curto_cliente(c.id), split_part(c.name, ' ', 1)),
               'desde', c.created_at::date,
               'alugou_em', coalesce((select r.event_date from rentals r where r.id = d.origem_rental_id),
                 (select min(r.event_date) from rentals r where r.client_id = c.id and not r.is_test and r.status::text <> 'cancelada' and r.event_date <= hoje_local())),
               'percentual', d.percentual)
             order by (d.id is null), c.created_at desc)
        from clients c
        left join descontos_indicacao d on d.client_id = p_cli and d.tipo = 'indicou' and d.outro_client_id = c.id
       where c.indicado_por = p_cli and not c.is_test), '[]'::jsonb),
    'descontos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id,
               'tipo', d.tipo,
               'percentual', d.percentual,
               'valido_ate', d.valido_ate,
               'usado_em', d.usado_em,
               'usado_na_locacao', (select r.event_date from rentals r where r.id = d.usado_rental_id),
               'outro', nome_curto_cliente(d.outro_client_id),
               'criado_em', d.created_at)
             order by d.created_at desc)
        from descontos_indicacao d
       where d.client_id = p_cli), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.indicacoes_resumo(uuid) from public, anon, authenticated;
grant execute on function public.indicacoes_resumo(uuid) to service_role;

-- 3. A cliente do portal vê só as dela (acesso em dia).
create or replace function public.minhas_indicacoes()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  return indicacoes_resumo(v_cli);
end;
$$;
revoke execute on function public.minhas_indicacoes() from public, anon;
grant execute on function public.minhas_indicacoes() to authenticated, service_role;

-- 4. O dono vê o mesmo de qualquer cliente (prévia em Recursos em teste e ficha).
create or replace function public.indicacoes_da_cliente(p_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  return indicacoes_resumo(p_client_id);
end;
$$;
revoke execute on function public.indicacoes_da_cliente(uuid) from public, anon;
grant execute on function public.indicacoes_da_cliente(uuid) to authenticated, service_role;

comment on column public.descontos_indicacao.percentual is
  'Percentual do desconto: indicada 10%; quem indicou 10% nas 4 primeiras indicadas que alugaram, 15% da 5ª à 9ª e 20% da 10ª em diante (03/12/2026).';


-- 4c. Locação cancelada: some o desconto que ela gerou (se não foi usado) e volta o que foi usado nela.
create or replace function public.indicacao_ao_cancelar_locacao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status::text = 'cancelada' and old.status::text is distinct from 'cancelada' then
    delete from descontos_indicacao where origem_rental_id = new.id and usado_em is null;
    update descontos_indicacao set usado_em = null, usado_rental_id = null where usado_rental_id = new.id;
  end if;
  return new;
end;
$$;
revoke execute on function public.indicacao_ao_cancelar_locacao() from public, anon, authenticated;
drop trigger if exists trg_indicacao_ao_cancelar_locacao on public.rentals;
create trigger trg_indicacao_ao_cancelar_locacao after update of status on public.rentals
  for each row execute function public.indicacao_ao_cancelar_locacao();

-- 5. Funções das telas.
create or replace function public.usar_desconto_indicacao(p_desconto_id uuid, p_rental_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  d descontos_indicacao%rowtype;
  v_client uuid;
begin
  if not (has_module_permission('agenda') or has_module_permission('financeiro')) then
    raise exception 'Sem permissão.';
  end if;
  select * into d from descontos_indicacao where id = p_desconto_id for update;
  if d.id is null then raise exception 'Desconto não encontrado.'; end if;
  if d.usado_em is not null then raise exception 'Este desconto já foi usado.'; end if;
  if d.valido_ate < hoje_local() then raise exception 'Este desconto venceu em %.', to_char(d.valido_ate, 'DD/MM/YYYY'); end if;
  select client_id into v_client from rentals where id = p_rental_id;
  if v_client is null then raise exception 'Locação não encontrada.'; end if;
  if v_client <> d.client_id then raise exception 'O desconto é de outra cliente.'; end if;
  update descontos_indicacao set usado_em = now(), usado_rental_id = p_rental_id where id = d.id;
  perform registrar_movimentacao('editado', 'cliente', d.client_id, 'Desconto de indicação de ' || d.percentual || '% usado na locação',
    jsonb_build_object('desconto_id', d.id, 'rental_id', p_rental_id));
end;
$$;
revoke execute on function public.usar_desconto_indicacao(uuid, uuid) from public, anon;
grant execute on function public.usar_desconto_indicacao(uuid, uuid) to authenticated, service_role;

create or replace function public.desfazer_uso_desconto_indicacao(p_desconto_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  d descontos_indicacao%rowtype;
begin
  if not has_module_permission('configuracoes') then raise exception 'Só o administrador desfaz o uso do desconto.'; end if;
  update descontos_indicacao set usado_em = null, usado_rental_id = null where id = p_desconto_id and usado_em is not null returning * into d;
  if d.id is null then raise exception 'Desconto não encontrado ou ainda não usado.'; end if;
  perform registrar_movimentacao('editado', 'cliente', d.client_id, 'Uso do desconto de indicação desfeito',
    jsonb_build_object('desconto_id', d.id));
end;
$$;
revoke execute on function public.desfazer_uso_desconto_indicacao(uuid) from public, anon;
grant execute on function public.desfazer_uso_desconto_indicacao(uuid) to authenticated, service_role;

-- Prorrogar voucher (03/12/2026): o dono estende o prazo à mão.
create or replace function public.prorrogar_desconto_indicacao(p_desconto_id uuid, p_dias int default 30)
returns date
language plpgsql
security definer
set search_path = public
as $$
declare
  d descontos_indicacao%rowtype;
  v_antes date;
begin
  if not has_module_permission('configuracoes') then raise exception 'Só o administrador prorroga o voucher.'; end if;
  if p_dias is null or p_dias < 1 or p_dias > 365 then raise exception 'Escolha de 1 a 365 dias.'; end if;
  select valido_ate into v_antes from descontos_indicacao where id = p_desconto_id and usado_em is null;
  if v_antes is null then raise exception 'Voucher não encontrado ou já usado.'; end if;
  update descontos_indicacao set valido_ate = greatest(valido_ate, hoje_local()) + p_dias
   where id = p_desconto_id returning * into d;
  insert into cliente_anotacoes (client_id, texto, origem)
  values (d.client_id, 'Voucher de indicação de ' || d.percentual::int || '% prorrogado: vale até ' || to_char(d.valido_ate, 'DD/MM/YYYY')
    || ' (antes ' || to_char(v_antes, 'DD/MM/YYYY') || ').', 'indicacao');
  perform registrar_movimentacao('editado', 'cliente', d.client_id, 'Voucher de indicação prorrogado',
    jsonb_build_object('desconto_id', d.id, 'antes', v_antes, 'depois', d.valido_ate, 'dias', p_dias));
  return d.valido_ate;
end;
$$;
revoke execute on function public.prorrogar_desconto_indicacao(uuid, int) from public, anon;
grant execute on function public.prorrogar_desconto_indicacao(uuid, int) to authenticated, service_role;

-- Código do link da cliente (cria na primeira vez).
create or replace function public.codigo_indicacao_cliente(p_client_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_codigo text;
  v_letras text := 'abcdefghjkmnpqrstuvwxyz23456789';
  i int;
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  select codigo_indicacao into v_codigo from clients where id = p_client_id;
  if not found then raise exception 'Cliente não encontrada.'; end if;
  if v_codigo is not null then return v_codigo; end if;
  loop
    v_codigo := '';
    for i in 1..8 loop
      v_codigo := v_codigo || substr(v_letras, 1 + floor(random() * length(v_letras))::int, 1);
    end loop;
    exit when not exists (select 1 from clients where codigo_indicacao = v_codigo);
  end loop;
  update clients set codigo_indicacao = v_codigo where id = p_client_id;
  return v_codigo;
end;
$$;
revoke execute on function public.codigo_indicacao_cliente(uuid) from public, anon;
grant execute on function public.codigo_indicacao_cliente(uuid) to authenticated, service_role;

-- O dono liga a indicação que ficou pendente (ou troca quem indicou).
create or replace function public.definir_indicacao(p_client_id uuid, p_indicador_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  if p_indicador_id is not null and p_indicador_id = p_client_id then raise exception 'A cliente não pode indicar a si mesma.'; end if;
  if p_indicador_id is not null and not exists (select 1 from clients where id = p_indicador_id) then
    raise exception 'Quem indicou não foi encontrado.';
  end if;
  update clients set indicado_por = p_indicador_id, indicacao_nome = null where id = p_client_id;
  if not found then raise exception 'Cliente não encontrada.'; end if;
  perform registrar_movimentacao('editado', 'cliente', p_client_id, descrever_registro('clients', p_client_id),
    jsonb_build_object('acao_detalhada', case when p_indicador_id is null then 'Indicação retirada'
      else 'Indicada por ' || coalesce(nome_curto_cliente(p_indicador_id), '') end));
end;
$$;
revoke execute on function public.definir_indicacao(uuid, uuid) from public, anon;
grant execute on function public.definir_indicacao(uuid, uuid) to authenticated, service_role;

create or replace function public.dispensar_indicacao_nome(p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  update clients set indicacao_nome = null where id = p_client_id;
end;
$$;
revoke execute on function public.dispensar_indicacao_nome(uuid) from public, anon;
grant execute on function public.dispensar_indicacao_nome(uuid) to authenticated, service_role;

-- 6. Link de indicação (só a Edge Function cadastro-cliente chama, como service_role).
create or replace function public.indicacao_abrir(p_codigo text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when c.id is null then jsonb_build_object('valido', false, 'motivo', 'Link de indicação inválido.')
              else jsonb_build_object('valido', true, 'indicador_nome', nome_curto_cliente(c.id)) end
    from (select 1) x
    left join clients c on c.codigo_indicacao = lower(btrim(p_codigo)) and not c.is_test;
$$;
revoke execute on function public.indicacao_abrir(text) from public, anon, authenticated;
grant execute on function public.indicacao_abrir(text) to service_role;

create or replace function public.indicacao_criar_convite(p_codigo text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_indicador uuid;
  v_token text;
begin
  select id into v_indicador from clients where codigo_indicacao = lower(btrim(p_codigo)) and not is_test;
  if v_indicador is null then raise exception 'Link de indicação inválido.'; end if;
  -- Freio contra robô: no máximo 100 links abertos por dia para a mesma cliente.
  if (select count(*) from convites_cadastro where indicador_id = v_indicador and created_at > now() - interval '1 day') >= 100 then
    raise exception 'Muitos acessos a este link hoje. Tente amanhã.';
  end if;
  insert into convites_cadastro (client_id, indicador_id, expira_em, criado_por)
  values (null, v_indicador, now() + interval '7 days', null)
  returning token into v_token;
  return v_token;
end;
$$;
revoke execute on function public.indicacao_criar_convite(text) from public, anon, authenticated;
grant execute on function public.indicacao_criar_convite(text) to service_role;

-- 7. Formulário: abre com o nome de quem indicou e o prazo; recebe amarrando a indicação.
-- Profissão da cliente (migration 2026-12-03-profissao-cliente.sql): colunas antes das funções que as leem.
alter table public.clients
  add column if not exists profissao text,
  add column if not exists especialidade text;
alter table public.clients drop constraint if exists clients_profissao_valida;
alter table public.clients add constraint clients_profissao_valida
  check (profissao is null or profissao in ('biomedica','dentista','medica','esteticista','fisioterapeuta','enfermeira','farmaceutica','dona_clinica','outra'));
alter table public.clients drop constraint if exists clients_especialidade_tamanho;
alter table public.clients add constraint clients_especialidade_tamanho
  check (especialidade is null or char_length(especialidade) <= 80);
comment on column public.clients.profissao is
  'Profissão da cliente (código: biomedica, dentista, medica, esteticista, fisioterapeuta, enfermeira, farmaceutica, dona_clinica, outra). Rótulos em lib/profissao.ts.';
comment on column public.clients.especialidade is
  'Especialidade ou formação (qualquer profissão; opcional) ou o nome da profissão quando profissao = outra. Até 80 caracteres.';

-- Endereços de atendimento (migration 2026-12-03-enderecos-atendimento.sql): antes das funções que os leem.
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
  if v_prof is not null and v_prof not in ('biomedica','dentista','medica','esteticista','fisioterapeuta','enfermeira','farmaceutica','dona_clinica','outra') then
    v_prof := null;
  end if;
  if v_prof is null then v_esp := null; end if;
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

-- 8. Indicações que já chegaram pelo formulário sem ficha ligada: guarda o nome
--    digitado para o dono ligar (só preenche a coluna nova, nada mais muda).
update clients c set indicacao_nome = left(btrim(cv.dados ->> 'indicado_por'), 120)
  from convites_cadastro cv
 where cv.resultado_client_id = c.id
   and cv.dados ->> 'como_conheceu' = 'indicacao'
   and coalesce(btrim(cv.dados ->> 'indicado_por'), '') <> ''
   and c.indicado_por is null
   and c.indicacao_nome is null;

-- ============================================================
-- 2026-11-05-seguranca-acesso.sql
-- ============================================================
-- Segurança do acesso (05/11/2026, CRÍTICO, pedido do dono).
--
-- Contexto: o banco já nega tudo a quem não tem perfil liberado (RLS por
-- has_module_permission em todas as tabelas, views com security_invoker,
-- funções de apagar com require_admin e Storage por permissão). A brecha era
-- da tela: login sem perfil via a casca da Harmonize. Isso foi corrigido no app
-- (lib/acesso.ts: sem perfil, desligado ou sem permissão vai para /sem-acesso).
--
-- Aqui:
--  1. contato_harmonize(): o WhatsApp da Harmonize (Configurações > Empresa),
--     para o botão "pedir acesso" do portal pausado e da tela sem acesso. Só
--     esse número sai; qualquer login pode ler.
--  2. Funções internas deixam de ser chamáveis de fora (só usadas dentro de
--     outras funções do banco).
-- Não altera nem apaga dado.

create or replace function public.contato_harmonize()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select nullif(regexp_replace(coalesce(preferencias -> 'empresa' ->> 'whatsapp', ''), '\D', '', 'g'), '')
    from settings where id = true;
$$;
revoke execute on function public.contato_harmonize() from public, anon;
grant execute on function public.contato_harmonize() to authenticated, service_role;

revoke execute on function public.nome_curto_cliente(uuid) from public, anon, authenticated;
grant execute on function public.nome_curto_cliente(uuid) to service_role;
revoke execute on function public.categoria_nome_reservado(scope_type, entry_type, text, uuid) from public, anon, authenticated;
grant execute on function public.categoria_nome_reservado(scope_type, entry_type, text, uuid) to service_role;
revoke execute on function public.valor_taxa_atual() from public, anon, authenticated;
grant execute on function public.valor_taxa_atual() to service_role;

-- 3. O formulário de cadastro não aceita e-mail de login da equipe (dono,
--    funcionário, visualização) nem o login de outra cliente. A função
--    cadastro-cliente chama isto antes de criar o login. Devolve o motivo da
--    recusa ou nulo quando pode.
create or replace function public.cadastro_email_recusado(p_token text, p_email text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user uuid;
  v_perfil profiles%rowtype;
  v_cliente uuid;
begin
  select id into v_user from auth.users where lower(email) = lower(btrim(p_email)) limit 1;
  if v_user is null then return null; end if;
  select * into v_perfil from profiles where id = v_user;
  if v_perfil.id is null then return null; end if; -- login de outro formulário, ainda sem acesso
  if v_perfil.cliente_id is null then
    return 'Este e-mail já é usado num acesso da equipe da Harmonize. Use outro e-mail.';
  end if;
  select client_id into v_cliente from convites_cadastro where token = p_token;
  if v_cliente is not null and v_cliente <> v_perfil.cliente_id then
    return 'Este e-mail já é o login de outra cliente. Use outro e-mail.';
  end if;
  return null;
end;
$$;
revoke execute on function public.cadastro_email_recusado(text, text) from public, anon, authenticated;
grant execute on function public.cadastro_email_recusado(text, text) to service_role;

-- Quem veio por indicação (indicado_por preenchido ou origem 'indicacao') ganha a
-- etiqueta "Indicação" e, se ainda é lead nas etapas iniciais, vai para Interesse
-- (stage 'qualificado'). Pedido do dono, 05/11/2026.

insert into public.tags (name, color, is_automatic)
values ('Indicação', '#E8789A', true)
on conflict (name) do nothing;

create or replace function public.indicacao_marcar_no_funil()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tag uuid;
begin
  if new.is_test then return new; end if;
  if new.indicado_por is null and coalesce(new.origem, '') <> 'indicacao' then return new; end if;
  if tg_op = 'UPDATE'
     and new.indicado_por is not distinct from old.indicado_por
     and new.origem is not distinct from old.origem then
    return new;
  end if;
  select id into v_tag from tags where name = 'Indicação';
  if v_tag is null then
    insert into tags (name, color, is_automatic) values ('Indicação', '#E8789A', true)
    on conflict (name) do nothing returning id into v_tag;
    if v_tag is null then select id into v_tag from tags where name = 'Indicação'; end if;
  end if;
  insert into client_tags (client_id, tag_id) values (new.id, v_tag) on conflict do nothing;
  if not coalesce(new.is_client, false) and new.stage in ('lead', 'contato', 'nutricao', 'em_contato') then
    update clients set stage = 'qualificado' where id = new.id;
  end if;
  return new;
end;
$$;
revoke execute on function public.indicacao_marcar_no_funil() from public, anon, authenticated;
drop trigger if exists trg_indicacao_marcar_no_funil on public.clients;
create trigger trg_indicacao_marcar_no_funil after insert or update of indicado_por, origem on public.clients
  for each row execute function public.indicacao_marcar_no_funil();

-- Quem já veio por indicação antes deste SQL: etiqueta para todos e Interesse para lead
-- nas etapas iniciais (prévia de 06/11/2026: 5 com etiqueta, 2 leads mudam de etapa).
insert into client_tags (client_id, tag_id)
select c.id, t.id from clients c cross join tags t
 where t.name = 'Indicação' and not c.is_test
   and (c.indicado_por is not null or c.origem = 'indicacao')
on conflict do nothing;
update clients set stage = 'qualificado'
 where not is_test and not coalesce(is_client, false)
   and stage in ('lead', 'contato', 'nutricao', 'em_contato')
   and (indicado_por is not null or origem = 'indicacao');

-- Histórico das notificações enviadas ao celular (pedido do dono, 05/11/2026).
-- Quem grava são as Edge Functions (alertas e cadastro-cliente, com service_role);
-- o app só lê e marca como lida. Guarda 90 dias.

create table if not exists public.notificacoes (
  id uuid primary key default gen_random_uuid(),
  tipo text not null default 'aviso',
  titulo text not null,
  texto text,
  url text,
  criada_em timestamptz not null default now(),
  lida_em timestamptz
);
create index if not exists notificacoes_criada_em_idx on public.notificacoes (criada_em desc);

alter table public.notificacoes enable row level security;
drop policy if exists "notificacoes_select" on public.notificacoes;
create policy "notificacoes_select" on public.notificacoes for select using (has_module_permission('dashboard'));
revoke all on public.notificacoes from anon;
grant select on public.notificacoes to authenticated;
grant all on public.notificacoes to service_role;

drop trigger if exists trg_somente_leitura on public.notificacoes;
create trigger trg_somente_leitura before insert or update or delete on public.notificacoes
  for each statement execute function public.bloquear_somente_leitura();

-- Limpeza: depois de cada gravação, some o que tem mais de 90 dias.
create or replace function public.notificacoes_limpar_antigas()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from notificacoes where criada_em < now() - interval '90 days';
  return null;
end;
$$;
revoke execute on function public.notificacoes_limpar_antigas() from public, anon, authenticated;
drop trigger if exists trg_notificacoes_limpar on public.notificacoes;
create trigger trg_notificacoes_limpar after insert on public.notificacoes
  for each statement execute function public.notificacoes_limpar_antigas();

-- Marca uma notificação (ou todas, sem id) como lida.
create or replace function public.marcar_notificacoes_lidas(p_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  if not has_module_permission('dashboard') then
    raise exception 'Sem permissão.';
  end if;
  update notificacoes set lida_em = now()
   where lida_em is null and (p_id is null or id = p_id);
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.marcar_notificacoes_lidas(uuid) from public, anon;
grant execute on function public.marcar_notificacoes_lidas(uuid) to authenticated, service_role;

-- Tabela de preço antiga por cliente (pedido do dono, 07/11/2026): quem tem a
-- marca abre a calculadora, a edição da locação e o contrato pela tabela antiga
-- (aluguel R$ 497 + R$ 0,12/0,10/0,08 por disparo, mínimo 15.000). Só uma
-- coluna nova; nenhum dado existente muda.
alter table public.clients add column if not exists tabela_antiga boolean not null default false;
comment on column public.clients.tabela_antiga is
  'Cliente ainda na tabela de preço antiga (aluguel R$ 497 + disparo). A calculadora abre nela, com opção de trocar na locação.';

-- Correção (09/11/2026): a migration 2026-11-05-seguranca-acesso.sql tirou de
-- authenticated o direito de executar valor_taxa_atual(), mas a view
-- clientes_taxas (security_invoker) chama essa função. Resultado: a leitura da
-- view voltava 403 e Funil, Clientes e Relatórios mostravam "Não consegui
-- carregar esta tela". A função só devolve o valor da taxa de reserva de
-- Configurações; quem não está logado (anon) continua sem acesso.
grant execute on function public.valor_taxa_atual() to authenticated;

-- Cidades onde a cliente também atende (pedido do dono, 10/11/2026). A cidade
-- principal continua em clients.city; as outras ficam aqui, uma por item, e
-- servem para escolher a cidade nas Melhores datas e no Encaixe. Só uma coluna
-- nova; nenhum dado existente muda.
alter table public.clients add column if not exists cidades_extras text[] not null default '{}';
comment on column public.clients.cidades_extras is
  'Outras cidades onde a cliente atende, além de city. Melhores datas deixa escolher entre elas; o Encaixe usa a mais perto.';

-- Correção 14/11/2026: nome curto sem tomar o título (Dr./Dra.) como nome.
create or replace function public.nome_curto_cliente(p_client_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  with base as (
    select nullif(btrim(c.treatment), '') as trat,
           nullif(btrim(c.display_name), '') as exib,
           btrim(coalesce(c.name, '')) as nome
      from clients c where c.id = p_client_id
  ), partes as (
    select trat, exib, nome,
           (regexp_match(nome, '^(dr|dra|doutor|doutora)\.?(\s+|$)', 'i'))[1] as titulo,
           regexp_replace(nome, '^(dr|dra|doutora|doutor)\.?(\s+|$)', '', 'i') as resto
      from base
  ), prim as (
    select trat, titulo,
           coalesce(
             (regexp_match(regexp_replace(coalesce(exib, ''), '^(dr|dra|doutora|doutor)\.?\s+', '', 'i'), '^[^\s().,\-0-9]+'))[1],
             (regexp_match(resto, '^[^\s().,\-0-9]+'))[1]
           ) as pn
      from partes
  )
  select nullif(btrim(
           coalesce(coalesce(trat, case lower(titulo) when 'dr' then 'Dr.' when 'doutor' then 'Dr.'
                                                      when 'dra' then 'Dra.' when 'doutora' then 'Dra.' end) || ' ', '')
           || initcap(lower(pn))), '')
    from prim
   where pn is not null;
$$;
revoke execute on function public.nome_curto_cliente(uuid) from public, anon, authenticated;
grant execute on function public.nome_curto_cliente(uuid) to service_role;

-- Nome de exibição padrão (17/11/2026): primeiro nome do campo Nome quando vazio.
create or replace function public.primeiro_nome_exibicao(p_nome text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(initcap(lower(
           (regexp_match(regexp_replace(btrim(coalesce(p_nome, '')), '^(dr|dra|doutora|doutor)\.?(\s+|$)', '', 'i'), '^[^\s().,\-0-9]+'))[1]
         )), '');
$$;
revoke execute on function public.primeiro_nome_exibicao(text) from public, anon;
grant execute on function public.primeiro_nome_exibicao(text) to authenticated, service_role;

create or replace function public.clients_preencher_nome_exibicao()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if nullif(btrim(coalesce(new.display_name, '')), '') is null then
    new.display_name := public.primeiro_nome_exibicao(new.name);
  end if;
  return new;
end;
$$;
revoke execute on function public.clients_preencher_nome_exibicao() from public, anon, authenticated;

drop trigger if exists trg_clients_nome_exibicao on public.clients;
create trigger trg_clients_nome_exibicao
  before insert or update of name, display_name on public.clients
  for each row execute function public.clients_preencher_nome_exibicao();

-- ============================================================
-- 2026-11-21-assinatura-no-portal.sql
-- ============================================================
-- Assinatura da sessão também no portal da cliente (21/11/2026, pedido do dono).
--
-- Até aqui só o dono colhia assinaturas (pode_assinar_sessao). Agora a cliente
-- do portal, com o acesso em dia (cliente_do_usuario), colhe, vê e apaga as
-- assinaturas dos planejamentos DELA. O resto não muda: o acesso de visualização
-- continua sem nada, a triagem e o termo seguem obrigatórios na do paciente e a
-- profissional precisa ser da clínica do planejamento.

-- 1. Pode mexer nas assinaturas DESTE planejamento?
create or replace function public.pode_assinar_planejamento(p_planejamento_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.pode_assinar_sessao()
      or exists (
        select 1 from planejamentos p
         where p.id = p_planejamento_id
           and p.client_id is not null
           and p.client_id = public.cliente_do_usuario()
      );
$$;
revoke execute on function public.pode_assinar_planejamento(uuid) from public, anon;
grant execute on function public.pode_assinar_planejamento(uuid) to authenticated, service_role;

-- 2. A tela pergunta se mostra as assinaturas: dono, ou cliente do portal em dia.
create or replace function public.pode_colher_assinaturas()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.pode_assinar_sessao() or public.cliente_do_usuario() is not null;
$$;
revoke execute on function public.pode_colher_assinaturas() from public, anon;
grant execute on function public.pode_colher_assinaturas() to authenticated, service_role;

-- 3. Planejamento pelo caminho do arquivo (s/<planejamento>/<sessao>/<papel>-<id>.png); nulo se não for desse jeito.
create or replace function public.planejamento_do_caminho_assinatura(p_nome text)
returns uuid
language plpgsql
immutable
set search_path = public
as $$
begin
  if split_part(coalesce(p_nome, ''), '/', 1) <> 's' then return null; end if;
  return split_part(p_nome, '/', 2)::uuid;
exception when others then
  return null;
end;
$$;
revoke execute on function public.planejamento_do_caminho_assinatura(text) from public, anon;
grant execute on function public.planejamento_do_caminho_assinatura(text) to authenticated, service_role;

-- 4. Leitura das assinaturas: o dono vê todas; a cliente, as dos planejamentos dela.
drop policy if exists "assinaturas_sessao_select" on public.assinaturas_sessao;
create policy "assinaturas_sessao_select" on public.assinaturas_sessao for select
  using (public.pode_assinar_planejamento(planejamento_id));

-- 5. Gravar e apagar: a mesma regra.
create or replace function public.registrar_assinatura_sessao(
  p_planejamento_id uuid,
  p_sessao int,
  p_papel text,
  p_nome text,
  p_profissional_id uuid,
  p_registro text,
  p_imagem text,
  p_conteudo_hash text,
  p_resumo jsonb,
  p_aparelho text default null,
  p_triagem jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plano planejamentos%rowtype;
  v_prof profissionais%rowtype;
  v_nome text := nullif(btrim(regexp_replace(coalesce(p_nome, ''), '\s+', ' ', 'g')), '');
  v_registro text := nullif(btrim(regexp_replace(coalesce(p_registro, ''), '\s+', ' ', 'g')), '');
  v_prof_id uuid;
  v_max int;
  v_prefixo text;
  v_anterior text;
  v_id uuid;
  v_triagem jsonb;
begin
  -- O dono, ou a cliente do portal (acesso em dia) nos planejamentos dela.
  if not pode_assinar_planejamento(p_planejamento_id) then
    raise exception 'Sem permissão para colher assinaturas.';
  end if;
  select * into v_plano from planejamentos where id = p_planejamento_id;
  if v_plano.id is null then raise exception 'Planejamento não encontrado.'; end if;
  if p_papel is null or p_papel not in ('paciente', 'profissional') then
    raise exception 'Papel inválido.';
  end if;
  begin
    v_max := greatest(coalesce(nullif(v_plano.estado ->> 'sessoesTotal', '')::int, 1),
                      coalesce(nullif(v_plano.estado ->> 'sessaoAtual', '')::int, 1), 1);
  exception when others then v_max := 1;
  end;
  if p_sessao is null or p_sessao < 1 or p_sessao > least(v_max, 50) then
    raise exception 'Sessão inválida.';
  end if;
  if v_nome is null then raise exception 'Escreva o nome de quem assina.'; end if;
  if length(v_nome) > 120 then raise exception 'Nome grande demais.'; end if;
  if length(coalesce(v_registro, '')) > 60 then raise exception 'Registro grande demais.'; end if;
  v_prefixo := 's/' || p_planejamento_id::text || '/' || p_sessao::text || '/' || p_papel || '-';
  if p_imagem is null or left(p_imagem, length(v_prefixo)) <> v_prefixo or right(p_imagem, 4) <> '.png' then
    raise exception 'Caminho da assinatura inválido.';
  end if;
  if p_conteudo_hash is null or p_conteudo_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Conferência do conteúdo inválida.';
  end if;
  if p_resumo is null or jsonb_typeof(p_resumo) <> 'object' or pg_column_size(p_resumo) > 200000 then
    raise exception 'Resumo da sessão inválido.';
  end if;

  if p_papel = 'profissional' and p_profissional_id is not null then
    select * into v_prof from profissionais where id = p_profissional_id;
    if v_prof.id is null or v_prof.client_id is distinct from v_plano.client_id then
      raise exception 'Esta profissional não é da clínica deste planejamento.';
    end if;
    v_prof_id := v_prof.id;
    v_registro := coalesce(v_registro, v_prof.registro);
  end if;
  if p_papel = 'paciente' then v_registro := null; end if;

  -- Triagem de contraindicações e termo de consentimento: só na assinatura
  -- do paciente. Absoluta marcada exige a confirmação da profissional.
  if p_papel = 'paciente' and p_triagem is not null then
    if jsonb_typeof(p_triagem) <> 'object' or pg_column_size(p_triagem) > 50000 then
      raise exception 'Triagem inválida.';
    end if;
    v_triagem := p_triagem;
    if jsonb_typeof(v_triagem -> 'absolutas') = 'array' and jsonb_array_length(v_triagem -> 'absolutas') > 0
       and coalesce(v_triagem ->> 'absolutaConfirmada', 'false') <> 'true' then
      raise exception 'Contraindicação absoluta marcada: falta a confirmação da profissional.';
    end if;
    if coalesce(v_triagem #>> '{termo,aceito}', 'false') <> 'true' then
      raise exception 'Falta o paciente concordar com o termo de consentimento.';
    end if;
  end if;

  delete from assinaturas_sessao
   where planejamento_id = p_planejamento_id and sessao = p_sessao and papel = p_papel
   returning imagem into v_anterior;

  insert into assinaturas_sessao (planejamento_id, sessao, papel, nome, profissional_id, registro,
                                  imagem, conteudo_hash, resumo, aparelho, triagem)
  values (p_planejamento_id, p_sessao, p_papel, v_nome, v_prof_id, v_registro,
          p_imagem, p_conteudo_hash, p_resumo, nullif(left(btrim(coalesce(p_aparelho, '')), 300), ''), v_triagem)
  returning id into v_id;

  perform registrar_movimentacao('criado', 'assinatura_sessao', v_id,
    case when p_papel = 'paciente' then 'Assinatura do paciente ' else 'Assinatura da profissional ' end
      || v_nome || ' na Sessão ' || p_sessao
      || coalesce(' de ' || nullif(v_plano.paciente, ''), '')
      || case when v_anterior is not null then ' (substituiu a anterior)' else '' end
      || case when cliente_do_usuario() is not null then ' (pela cliente)' else '' end,
    jsonb_build_object('planejamento_id', p_planejamento_id, 'sessao', p_sessao, 'papel', p_papel,
                       'conteudo_hash', p_conteudo_hash, 'profissional_id', v_prof_id,
                       'triagem', v_triagem ->> 'situacao', 'termo_versao', v_triagem #>> '{termo,versao}'));
  return jsonb_build_object('id', v_id, 'anterior', v_anterior);
end;
$$;
revoke execute on function public.registrar_assinatura_sessao(uuid, int, text, text, uuid, text, text, text, jsonb, text, jsonb) from public, anon;
grant execute on function public.registrar_assinatura_sessao(uuid, int, text, text, uuid, text, text, text, jsonb, text, jsonb) to authenticated, service_role;

create or replace function public.excluir_assinatura_sessao(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a assinaturas_sessao%rowtype;
begin
  select * into a from assinaturas_sessao where id = p_id;
  if a.id is null or not pode_assinar_planejamento(a.planejamento_id) then
    raise exception 'Sem permissão para apagar assinaturas.';
  end if;
  delete from assinaturas_sessao where id = p_id;
  perform registrar_movimentacao('excluido', 'assinatura_sessao', a.id,
    case when a.papel = 'paciente' then 'Assinatura do paciente ' else 'Assinatura da profissional ' end
      || a.nome || ' na Sessão ' || a.sessao || ' apagada',
    jsonb_build_object('planejamento_id', a.planejamento_id, 'sessao', a.sessao, 'papel', a.papel));
  return jsonb_build_object('caminho', a.imagem);
end;
$$;
revoke execute on function public.excluir_assinatura_sessao(uuid) from public, anon;
grant execute on function public.excluir_assinatura_sessao(uuid) to authenticated, service_role;

-- 6. Pasta "assinaturas" do Storage: a mesma regra, pelo planejamento no caminho do arquivo.
do $assinaturas$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sem Storage do Supabase: políticas da pasta das assinaturas não mudaram.';
    return;
  end if;
  drop policy if exists "assinaturas_ler" on storage.objects;
  drop policy if exists "assinaturas_enviar" on storage.objects;
  drop policy if exists "assinaturas_apagar" on storage.objects;
  create policy "assinaturas_ler" on storage.objects for select to authenticated
    using (bucket_id = 'assinaturas' and public.pode_assinar_planejamento(public.planejamento_do_caminho_assinatura(name)));
  create policy "assinaturas_enviar" on storage.objects for insert to authenticated
    with check (bucket_id = 'assinaturas' and public.pode_assinar_planejamento(public.planejamento_do_caminho_assinatura(name)));
  create policy "assinaturas_apagar" on storage.objects for delete to authenticated
    using (bucket_id = 'assinaturas' and public.pode_assinar_planejamento(public.planejamento_do_caminho_assinatura(name)));
end
$assinaturas$;

-- Recursos em teste (23/11/2026, pedido do dono): recurso novo para as clientes
-- do portal só aparece depois que o dono libera em Configurações > Recursos em teste.
-- A lista fica em settings.preferencias.recursos.liberados (o dono grava como
-- qualquer preferência). Login de cliente não lê a tabela settings, então o portal
-- pergunta por esta função, que devolve só a lista de ids liberados.

create or replace function public.recursos_liberados()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select array_agg(x)
       from settings s,
            jsonb_array_elements_text(
              case when jsonb_typeof(s.preferencias -> 'recursos' -> 'liberados') = 'array'
                   then s.preferencias -> 'recursos' -> 'liberados' else '[]'::jsonb end
            ) as x
      where s.id),
    '{}'::text[]);
$$;
revoke execute on function public.recursos_liberados() from public, anon;
grant execute on function public.recursos_liberados() to authenticated, service_role;

-- Trocar o HIPRO de um agendamento (26/11/2026, pedido do dono): na Agenda,
-- passar uma reserva ou locação do HIPRO 1 para o HIPRO 2 (e vice-versa).
-- Caso do dono: a cliente precisa do mesmo HIPRO nos dias 15 e 16, mas no
-- dia 16 ele está com outra pessoa; troca-se o HIPRO dessa outra pessoa, e
-- se o outro HIPRO também estiver ocupado naquele dia, os dois atendimentos
-- trocam de aparelho entre si (p_trocar_com).
-- Muda o tipo e o equipamento do evento juntos (o gatilho
-- validar_equipamento_coerente exige que batam) e, se já virou locação, o
-- equipamento da locação também. Recusa se o destino estiver ocupado por
-- outro atendimento, se cair num bloqueio (gatilho do bloqueio) ou
-- manutenção (gatilho do equipamento), e se a contagem de disparos já
-- começou (a ponteira registrada é a montada no HIPRO atual).

-- Confere um atendimento antes da troca (interna).
create or replace function public.conferir_troca_hipro(p_event_id uuid)
returns calendar_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ev calendar_events%rowtype;
begin
  select * into v_ev from calendar_events where id = p_event_id for update;
  if not found then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_ev.event_type not in ('hipro_1', 'hipro_2') then
    raise exception 'Só reservas de HIPRO podem trocar de aparelho.';
  end if;
  if v_ev.status = 'cancelada' then
    raise exception 'Este agendamento está cancelado.';
  end if;
  if v_ev.contagem_inicial is not null
     or exists (select 1 from reserva_contagens where calendar_event_id = p_event_id) then
    raise exception 'A contagem de disparos de % já começou no HIPRO atual. Desfaça a contagem antes de trocar o aparelho.', v_ev.title;
  end if;
  return v_ev;
end;
$$;
revoke execute on function public.conferir_troca_hipro(uuid) from public, anon, authenticated;
grant execute on function public.conferir_troca_hipro(uuid) to service_role;

-- Primeiro atendimento que ocupa o equipamento no período, fora os ignorados (interna).
create or replace function public.ocupante_hipro(p_equip uuid, p_de date, p_ate date, p_is_test boolean, p_ignorar uuid[])
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(c.name, ev.title) || ' (' || to_char(ev.date_start, 'DD/MM') ||
         case when ev.date_end > ev.date_start then ' a ' || to_char(ev.date_end, 'DD/MM') else '' end || ')'
    from calendar_events ev
    left join clients c on c.id = ev.client_id
   where ev.equipment_id = p_equip
     and ev.status <> 'cancelada'
     and ev.is_test = p_is_test
     and not (ev.id = any (p_ignorar))
     and daterange(ev.date_start, ev.date_end, '[]') && daterange(p_de, p_ate, '[]')
   order by ev.date_start
   limit 1;
$$;
revoke execute on function public.ocupante_hipro(uuid, date, date, boolean, uuid[]) from public, anon, authenticated;
grant execute on function public.ocupante_hipro(uuid, date, date, boolean, uuid[]) to service_role;

drop function if exists public.trocar_hipro_agendamento(uuid);
create or replace function public.trocar_hipro_agendamento(p_event_id uuid, p_trocar_com uuid default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_a calendar_events%rowtype;
  v_b calendar_events%rowtype;
  v_tipo_a calendar_event_type;
  v_tipo_b calendar_event_type;
  v_equip_a uuid;
  v_equip_b uuid;
  v_ocupante text;
  v_rot_a text;
  v_rot_b text;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para mudar o agendamento.';
  end if;

  v_a := conferir_troca_hipro(p_event_id);
  v_tipo_a := v_a.event_type;
  v_tipo_b := case when v_tipo_a = 'hipro_1' then 'hipro_2' else 'hipro_1' end;
  v_rot_a := case when v_tipo_a = 'hipro_1' then 'HIPRO 1' else 'HIPRO 2' end;
  v_rot_b := case when v_tipo_b = 'hipro_1' then 'HIPRO 1' else 'HIPRO 2' end;
  v_equip_a := v_a.equipment_id;
  select id into v_equip_b from equipments where code::text = v_tipo_b::text;
  if v_equip_b is null then
    raise exception 'O % não está cadastrado.', v_rot_b;
  end if;

  if p_trocar_com is null then
    -- Troca simples: o outro HIPRO precisa estar livre no período.
    v_ocupante := ocupante_hipro(v_equip_b, v_a.date_start, v_a.date_end, v_a.is_test, array[p_event_id]);
    if v_ocupante is not null then
      raise exception 'O % já está com % nesse período.', v_rot_b, v_ocupante;
    end if;
    if v_a.rental_id is not null then
      update rentals set equipment_id = v_equip_b where id = v_a.rental_id;
    end if;
    update calendar_events set event_type = v_tipo_b, equipment_id = v_equip_b where id = p_event_id;
    perform registrar_movimentacao('editado', 'calendar_events', p_event_id,
      descrever_registro('calendar_events', p_event_id),
      jsonb_build_object('acao_detalhada', 'HIPRO trocado', 'de', v_rot_a, 'para', v_rot_b));
    return v_tipo_b::text;
  end if;

  -- Troca entre dois atendimentos: A vai para o HIPRO de B e B para o de A.
  if p_trocar_com = p_event_id then
    raise exception 'Escolha outro atendimento para trocar.';
  end if;
  v_b := conferir_troca_hipro(p_trocar_com);
  if v_b.event_type <> v_tipo_b then
    raise exception 'Os dois atendimentos já estão no mesmo HIPRO.';
  end if;
  if v_b.is_test <> v_a.is_test then
    raise exception 'Não dá para trocar um atendimento de teste com um de verdade.';
  end if;
  v_ocupante := ocupante_hipro(v_equip_b, v_a.date_start, v_a.date_end, v_a.is_test, array[p_event_id, p_trocar_com]);
  if v_ocupante is not null then
    raise exception 'O % também está com % nesse período.', v_rot_b, v_ocupante;
  end if;
  v_ocupante := ocupante_hipro(v_equip_a, v_b.date_start, v_b.date_end, v_b.is_test, array[p_event_id, p_trocar_com]);
  if v_ocupante is not null then
    raise exception 'O % também está com % no período do outro atendimento.', v_rot_a, v_ocupante;
  end if;

  -- A trava de dupla reserva não é adiável: A sai da frente marcado como
  -- teste por um instante (a trava separa teste de real), B muda, A muda e
  -- volta ao normal, tudo na mesma transação.
  update calendar_events set is_test = not v_a.is_test where id = p_event_id;
  update calendar_events set event_type = v_tipo_b, equipment_id = v_equip_b where id = p_event_id;
  update calendar_events set event_type = v_tipo_a, equipment_id = v_equip_a where id = p_trocar_com;
  update calendar_events set is_test = v_a.is_test where id = p_event_id;
  if v_a.rental_id is not null then
    update rentals set equipment_id = v_equip_b where id = v_a.rental_id;
  end if;
  if v_b.rental_id is not null then
    update rentals set equipment_id = v_equip_a where id = v_b.rental_id;
  end if;

  perform registrar_movimentacao('editado', 'calendar_events', p_event_id,
    descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('acao_detalhada', 'HIPRO trocado', 'de', v_rot_a, 'para', v_rot_b, 'trocado_com', p_trocar_com));
  perform registrar_movimentacao('editado', 'calendar_events', p_trocar_com,
    descrever_registro('calendar_events', p_trocar_com),
    jsonb_build_object('acao_detalhada', 'HIPRO trocado', 'de', v_rot_b, 'para', v_rot_a, 'trocado_com', p_event_id));
  return v_tipo_b::text;
exception
  when exclusion_violation then
    raise exception 'O HIPRO de destino já está reservado nesse período.';
end;
$$;
revoke execute on function public.trocar_hipro_agendamento(uuid, uuid) from public, anon;
grant execute on function public.trocar_hipro_agendamento(uuid, uuid) to authenticated, service_role;

-- Desconto de parceiro (28/11/2026, pedido do dono): cada cliente parceira pode
-- ter um percentual de desconto que a calculadora aplica sozinho como
-- "Cupom PARCEIRO (N%)". Vazio = só parceira (sem desconto), como antes.
alter table public.clients
  add column if not exists desconto_parceiro numeric(5,2);
alter table public.clients
  drop constraint if exists clients_desconto_parceiro_faixa;
alter table public.clients
  add constraint clients_desconto_parceiro_faixa
  check (desconto_parceiro is null or (desconto_parceiro > 0 and desconto_parceiro <= 100));
comment on column public.clients.desconto_parceiro is
  'Percentual de desconto de parceiro (0 a 100), aplicado sozinho na calculadora como "Cupom PARCEIRO". Nulo = sem desconto.';

-- ============================================================
-- migrations/2026-11-29-triagem-por-link.sql
-- ============================================================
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

-- ============================================================
-- migrations/2026-11-30-triagem-link-cadastro.sql
-- ============================================================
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

-- Registro da conversa (migration 2026-12-03-registro-conversa.sql).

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

-- Profissão da cliente (migration 2026-12-03-profissao-cliente.sql)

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
    when t like '%dono%' or t like '%dona %' or t like 'dona' or t like '%propriet%' or t like '%empresar%' or t like '%gestor%' then 'dona_clinica'
    else 'outra' end
  from (select lower(btrim(translate(coalesce(p_texto, ''),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
    'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'))) as t) x;
$$;
revoke execute on function public.profissao_do_texto(text) from public, anon;
grant execute on function public.profissao_do_texto(text) to authenticated, service_role;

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
  if v_prof is null or v_prof not in ('biomedica','dentista','medica','esteticista','fisioterapeuta','enfermeira','farmaceutica','dona_clinica','outra') then
    raise exception 'Escolha a sua profissão.';
  end if;

  if v_prof = 'outra' and v_esp is null then raise exception 'Escreva qual é a sua profissão.'; end if;
  select jsonb_build_object('profissao', profissao, 'especialidade', especialidade) into v_antes from clients where id = v_client;
  update clients set profissao = v_prof, especialidade = v_esp where id = v_client;
  perform registrar_movimentacao('editado', 'cliente', v_client, 'Profissão atualizada pela cliente (portal)',
    jsonb_build_object('antes', v_antes, 'depois', jsonb_build_object('profissao', v_prof, 'especialidade', v_esp)));
end;
$$;
revoke execute on function public.atualizar_meu_cadastro(text, text) from public, anon;
grant execute on function public.atualizar_meu_cadastro(text, text) to authenticated, service_role;


-- Conferir extrato e caixinhas (migration 2026-12-04-conferir-extrato.sql).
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

-- ============================================================
-- 2026-12-05-pedidos-de-data-portal.sql
-- ============================================================
-- Pedidos de data pelo portal (05/12/2026, pedido do dono).
-- A cliente do portal marca as datas em que quer alugar ("Quero alugar"),
-- o dono recebe o aviso no celular, vê se cada data está livre e responde
-- no WhatsApp (confirmando ou oferecendo outras datas). Cada pedido vira
-- também uma anotação da cliente (origem 'portal'), que o Encaixe lê: se a
-- data ficar livre depois (desistência), ela aparece primeiro.
-- A agenda continua sem ser pública: a cliente não vê se a data está livre.

-- 1. Tabela.
create table if not exists public.pedidos_data (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  datas date[] not null check (cardinality(datas) between 1 and 6),
  observacao text check (observacao is null or length(observacao) <= 300),
  status text not null default 'aberto' check (status in ('aberto', 'respondido', 'cancelado')),
  resposta text check (resposta is null or resposta in ('disponivel', 'outras_datas', 'sem_vaga')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  avisado_em timestamptz,
  respondido_em timestamptz,
  respondido_por uuid references auth.users(id) on delete set null
);
comment on table public.pedidos_data is
  'Pedidos de data feitos pela cliente no portal (Quero alugar). Escrita só por pedir_datas, cancelar_pedido_data e responder_pedido_data; avisado_em pela função cadastro-cliente (aviso no celular).';
create index if not exists pedidos_data_client_idx on public.pedidos_data (client_id, created_at desc);
create index if not exists pedidos_data_abertos_idx on public.pedidos_data (created_at) where status = 'aberto';

alter table public.pedidos_data enable row level security;
drop policy if exists pedidos_data_select on public.pedidos_data;
create policy pedidos_data_select on public.pedidos_data for select to authenticated
  using (has_module_permission('clientes') or client_id = cliente_do_usuario());
grant select on public.pedidos_data to authenticated;

drop trigger if exists trg_somente_leitura on public.pedidos_data;
create trigger trg_somente_leitura before insert or update or delete on public.pedidos_data
  for each statement execute function public.bloquear_somente_leitura();

-- 2. Anotação de origem 'portal'.
alter table public.cliente_anotacoes drop constraint if exists cliente_anotacoes_origem_check;
alter table public.cliente_anotacoes add constraint cliente_anotacoes_origem_check
  check (origem in ('digitada', 'voz', 'assistente', 'campanha', 'formulario', 'indicacao', 'conversa', 'portal'));

-- 3. A cliente pede as datas.
create or replace function public.pedir_datas(p_datas date[], p_observacao text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_hoje date := hoje_local();
  v_datas date[];
  v_obs text := nullif(trim(coalesce(p_observacao, '')), '');
  v_nome text;
  v_id uuid;
  v_texto text;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  select array_agg(distinct d order by d) into v_datas from unnest(coalesce(p_datas, '{}'::date[])) d;
  if v_datas is null or cardinality(v_datas) = 0 then raise exception 'Escolha pelo menos uma data.'; end if;
  if cardinality(v_datas) > 6 then raise exception 'Escolha no máximo 6 datas por pedido.'; end if;
  if exists (select 1 from unnest(v_datas) d where d <= v_hoje or d > (v_hoje + interval '6 months')::date or extract(dow from d) = 0) then
    raise exception 'Escolha datas a partir de amanhã, nos próximos 6 meses, fora domingo.';
  end if;
  if v_obs is not null and length(v_obs) > 300 then raise exception 'Observação longa demais (máximo 300 caracteres).'; end if;
  if (select count(*) from pedidos_data where client_id = v_cli and created_at > now() - interval '1 day') >= 5 then
    raise exception 'Você já mandou 5 pedidos hoje. A Harmonize vai responder pelo WhatsApp.';
  end if;

  insert into pedidos_data (client_id, datas, observacao, created_by)
  values (v_cli, v_datas, v_obs, auth.uid())
  returning id into v_id;

  v_texto := 'Pediu pelo portal as datas: '
    || (select string_agg(to_char(d, 'DD/MM/YYYY'), ', ' order by d) from unnest(v_datas) d)
    || '. Interesse em alugar.'
    || coalesce(' Observação: ' || v_obs, '');
  insert into cliente_anotacoes (client_id, texto, origem, created_by)
  values (v_cli, v_texto, 'portal', auth.uid());

  select name into v_nome from clients where id = v_cli;
  perform registrar_movimentacao('criado', 'cliente', v_cli,
    'Pedido de data pelo portal (' || coalesce(v_nome, 'cliente') || '): '
      || (select string_agg(to_char(d, 'DD/MM'), ', ' order by d) from unnest(v_datas) d),
    jsonb_build_object('pedido_data_id', v_id, 'pela_cliente', true));
  return v_id;
end;
$$;
revoke execute on function public.pedir_datas(date[], text) from public, anon;
grant execute on function public.pedir_datas(date[], text) to authenticated, service_role;

-- 4. A cliente desiste do pedido (só o dela, só aberto).
create or replace function public.cancelar_pedido_data(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_p pedidos_data%rowtype;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  select * into v_p from pedidos_data where id = p_id and client_id = v_cli;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if v_p.status <> 'aberto' then raise exception 'Este pedido já foi respondido pela Harmonize.'; end if;
  update pedidos_data set status = 'cancelado' where id = p_id;
  insert into cliente_anotacoes (client_id, texto, origem, created_by)
  values (v_cli, 'Desistiu pelo portal do pedido das datas: '
    || (select string_agg(to_char(d, 'DD/MM/YYYY'), ', ' order by d) from unnest(v_p.datas) d) || '.', 'portal', auth.uid());
  perform registrar_movimentacao('cancelado', 'cliente', v_cli, 'Pedido de data cancelado pela cliente',
    jsonb_build_object('pedido_data_id', p_id, 'pela_cliente', true));
end;
$$;
revoke execute on function public.cancelar_pedido_data(uuid) from public, anon;
grant execute on function public.cancelar_pedido_data(uuid) to authenticated, service_role;

-- 5. O dono responde (marca como respondido, com o tipo da resposta) ou reabre (p_resposta nulo).
create or replace function public.responder_pedido_data(p_id uuid, p_resposta text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p pedidos_data%rowtype;
  v_nome text;
begin
  if not has_module_permission('clientes') then raise exception 'Sem permissão.'; end if;
  if p_resposta is not null and p_resposta not in ('disponivel', 'outras_datas', 'sem_vaga') then
    raise exception 'Resposta inválida.';
  end if;
  select * into v_p from pedidos_data where id = p_id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if v_p.status = 'cancelado' then raise exception 'A cliente desistiu deste pedido.'; end if;
  if p_resposta is null then
    update pedidos_data set status = 'aberto', resposta = null, respondido_em = null, respondido_por = null where id = p_id;
  else
    update pedidos_data set status = 'respondido', resposta = p_resposta, respondido_em = now(), respondido_por = auth.uid() where id = p_id;
  end if;
  select name into v_nome from clients where id = v_p.client_id;
  perform registrar_movimentacao('editado', 'cliente', v_p.client_id,
    case when p_resposta is null then 'Pedido de data reaberto: ' else 'Pedido de data respondido: ' end || coalesce(v_nome, 'cliente')
      || coalesce(' (' || case p_resposta when 'disponivel' then 'data livre' when 'outras_datas' then 'outras datas' else 'sem vaga' end || ')', ''),
    jsonb_build_object('pedido_data_id', p_id, 'resposta', p_resposta));
end;
$$;
revoke execute on function public.responder_pedido_data(uuid, text) from public, anon;
grant execute on function public.responder_pedido_data(uuid, text) to authenticated, service_role;

-- 6. Comprovante da taxa informado pela cliente no portal: só marca a hora; quem
-- confere e confirma a taxa (taxa_status = 'paga') continua sendo o dono.
alter table public.calendar_events add column if not exists taxa_comprovante_em timestamptz;
comment on column public.calendar_events.taxa_comprovante_em is
  'Quando a cliente disse pelo portal que pagou a taxa de reserva e mandou o comprovante no WhatsApp (informar_pagamento_taxa). O dono confere e confirma a taxa.';

-- 7. Minhas reservas (portal): a cliente vê os atendimentos de HIPRO dela de hoje
-- em diante. Pré-reserva com a taxa pendente aparece como "pré-reserva", com o valor
-- da taxa e a chave PIX padrão (Configurações > Contas PIX); taxa paga (ou isenta),
-- reserva confirmada ou locação já criada aparece como "reservado".
-- Não mostra nada de outras clientes nem valores além da taxa dela.
create or replace function public.minhas_reservas()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_pix jsonb;
  v_taxa numeric;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  -- Cidade vai no Pix copia e cola (a tela monta o código com o valor da taxa).
  select jsonb_build_object('chave', p.chave, 'titular', p.titular, 'tipo', p.tipo_chave,
           'cidade', coalesce(nullif(st.preferencias -> 'empresa' ->> 'cidadeForo', ''), 'João Pessoa/PB')) into v_pix
    from contas_pix p left join settings st on st.id = true
   where p.ativa order by p.padrao desc, p.ordem, p.created_at limit 1;
  -- Mesmo valor que definir_taxa_agendamento grava ao confirmar (valor_taxa_atual).
  v_taxa := valor_taxa_atual();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id,
      'data', e.date_start,
      'ate', e.date_end,
      'hipro', case e.event_type when 'hipro_1' then 'HIPRO 1' else 'HIPRO 2' end,
      'hora_inicio', to_char(e.time_start, 'HH24:MI'),
      'hora_fim', to_char(e.time_end, 'HH24:MI'),
      'cidade', coalesce(e.local_atendimento->>'cidade', c.city),
      'situacao', s.situacao,
      'taxa_valor', case when s.situacao = 'pre_reserva' then v_taxa end,
      'pix', case when s.situacao = 'pre_reserva' then v_pix end,
      'comprovante_em', case when s.situacao = 'pre_reserva' then e.taxa_comprovante_em end
    ) order by e.date_start)
    from calendar_events e
    join clients c on c.id = e.client_id
    cross join lateral (select case
        when e.rental_id is not null or e.confirmed or e.status = 'confirmada' or e.taxa_status in ('paga', 'nao_aplica') then 'reservado'
        else 'pre_reserva' end as situacao) s
    where e.client_id = v_cli
      and e.event_type in ('hipro_1', 'hipro_2')
      and e.status <> 'cancelada'
      and not e.is_test
      and coalesce(e.date_end, e.date_start) >= hoje_local()
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.minhas_reservas() from public, anon;
grant execute on function public.minhas_reservas() to authenticated, service_role;

-- 8. A cliente avisa que pagou a taxa (o comprovante vai pelo WhatsApp).
create or replace function public.informar_pagamento_taxa(p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cli uuid := cliente_do_usuario();
  v_ev calendar_events%rowtype;
begin
  if v_cli is null then raise exception 'Acesso pausado. Fale com a Harmonize.'; end if;
  select * into v_ev from calendar_events where id = p_event_id and client_id = v_cli;
  if not found or v_ev.event_type not in ('hipro_1', 'hipro_2') or v_ev.status = 'cancelada' then
    raise exception 'Reserva não encontrada.';
  end if;
  if v_ev.taxa_status <> 'pendente' then raise exception 'Esta reserva não tem taxa esperando pagamento.'; end if;
  -- Avisar de novo só depois de 10 minutos (evita aviso repetido no celular do dono).
  if v_ev.taxa_comprovante_em is not null and v_ev.taxa_comprovante_em > now() - interval '10 minutes' then return; end if;
  update calendar_events set taxa_comprovante_em = now() where id = p_event_id;
  perform registrar_movimentacao('editado', 'calendar_events', p_event_id, descrever_registro('calendar_events', p_event_id),
    jsonb_build_object('acao_detalhada', 'Cliente avisou pelo portal que pagou a taxa de reserva (comprovante pelo WhatsApp)', 'pela_cliente', true));
end;
$$;
revoke execute on function public.informar_pagamento_taxa(uuid) from public, anon;
grant execute on function public.informar_pagamento_taxa(uuid) to authenticated, service_role;

-- ============================================================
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

-- 2026-12-06: forma de cobrança combinada
-- Forma de cobrança combinada com cada cliente (06/12/2026, pedido do dono).
-- Ex.: Dr. Eduardo = tabela antiga, 15% de desconto nos disparos e 1 aluguel de
-- R$ 497 sempre (mesmo acima de 80.000 disparos). A calculadora já abre assim.
-- Formato (lib/forma-cobranca.ts): {"tabela": "normal|antiga|hora|negociado",
-- "custoDisparo": 0.065, "pacoteHoras": 6, "descontoPct": 15,
-- "aluguel": "sempre|nenhum", "adicionais": [{"nome": "...", "valor": 100}]}.
-- Nulo = tabela normal sem nada combinado. clients.tabela_antiga continua e a
-- tela grava as duas juntas.

alter table public.clients
  add column if not exists cobranca jsonb;

alter table public.clients
  drop constraint if exists clients_cobranca_objeto;
alter table public.clients
  add constraint clients_cobranca_objeto
  check (
    cobranca is null
    or (
      jsonb_typeof(cobranca) = 'object'
      and coalesce(cobranca->>'tabela', 'normal') in ('normal', 'antiga', 'hora', 'negociado')
      and length(cobranca::text) <= 2000
    )
  );

comment on column public.clients.cobranca is
  'Forma de cobrança combinada (tabela, desconto % nos disparos, aluguel da tabela antiga, adicionais fixos). Lida e gravada pelo app (lib/forma-cobranca.ts); nulo = tabela normal.';

-- 2026-12-07: conversas do WhatsApp (etapa 1)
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


-- 2026-12-07: conversas do WhatsApp (etapa 2, IA)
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


-- ============================================================
-- migrations/2026-12-14-notas-fiscais.sql
-- ============================================================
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

-- 2026-12-15: cliente especialização
-- Especialização (15/12/2026, pedido do dono).
-- Caixinha "Especialização" no cadastro da cliente: curso ou especialização que
-- aluga o HIPRO para a programação da turma. Marcada, o pedido de confirmação
-- sai com o modelo próprio ("nossa programação na especialização está
-- chegando..."), em lib/confirmacao.ts.

alter table public.clients
  add column if not exists especializacao boolean not null default false;

comment on column public.clients.especializacao is
  'Cliente é curso ou especialização: o pedido de confirmação usa o modelo da especialização (lib/confirmacao.ts).';

-- Ceder a vaga (15/12/2026, pedido do dono): a cliente desistiu e outra já
-- vai ficar com o mesmo dia. Numa transação só: cancela a reserva de quem
-- desistiu (pelas regras de sempre de cancelar_agendamento: taxa paga vira
-- perdida, movimentação) e cria a reserva da nova cliente no mesmo HIPRO,
-- mesmas datas e mesmo horário, como pré-reserva (a taxa dela nasce pelas
-- regras de sempre: parceira ou isenta não paga). Só reserva sem locação
-- criada e sem contagem de disparos começada. Devolve o id da reserva nova.
-- p_credito_taxa (pedido do dono): se quem desistiu já tinha pagado a taxa,
-- o dono escolhe na tela se o valor vira crédito em R$ para ela
-- (creditos_cliente, origem manual, abate a próxima locação como permuta).
-- O dinheiro da taxa continua no caixa nos dois casos.

drop function if exists public.ceder_vaga_agendamento(uuid, uuid, text);

create or replace function public.ceder_vaga_agendamento(
  p_event_id uuid,
  p_nova_cliente uuid,
  p_motivo text default null,
  p_credito_taxa boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ev calendar_events%rowtype;
  v_antiga text;
  v_nova text;
  v_motivo text;
  v_novo_id uuid;
  v_credito numeric;
begin
  if not has_module_permission('agenda') then
    raise exception 'Sem permissão para mudar o agendamento.';
  end if;

  select * into v_ev from calendar_events where id = p_event_id for update;
  if not found then
    raise exception 'Agendamento não encontrado.';
  end if;
  if v_ev.event_type not in ('hipro_1', 'hipro_2') or v_ev.equipment_id is null then
    raise exception 'Só reservas de HIPRO podem ceder a vaga.';
  end if;
  if v_ev.status = 'cancelada' then
    raise exception 'Este agendamento já está cancelado.';
  end if;
  if v_ev.rental_id is not null then
    raise exception 'Esta reserva já virou locação. Para passar a outra cliente, desfaça a locação antes.';
  end if;
  if v_ev.contagem_inicial is not null
     or exists (select 1 from reserva_contagens where calendar_event_id = p_event_id) then
    raise exception 'A contagem de disparos desta reserva já começou. Desfaça a contagem antes de ceder a vaga.';
  end if;
  if p_nova_cliente is null then
    raise exception 'Escolha quem fica com a vaga.';
  end if;
  if p_nova_cliente = v_ev.client_id then
    raise exception 'A vaga já é desta cliente. Escolha outra pessoa.';
  end if;

  select coalesce(nullif(trim(name), ''), 'Cliente') into v_nova from clients where id = p_nova_cliente;
  if v_nova is null then
    raise exception 'Cliente não encontrada.';
  end if;
  select coalesce(nullif(trim(name), ''), v_ev.title) into v_antiga from clients where id = v_ev.client_id;
  v_antiga := coalesce(v_antiga, v_ev.title);

  v_motivo := 'Cedeu a vaga para ' || v_nova ||
              coalesce(': ' || nullif(trim(p_motivo), ''), '.');

  -- Cancela como sempre (taxa paga vira perdida, sincroniza e registra).
  perform cancelar_agendamento(p_event_id, v_motivo, false);

  -- Taxa paga de quem desistiu vira crédito, se o dono escolheu.
  if coalesce(p_credito_taxa, false) and v_ev.taxa_status = 'paga' and v_ev.client_id is not null then
    v_credito := coalesce(v_ev.taxa_valor, valor_taxa_atual());
    if coalesce(v_credito, 0) > 0 then
      insert into creditos_cliente (client_id, tipo, quantidade, origem, descricao)
      values (v_ev.client_id, 'valor', v_credito, 'manual',
              'Taxa da reserva de ' || to_char(v_ev.date_start, 'DD/MM/YYYY') || ' (vaga cedida para ' || v_nova || ')');
      perform registrar_movimentacao('editado', 'cliente', v_ev.client_id, descrever_registro('clients', v_ev.client_id),
        jsonb_build_object('acao_detalhada', 'Crédito da taxa (vaga cedida)', 'tipo', 'valor', 'quantidade', v_credito));
    end if;
  end if;

  insert into calendar_events (
    event_type, title, client_id, equipment_id, date_start, date_end,
    time_start, time_end, status, is_mentoria, is_test, notes, created_by
  ) values (
    v_ev.event_type, 'Reserva HIPRO - ' || v_nova, p_nova_cliente, v_ev.equipment_id,
    v_ev.date_start, v_ev.date_end, v_ev.time_start, v_ev.time_end,
    'pre_reserva', coalesce(v_ev.is_mentoria, false), v_ev.is_test,
    'Vaga cedida por ' || v_antiga || '.', auth.uid()
  )
  returning id into v_novo_id;

  perform registrar_movimentacao('criado', 'calendar_events', v_novo_id,
    descrever_registro('calendar_events', v_novo_id),
    jsonb_build_object('acao_detalhada', 'Vaga cedida', 'de', v_antiga, 'para', v_nova,
                       'reserva_anterior', p_event_id,
                       'credito_taxa', coalesce(v_credito, 0),
                       'motivo', coalesce(nullif(trim(p_motivo), ''), 'não informado')));
  return v_novo_id;
exception
  when exclusion_violation then
    raise exception 'O HIPRO já está reservado nesse período por outra pessoa.';
end;
$$;
revoke execute on function public.ceder_vaga_agendamento(uuid, uuid, text, boolean) from public, anon;
grant execute on function public.ceder_vaga_agendamento(uuid, uuid, text, boolean) to authenticated, service_role;

-- Origem do cadastro: a resposta da cliente vale (15/12/2026, pedido do dono).
--
-- "Como você conheceu a Harmonize?" no formulário do app passa a valer sobre a
-- origem que estava na ficha (antes só preenchia quando estava vazia ou era
-- "formulario"). Exceção: ficha com origem Indicação já ligada a quem indicou
-- continua Indicação, porque é ela que gera os descontos do programa.
-- Cadastro novo sem resposta fica sem origem (antes nascia "formulario", que não
-- diz de onde a pessoa veio: o formulário é o dono quem manda).
-- Só troca a função; não mexe em nenhum dado.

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
  if v_prof is not null and v_prof not in ('biomedica','dentista','medica','esteticista','fisioterapeuta','enfermeira','farmaceutica','dona_clinica','outra') then
    v_prof := null;
  end if;
  if v_prof is null then v_esp := null; end if;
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
      -- A resposta dela é a que vale (pedido do dono, 15/12/2026: "chega por WhatsApp,
      -- mas eu não sei de onde ela pegou meu WhatsApp"). Só não troca uma indicação
      -- já ligada a quem indicou, que é o que gera os descontos.
      origem = case
                 when v_origem is null then origem
                 when origem = 'indicacao' and indicado_por is not null then origem
                 else v_origem
               end
    where id = v_client;
  else
    v_novo := true;
    insert into clients (name, treatment, display_name, whatsapp, email, document, clinic_name, address, city, state, profissao, especialidade, enderecos_extras, origem, stage)
    values (v_nome, v_trat, v_exib, v_whats, v_email, v_doc, v_clinica, v_end, v_cidade, v_uf, v_prof, v_esp, v_extras, v_origem, 'lead')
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
