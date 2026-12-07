-- Pedido do dono em 07/12/2026: lançar de novo a locação de outubro do
-- Dr. Eduardo (a de antes tinha sido cancelada por engano e foi apagada).
-- Dados do resumo enviado a ele no WhatsApp:
--   HIPRO 1, 03/10/2026, contagem 7.656.638 a 7.736.801 = 80.163 disparos,
--   tabela antiga faixa 3: 80.163 x R$ 0,08 = R$ 6.413,04 + aluguel R$ 497,00,
--   desconto de 15% (R$ 1.037,00) = R$ 5.873,04, pago por PIX em 05/10/2026.
-- Faz o mesmo que a tela: locação, atendimento ligado, contagem, pagamento
-- (lançamento de entrada "Locação" + rental_payments; o gatilho marca como
-- paga) e liga as quatro despesas da viagem a Recife (29/09 a 05/10).

begin;

do $$
declare
  v_cliente  uuid := '6714df76-d13b-4f7c-8f2a-af163322be96';
  v_hipro1   uuid := '67aff4c1-0e65-4893-bd83-f2a538dcc99b';
  v_dono     uuid := 'ad395ab5-c809-40c4-a0fd-47952aa7eab1';
  v_cat      uuid;
  v_nome     text;
  v_rental   uuid;
  v_evento   uuid;
  v_tx       uuid;
begin
  if exists (
    select 1 from rentals
     where client_id = v_cliente and event_date = '2026-10-03' and status <> 'cancelada'
  ) then
    raise exception 'Já existe locação do Dr. Eduardo em 03/10/2026: nada foi lançado.';
  end if;

  select name into v_nome from clients where id = v_cliente;
  select id into v_cat from categories
   where type = 'entrada' and is_default = true and name ilike 'Loca%' limit 1;

  insert into rentals (
    client_id, equipment_id, event_date, shots, calculated_value, payment_method,
    status, notes, created_by, custo_disparo_manual, valor_deslocamento
  ) values (
    v_cliente, v_hipro1, '2026-10-03', 80163, 5873.04, 'pix',
    'confirmada',
    'Tabela antiga, faixa 3: 80.163 x R$ 0,08 = R$ 6.413,04 + aluguel R$ 497,00, desconto de 15% (R$ 1.037,00). Lançada de novo em 07/12/2026 (a anterior tinha sido cancelada por engano).',
    v_dono, 0.08, 0
  ) returning id into v_rental;

  insert into calendar_events (
    event_type, title, client_id, equipment_id, date_start, date_end,
    status, value, rental_id, created_by, taxa_status
  ) values (
    'hipro_1', 'Locação - ' || v_nome, v_cliente, v_hipro1, '2026-10-03', '2026-10-03',
    'confirmada', 5873.04, v_rental, v_dono, 'nao_aplica'
  ) returning id into v_evento;

  insert into locacao_contagens (rental_id, ordem, inicial, final, gera_credito)
  values (v_rental, 1, 7656638, 7736801, false);

  insert into transactions (
    type, category_id, description, amount, payment_method, date, scope,
    client_id, rental_id, created_by
  ) values (
    'entrada', v_cat, 'Locação HIPRO - ' || v_nome,
    5873.04, 'pix', '2026-10-05', 'harmonize', v_cliente, v_rental, v_dono
  ) returning id into v_tx;

  insert into rental_payments (rental_id, forma, valor, data, pix_conta, transaction_id, created_by)
  values (v_rental, 'pix', 5873.04, '2026-10-05', 'harmonize', v_tx, v_dono);

  -- Despesas da viagem: combustível 29/09, almoço 30/09, estacionamentos 01/10 e 05/10.
  update transactions
     set rental_id = v_rental, calendar_event_id = v_evento
   where id in (
     '9b8f2e44-a453-4964-b447-908e919fdf07',
     '40cd401e-6c81-4520-be33-d6a821dd7188',
     'f6654597-c5bb-4a79-ac5c-53e6f250e60c',
     '08357f27-2c66-4645-8445-16d86bf2b8db'
   ) and rental_id is null;

  insert into movimentacoes (usuario_id, usuario_nome, acao, entidade, entidade_id, descricao, detalhes)
  values (
    v_dono, 'Dono (SQL)', 'criado', 'rentals', v_rental,
    'Locação do Dr. Eduardo de 03/10/2026 lançada de novo: 80.163 disparos, R$ 5.873,04, pago por PIX em 05/10/2026',
    jsonb_build_object('evento', v_evento, 'pagamento', v_tx)
  );
end $$;

commit;
