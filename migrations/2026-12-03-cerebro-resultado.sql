-- Cérebro 2.5 e 3.5 (03/12/2026, pedido do dono): o insight guarda quem foi chamada
-- pela fila ("Abrir conversa" ou "Já falei") e quando, para o Cérebro medir o resultado
-- em 30 dias (quem marcou atendimento e quanto rendeu). Formato: {"<client_id>": "<hora ISO>"}.
-- As políticas da tabela (só o próprio usuário) continuam valendo; nada mais muda.

alter table public.insights
  add column if not exists contatos jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'insights_contatos_objeto') then
    alter table public.insights add constraint insights_contatos_objeto check (jsonb_typeof(contatos) = 'object');
  end if;
end $$;

comment on column public.insights.contatos is
  'Clientes chamadas pela fila do insight (client_id -> hora ISO). Mede o resultado em 30 dias (lib/insights-resultado.ts).';
