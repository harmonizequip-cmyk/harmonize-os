-- Correção de dados (05/12/2026, pedido do dono): os Pix da Maria Eduarda (28/11,
-- R$ 2.493,80) e da Taísa (29/11, R$ 1.082,00) caíram na conta pessoal (conta PIX
-- "eder"), mas contam no caixa da Harmonize. Lança uma Retirada para cada um: sai
-- do caixa da Harmonize e o gatilho espelhar_retirada cria a entrada no Pessoal.
do $$
declare
  v_cat uuid;
  v_dono uuid := 'ad395ab5-c809-40c4-a0fd-47952aa7eab1';
begin
  select id into v_cat from categories
   where scope = 'harmonize' and type = 'saida' and name = 'Retiradas' limit 1;
  if v_cat is null then
    raise exception 'Categoria Retiradas não encontrada. Nada foi alterado.';
  end if;

  if exists (select 1 from transactions
              where category_id = v_cat and description like 'Pix da locação % caiu na conta Eder%') then
    raise exception 'As retiradas já foram lançadas. Nada foi alterado.';
  end if;

  insert into transactions (type, category_id, description, amount, payment_method, date, scope, created_by)
  values
    ('saida', v_cat, 'Pix da locação Maria Eduarda caiu na conta Eder', 2493.80, 'pix', '2026-11-28', 'harmonize', v_dono),
    ('saida', v_cat, 'Pix da locação Taísa caiu na conta Eder', 1082.00, 'pix', '2026-11-29', 'harmonize', v_dono);

  raise notice 'Retiradas lançadas.';
end $$;
