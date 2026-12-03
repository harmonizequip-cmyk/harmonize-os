-- Prorrogar voucher de indicação (03/12/2026, pedido do dono).
-- O prazo continua 90 dias; o dono pode estender um voucher à mão (cliente que
-- acumulou vouchers e não vai conseguir usar todos a tempo). Vale também para
-- voucher que já venceu: conta a partir de hoje. Voucher usado não muda.

create or replace function public.prorrogar_desconto_indicacao(p_desconto_id uuid, p_dias int default 30)
returns date
language plpgsql
security definer
set search_path = public
as $$
declare
  d descontos_indicacao%rowtype;
  v_antes date;
begin
  if not has_module_permission('configuracoes') then raise exception 'Só o administrador prorroga o voucher.'; end if;
  if p_dias is null or p_dias < 1 or p_dias > 365 then raise exception 'Escolha de 1 a 365 dias.'; end if;
  select valido_ate into v_antes from descontos_indicacao where id = p_desconto_id and usado_em is null;
  if v_antes is null then raise exception 'Voucher não encontrado ou já usado.'; end if;
  update descontos_indicacao set valido_ate = greatest(valido_ate, hoje_local()) + p_dias
   where id = p_desconto_id returning * into d;
  insert into cliente_anotacoes (client_id, texto, origem)
  values (d.client_id, 'Voucher de indicação de ' || d.percentual::int || '% prorrogado: vale até ' || to_char(d.valido_ate, 'DD/MM/YYYY')
    || ' (antes ' || to_char(v_antes, 'DD/MM/YYYY') || ').', 'indicacao');
  perform registrar_movimentacao('editado', 'cliente', d.client_id, 'Voucher de indicação prorrogado',
    jsonb_build_object('desconto_id', d.id, 'antes', v_antes, 'depois', d.valido_ate, 'dias', p_dias));
  return d.valido_ate;
end;
$$;
revoke execute on function public.prorrogar_desconto_indicacao(uuid, int) from public, anon;
grant execute on function public.prorrogar_desconto_indicacao(uuid, int) to authenticated, service_role;
