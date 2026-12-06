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
