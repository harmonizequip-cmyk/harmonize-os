-- Limpeza pedida pelo dono em 07/12/2026: Dr. Eduardo e Wanessa não tiveram
-- cancelamento; os registros cancelados foram erro de digitação. O dono vai
-- lançar de novo a locação de outubro do Dr. Eduardo.
--
-- Apaga só o que está cancelado (conferido pelo status):
--   Dr. Eduardo: reservas canceladas de 30/09, 01/10, 02/10 e 03/10/2026 e a
--                locação cancelada de 03/10/2026 (80.163 disparos, R$ 5.873,04,
--                sem pagamento, contagem, crédito, contrato ou planejamento).
--   Wanessa:     reserva cancelada de 18/11/2026.
-- Mantém: os dois estacionamentos (01/10 R$ 13,00 e 05/10 R$ 15,50), que ficam
-- soltos da locação apagada; a tarefa de pós-locação já concluída (fica sem o
-- atendimento ligado); o histórico de movimentações.

begin;

-- Despesas continuam, só soltam da locação que vai ser apagada.
update public.transactions
   set rental_id = null
 where rental_id = '449177d6-9119-4cb9-b594-490eecc01fd1';

-- Tarefa concluída continua contando como contato.
update public.tasks
   set event_id = null
 where event_id in (
   '6a21d374-e6e9-4b6d-a230-a30531964a8b',
   '4fa2a8e4-7ec2-43e2-9b3b-8d430c6fb1ab',
   'd34d916d-753f-405e-9f1f-9096a49a124d',
   'aba95324-6d79-4963-95ff-8e254b778bec',
   '1d4586d9-412c-4149-97ef-6d891ec8ef58'
 );

delete from public.calendar_events
 where status = 'cancelada'
   and id in (
   '6a21d374-e6e9-4b6d-a230-a30531964a8b',
   '4fa2a8e4-7ec2-43e2-9b3b-8d430c6fb1ab',
   'd34d916d-753f-405e-9f1f-9096a49a124d',
   'aba95324-6d79-4963-95ff-8e254b778bec',
   '1d4586d9-412c-4149-97ef-6d891ec8ef58'
 );

delete from public.rentals
 where status = 'cancelada'
   and id = '449177d6-9119-4cb9-b594-490eecc01fd1'
   and not exists (select 1 from public.rental_payments p where p.rental_id = rentals.id);

insert into public.movimentacoes (usuario_nome, acao, entidade, descricao, detalhes)
values (
  'Dono (SQL)', 'excluido', 'calendar_events',
  'Cancelamentos apagados por erro de digitação: Dr. Eduardo (30/09 a 03/10/2026 e a locação cancelada de 03/10) e Wanessa (18/11/2026)',
  jsonb_build_object(
    'eventos', jsonb_build_array('6a21d374-e6e9-4b6d-a230-a30531964a8b','4fa2a8e4-7ec2-43e2-9b3b-8d430c6fb1ab','d34d916d-753f-405e-9f1f-9096a49a124d','aba95324-6d79-4963-95ff-8e254b778bec','1d4586d9-412c-4149-97ef-6d891ec8ef58'),
    'locacao', '449177d6-9119-4cb9-b594-490eecc01fd1'
  )
);

commit;
