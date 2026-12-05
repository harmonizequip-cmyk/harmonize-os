-- Correção de pagamentos de novembro (05/12/2026, pedido do dono, depois do
-- Conferir extrato). Só dados, nada de estrutura. Roda as mesmas funções do app,
-- em nome do dono, num bloco só: se algum pagamento não estiver como esperado,
-- nada é alterado.
--
-- 1. Shuenia (17/11, R$ 6.000 por Pix Harmonize): R$ 2.000 entraram na conta
--    da Harmonize (Pix de José Ricardo Gonçalo Ribeiro). Os outros R$ 4.000 ela
--    pagou direto a terceiros, contas pessoais do dono: R$ 2.000 do passeio em
--    Punta Cana (Lazer) e R$ 2.000 do empréstimo da mãe dele (Outros). Viram
--    "Permuta ou conta pessoal": Retirada na Harmonize, gasto no Pessoal e a
--    locação quitada, sem mexer no saldo da conta.
-- 2. Maria Eduarda Borborema (28/11, R$ 2.493,80): o Pix caiu na conta Eder.
-- 3. Taísa (29/11, R$ 3.212 por Pix Harmonize): R$ 2.130 na conta Harmonize
--    (Pix de Eujeremy) e R$ 1.082,00 na conta Eder. O cartão de R$ 1.719,07
--    não muda.

do $$
declare
  v_dono uuid := 'ad395ab5-c809-40c4-a0fd-47952aa7eab1';
  v_shuenia_loc uuid := 'e25ceec8-628f-436e-a58f-ac8a98f33565';
  v_shuenia_cli uuid := '83b970f5-d6f6-4a5a-a49c-5d5d51924df6';
  v_maria_loc uuid := '9532314a-7e27-4c8b-8acb-155c2ccd9be5';
  v_taisa_loc uuid := '4748c536-a78d-4c22-b523-c0adcf777137';
  v_lazer uuid;
  v_outros uuid;
  v_pag uuid;
begin
  -- As funções conferem a permissão pelo login: roda como o dono.
  perform set_config('request.jwt.claim.sub', v_dono::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);

  select id into v_lazer from categories where scope = 'pessoal' and type = 'saida' and name = 'Lazer';
  select id into v_outros from categories where scope = 'pessoal' and type = 'saida' and name = 'Outros';
  if v_lazer is null or v_outros is null then
    raise exception 'Categorias Lazer ou Outros do Pessoal não encontradas. Nada foi alterado.';
  end if;

  -- 1. Shuenia
  select id into v_pag from rental_payments
   where rental_id = v_shuenia_loc and forma = 'pix' and valor = 6000 and pix_conta = 'harmonize';
  if v_pag is null then
    raise exception 'Pagamento de R$ 6.000 da Shuenia não está como esperado (já corrigido?). Nada foi alterado.';
  end if;
  perform editar_pagamento_locacao(v_pag, 'pix', 2000, '2026-11-17', 'harmonize');
  perform registrar_permuta(v_shuenia_cli, 2000, 'Passeio Punta Cana', 'pessoal', v_lazer, v_shuenia_loc, '2026-11-17');
  perform registrar_permuta(v_shuenia_cli, 2000, 'Pagamento do empréstimo da minha mãe', 'pessoal', v_outros, v_shuenia_loc, '2026-11-17');

  -- 2. Maria Eduarda Borborema
  select id into v_pag from rental_payments
   where rental_id = v_maria_loc and forma = 'pix' and valor = 2493.80 and pix_conta = 'harmonize';
  if v_pag is null then
    raise exception 'Pagamento de R$ 2.493,80 da Maria Eduarda não está como esperado. Nada foi alterado.';
  end if;
  perform editar_pagamento_locacao(v_pag, 'pix', 2493.80, '2026-11-28', 'eder');

  -- 3. Taísa
  select id into v_pag from rental_payments
   where rental_id = v_taisa_loc and forma = 'pix' and valor = 3212 and pix_conta = 'harmonize';
  if v_pag is null then
    raise exception 'Pagamento de R$ 3.212 da Taísa não está como esperado. Nada foi alterado.';
  end if;
  perform editar_pagamento_locacao(v_pag, 'pix', 2130, '2026-11-29', 'harmonize');
  perform registrar_pagamento_locacao(v_taisa_loc, 'pix', 1082, '2026-11-29', 'eder', 'Parte do Pix que caiu na conta Eder');

  raise notice 'Correções feitas.';
end;
$$;
