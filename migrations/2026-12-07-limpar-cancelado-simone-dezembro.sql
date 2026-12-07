-- Pedido do dono em 07/12/2026: a locação cancelada da Dra. Simone Karla de
-- 04/12/2026 (R$ 6.125,00, 357.137 disparos, "Cálculo errado") foi erro de
-- cálculo e foi lançada de novo (R$ 5.700,00, mesma data).
--
-- Passa para a locação nova o que estava na cancelada:
--   despesas: HOTEL ASA BRANCA (03/12, R$ 150,00), BELO JARDIM (04/12,
--             R$ 268,23) e SENDAI SUSHI (04/12, R$ 46,98);
--   os 3 planejamentos ligados ao atendimento cancelado.
-- Depois apaga o atendimento e a locação cancelados (junto vai a contagem
-- da cancelada). Só apaga se a cancelada continuar sem pagamento.
-- A locação nova e os pagamentos dela (R$ 2.000 + R$ 1.700) não mudam.

begin;

do $$
begin
  if exists (select 1 from public.rental_payments where rental_id = 'd30cfb55-0ce7-48fe-9c7f-9d0fbba81714') then
    raise exception 'A locação cancelada já tem pagamento: nada foi apagado.';
  end if;
  if not exists (select 1 from public.rentals where id = 'f79283b4-53e5-4c18-a670-6d9fd5f8feec' and status <> 'cancelada') then
    raise exception 'A locação nova não foi encontrada: nada foi apagado.';
  end if;
end $$;

update public.transactions
   set rental_id = 'f79283b4-53e5-4c18-a670-6d9fd5f8feec',
       calendar_event_id = '6c7bc379-77d1-4285-a91f-36bf449aea5c'
 where rental_id = 'd30cfb55-0ce7-48fe-9c7f-9d0fbba81714'
    or calendar_event_id = 'fcd37c6a-a93d-4c18-b1fc-9b52cbc93f0e';

update public.planejamentos
   set calendar_event_id = '6c7bc379-77d1-4285-a91f-36bf449aea5c'
 where calendar_event_id = 'fcd37c6a-a93d-4c18-b1fc-9b52cbc93f0e';

update public.tasks
   set event_id = null
 where event_id = 'fcd37c6a-a93d-4c18-b1fc-9b52cbc93f0e';

delete from public.calendar_events
 where id = 'fcd37c6a-a93d-4c18-b1fc-9b52cbc93f0e'
   and status = 'cancelada';

delete from public.rentals
 where id = 'd30cfb55-0ce7-48fe-9c7f-9d0fbba81714'
   and status = 'cancelada';

insert into public.movimentacoes (usuario_nome, acao, entidade, descricao, detalhes)
values (
  'Dono (SQL)', 'excluido', 'calendar_events',
  'Locação cancelada da Dra. Simone Karla de 04/12/2026 apagada (R$ 6.125,00, cálculo errado); despesas e planejamentos passaram para a locação nova de R$ 5.700,00',
  jsonb_build_object('evento', 'fcd37c6a-a93d-4c18-b1fc-9b52cbc93f0e', 'locacao', 'd30cfb55-0ce7-48fe-9c7f-9d0fbba81714',
                     'locacao_nova', 'f79283b4-53e5-4c18-a670-6d9fd5f8feec')
);

commit;
