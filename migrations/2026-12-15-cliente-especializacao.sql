-- Especialização (15/12/2026, pedido do dono).
-- Caixinha "Especialização" no cadastro da cliente: curso ou especialização que
-- aluga o HIPRO para a programação da turma. Marcada, o pedido de confirmação
-- sai com o modelo próprio ("nossa programação na especialização está
-- chegando..."), em lib/confirmacao.ts.

alter table public.clients
  add column if not exists especializacao boolean not null default false;

comment on column public.clients.especializacao is
  'Cliente é curso ou especialização: o pedido de confirmação usa o modelo da especialização (lib/confirmacao.ts).';
