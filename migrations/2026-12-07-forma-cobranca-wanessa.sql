-- Pedido do dono em 07/12/2026: gravar a forma de cobrança combinada da
-- Wanessa Lima (parceira): custo negociado de R$ 0,035 por disparo, sem
-- aluguel, sem desconto. Valor = disparos x 0,035 (igual às 4 locações dela).
-- Mesmo formato que o Editar cliente grava (lib/forma-cobranca.ts).

begin;

update public.clients
   set cobranca = '{"tabela": "negociado", "custoDisparo": 0.035}'::jsonb,
       tabela_antiga = false
 where id = '7751e70c-bfd3-437e-af30-1e208a332b94';

commit;
