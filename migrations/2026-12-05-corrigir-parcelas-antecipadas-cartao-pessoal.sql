-- Correção de dados (05/12/2026): na importação das faturas do cartão pessoal, a
-- fatura de dezembro trouxe parcelas antecipadas junto com a do mês (Stop Wash 7/12 e
-- 10/12; Mp *jonat 5/12 e 9/12). O importador gerava as que faltavam a partir da
-- antecipada, e janeiro, fevereiro e março ficaram com duas parcelas de cada compra
-- (janeiro no app R$ 3.792,85 contra R$ 3.528,01 no Nubank). Aqui cada parcela volta
-- para o mês certo (uma por fatura, depois da do mês) e sai a linha "Amazon Credito"
-- de R$ 0,01, que não está na fatura do Nubank. O gatilho do cartão refaz a data.
do $$
declare
  v_cartao uuid;
  v_n int;
begin
  select id into v_cartao from cartoes where scope = 'pessoal' and nome = 'NUBANK (pessoal)';
  if v_cartao is null then
    raise exception 'Cartão NUBANK (pessoal) não encontrado. Nada foi alterado.';
  end if;

  -- Confere que está tudo como esperado antes de mexer.
  select count(*) into v_n from transactions
   where cartao_id = v_cartao and cartao_mov = 'compra' and (
        (importacao_chave = '6a452550-2100-4878-9210-5c722a3c53dc|p11/12' and fatura_ref = '2027-01')
     or (importacao_chave = '6a452550-2100-4878-9210-5c722a3c53dc|p12/12' and fatura_ref = '2027-02')
     or (importacao_chave = '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p10/12' and fatura_ref = '2027-01')
     or (importacao_chave = '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p11/12' and fatura_ref = '2027-02')
     or (importacao_chave = '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p12/12' and fatura_ref = '2027-03'));
  if v_n <> 5 then
    raise exception 'As parcelas não estão como esperado (achei % de 5; já corrigido?). Nada foi alterado.', v_n;
  end if;

  update transactions set fatura_ref = '2027-03'
   where cartao_id = v_cartao and importacao_chave = '6a452550-2100-4878-9210-5c722a3c53dc|p11/12';
  update transactions set fatura_ref = '2027-04'
   where cartao_id = v_cartao and importacao_chave = '6a452550-2100-4878-9210-5c722a3c53dc|p12/12';
  update transactions set fatura_ref = '2027-04'
   where cartao_id = v_cartao and importacao_chave = '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p10/12';
  update transactions set fatura_ref = '2027-05'
   where cartao_id = v_cartao and importacao_chave = '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p11/12';
  update transactions set fatura_ref = '2027-06'
   where cartao_id = v_cartao and importacao_chave = '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p12/12';

  delete from transactions
   where cartao_id = v_cartao and cartao_mov = 'compra' and fatura_ref = '2027-01'
     and description = 'Amazon Credito - NuPay' and amount = 0.01;

  raise notice 'Parcelas corrigidas.';
end $$;
