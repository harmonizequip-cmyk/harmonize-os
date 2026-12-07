// Peças comuns das telas de Conversas do WhatsApp.

export function FaltaSqlConversas() {
  return (
    <section className="cartao p-5">
      <p className="text-base font-bold text-neutral-900">Falta rodar o SQL das conversas</p>
      <p className="mt-1 text-sm text-neutral-600">
        As tabelas das conversas do WhatsApp ainda não existem no banco. Assim que o SQL for rodado no Supabase, esta tela passa a funcionar.
      </p>
    </section>
  );
}
