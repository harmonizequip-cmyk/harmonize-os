-- Pedido do dono em 07/12/2026: gravar a forma de cobrança combinada do
-- Dr. Eduardo: tabela antiga, 15% de desconto nos disparos e sempre 1 aluguel
-- de R$ 497. Mesmo formato que o Editar cliente grava (lib/forma-cobranca.ts).

begin;

update public.clients
   set cobranca = '{"tabela": "antiga", "descontoPct": 15, "aluguel": "sempre"}'::jsonb,
       tabela_antiga = true
 where id = '6714df76-d13b-4f7c-8f2a-af163322be96';

commit;
