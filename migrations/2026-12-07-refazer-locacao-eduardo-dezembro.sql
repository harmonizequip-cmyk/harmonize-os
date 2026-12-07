-- Pedido do dono em 07/12/2026: refazer a locação do Dr. Eduardo de 01 a
-- 05/12/2026 (HIPRO 2, 73.301 disparos, R$ 5.108,41, sem pagamento). O
-- atendimento antigo ocupava o HIPRO e impedia o novo lançamento, e a locação
-- antiga aparecia como pendência na calculadora.
--
-- Apaga a locação e o atendimento (junto vão a contagem 4.115.056 a 4.188.357
-- e a tarefa de pós-locação pendente). A gasolina de 01/12 (R$ 234,39) fica no
-- Financeiro, solta, para ser ligada à locação nova depois.
-- Só apaga se a locação continuar sem pagamento.

begin;

do $$
begin
  if exists (select 1 from public.rental_payments where rental_id = '3baffd57-8297-45d3-a026-a06b551d3004') then
    raise exception 'A locação de 01/12 já tem pagamento: nada foi apagado.';
  end if;
end $$;

update public.transactions
   set rental_id = null, calendar_event_id = null
 where rental_id = '3baffd57-8297-45d3-a026-a06b551d3004'
    or calendar_event_id = '7e5bfc04-45e4-42eb-9cc1-781977c0fba1';

delete from public.calendar_events
 where id = '7e5bfc04-45e4-42eb-9cc1-781977c0fba1'
   and rental_id = '3baffd57-8297-45d3-a026-a06b551d3004';

delete from public.rentals
 where id = '3baffd57-8297-45d3-a026-a06b551d3004';

insert into public.movimentacoes (usuario_nome, acao, entidade, descricao, detalhes)
values (
  'Dono (SQL)', 'excluido', 'calendar_events',
  'Locação do Dr. Eduardo de 01 a 05/12/2026 apagada para ser lançada de novo (R$ 5.108,41, 73.301 disparos, sem pagamento)',
  jsonb_build_object('evento', '7e5bfc04-45e4-42eb-9cc1-781977c0fba1', 'locacao', '3baffd57-8297-45d3-a026-a06b551d3004')
);

commit;
