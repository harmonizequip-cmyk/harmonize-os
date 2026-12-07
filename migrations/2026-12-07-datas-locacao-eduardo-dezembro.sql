-- Opcional, pedido em aberto ao dono (07/12/2026): a locação de dezembro do
-- Dr. Eduardo foi lançada de novo só com 05/12, mas o atendimento foi de 01 a
-- 05/12/2026 no HIPRO 2 (que está livre de 01 a 04/12). Volta as datas de
-- 01 a 05/12 no atendimento e na locação. Valor, disparos e pagamentos não mudam.

begin;

update public.calendar_events
   set date_start = '2026-12-01', date_end = '2026-12-05'
 where id = '95bbf9a8-fb36-499a-8ed2-5fbd70e43210';

update public.rentals
   set event_date = '2026-12-01', event_date_end = '2026-12-05'
 where id = '1ecad65e-5dab-4d6b-8d5b-5aa81723a464';

commit;
