-- Pedido do dono em 07/12/2026: ligar a gasolina de 01/12/2026 (GASOLINA
-- RECIFE, R$ 234,39) à locação de dezembro do Dr. Eduardo lançada de novo, para
-- entrar no lucro dela.

begin;

update public.transactions
   set rental_id = '1ecad65e-5dab-4d6b-8d5b-5aa81723a464',
       calendar_event_id = '95bbf9a8-fb36-499a-8ed2-5fbd70e43210'
 where id = 'b09d2bea-9f72-4151-bfa0-5bd297347e26'
   and rental_id is null;

commit;
