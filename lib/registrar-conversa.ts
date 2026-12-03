import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Registra uma conversa com a cliente, igual ao "Já falei" do Relacionamento:
 * fecha as tarefas de conversa pendentes dela ou, sem nenhuma, grava uma tarefa
 * concluída (o recontato automático e a cadência do Relacionamento contam daí).
 * Devolve a mensagem de erro, ou null se gravou.
 */
export async function registrarConversa(
  supabase: SupabaseClient,
  p: { clientId: string; ehCliente: boolean; titulo: string; hoje: string }
): Promise<string | null> {
  const agora = new Date().toISOString();
  const { data: abertas, error: erroBusca } = await supabase
    .from("tasks")
    .select("id")
    .eq("client_id", p.clientId)
    .eq("status", "pendente")
    .in("type", ["recontato", "contato_inicial", "followup"]);
  if (erroBusca) return "Não consegui conferir as tarefas dela. Confira a internet e tente de novo.";
  const { error } =
    abertas && abertas.length > 0
      ? await supabase
          .from("tasks")
          .update({ status: "concluida", completed_at: agora })
          .in("id", abertas.map((t) => t.id))
      : await supabase.from("tasks").insert({
          client_id: p.clientId,
          type: p.ehCliente ? "recontato" : "followup",
          title: p.titulo.slice(0, 200),
          status: "concluida",
          completed_at: agora,
          due_date: p.hoje,
        });
  return error ? "Não consegui registrar a conversa. Tente de novo." : null;
}
