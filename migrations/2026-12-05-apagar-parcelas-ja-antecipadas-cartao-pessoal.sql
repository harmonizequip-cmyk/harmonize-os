-- Correção de dados (05/12/2026), depois da conferência com o Nubank: março no app
-- tinha R$ 125,83 a mais. O Nubank antecipa sempre as últimas parcelas; se a 10/12 da
-- Stop Wash veio antecipada em dezembro, a 11 e a 12 já tinham sido pagas antes. O mesmo
-- vale para a Mp *jonat (9/12 antecipada em dezembro: 10, 11 e 12 já pagas). Apaga essas
-- parcelas que o importador tinha criado como futuras.
do $$
declare
  v_cartao uuid;
  v_n int;
begin
  select id into v_cartao from cartoes where scope = 'pessoal' and nome = 'NUBANK (pessoal)';
  if v_cartao is null then
    raise exception 'Cartão NUBANK (pessoal) não encontrado. Nada foi alterado.';
  end if;

  select count(*) into v_n from transactions
   where cartao_id = v_cartao and cartao_mov = 'compra' and importacao_chave in (
     '6a452550-2100-4878-9210-5c722a3c53dc|p11/12',
     '6a452550-2100-4878-9210-5c722a3c53dc|p12/12',
     '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p10/12',
     '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p11/12',
     '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p12/12');
  if v_n <> 5 then
    raise exception 'As parcelas não estão como esperado (achei % de 5; já apagadas?). Nada foi alterado.', v_n;
  end if;

  delete from transactions
   where cartao_id = v_cartao and cartao_mov = 'compra' and importacao_chave in (
     '6a452550-2100-4878-9210-5c722a3c53dc|p11/12',
     '6a452550-2100-4878-9210-5c722a3c53dc|p12/12',
     '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p10/12',
     '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p11/12',
     '6a88fb8f-47d6-41e8-ad38-bfffe5a6eb3c|p12/12');

  raise notice 'Parcelas já pagas removidas.';
end $$;
