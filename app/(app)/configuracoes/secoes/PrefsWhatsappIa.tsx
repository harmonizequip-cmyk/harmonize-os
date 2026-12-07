"use client";

// IA do WhatsApp: liga ou desliga a leitura das conversas e escolhe se ela aplica
// o que dá (com desfazer) ou só sugere. A Edge Function whatsapp-ia lê este grupo.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { salvarPreferencias } from "@/lib/settings";
import type { Preferencias } from "@/lib/preferencias";
import { esquecerPreferenciasDoNavegador } from "@/lib/usar-preferencias";
import { BarraSalvar, Bloco, Chave } from "../ui";

type Valor = Preferencias["whatsappIa"];

const MODOS: { id: Valor["modo"]; titulo: string; texto: string }[] = [
  {
    id: "aplicar",
    titulo: "Fazer e me mostrar",
    texto: "Anota datas pedidas, move o lead no funil, cria tarefa e registra a conversa sozinha. Tudo aparece em \"O que a IA fez\" com Desfazer.",
  },
  {
    id: "sugerir",
    titulo: "Só sugerir",
    texto: "Nada muda sozinho: cada coisa vira uma sugestão para você confirmar ou descartar.",
  },
];

export default function PrefsWhatsappIa({ preferencias }: { preferencias: Preferencias }) {
  const router = useRouter();
  const inicial = preferencias.whatsappIa;
  const [valor, setValor] = useState<Valor>(inicial);
  const [salvando, setSalvando] = useState(false);
  const [salvo, setSalvo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  function mudar(v: Partial<Valor>) {
    setValor((a) => ({ ...a, ...v }));
    setSalvo(false);
    setErro(null);
  }

  async function salvar() {
    setSalvando(true);
    setErro(null);
    const r = await salvarPreferencias(createClient(), { whatsappIa: valor });
    setSalvando(false);
    if (r.erro) {
      setErro(r.erro);
      return;
    }
    esquecerPreferenciasDoNavegador();
    setSalvo(true);
    setTimeout(() => setSalvo(false), 2500);
    router.refresh();
  }

  const alterado = valor.ativa !== inicial.ativa || valor.modo !== inicial.modo;

  return (
    <div className="space-y-4 pb-28">
      <Bloco titulo="IA lendo as conversas">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-neutral-900">Ler as conversas do WhatsApp</p>
            <p className="mt-1 text-xs leading-relaxed text-neutral-500">
              A cada 10 minutos a IA lê as mensagens novas, faz o resumo, mede a temperatura e sugere a resposta. Ela nunca manda
              mensagem. O custo entra no gasto do Assistente e respeita o limite do mês.
            </p>
          </div>
          <Chave ligada={valor.ativa} onChange={(v) => mudar({ ativa: v })} rotulo="Ler as conversas do WhatsApp" />
        </div>
      </Bloco>

      <Bloco titulo="O que ela faz com o que leu">
        <div className={`space-y-2 ${valor.ativa ? "" : "opacity-50"}`}>
          {MODOS.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => mudar({ modo: m.id })}
              className={`w-full rounded-2xl border p-3 text-left transition ${
                valor.modo === m.id ? "border-neutral-900 bg-neutral-50" : "border-neutral-200 bg-white"
              }`}
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                <span className={`h-4 w-4 rounded-full border-2 ${valor.modo === m.id ? "border-neutral-900 bg-neutral-900" : "border-neutral-300"}`} />
                {m.titulo}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-neutral-500">{m.texto}</span>
            </button>
          ))}
          <p className="text-xs leading-relaxed text-neutral-500">
            Comprovante e lead novo são sempre sugestão. Veja tudo em{" "}
            <Link href="/conversas/ia" className="font-semibold text-neutral-800 underline">
              O que a IA fez
            </Link>
            .
          </p>
        </div>
      </Bloco>

      <BarraSalvar alterado={alterado} salvando={salvando} salvo={salvo} erro={erro} onSalvar={salvar} onDescartar={() => setValor(inicial)} />
    </div>
  );
}
