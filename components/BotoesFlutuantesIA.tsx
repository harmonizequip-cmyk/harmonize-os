"use client";

// Botões flutuantes do Assistente e do Cérebro (pedido do dono, 14/12/2026):
// ficam numa cápsula ao lado do "+", no canto de baixo de toda tela, para abrir
// a IA sem passar pelo menu. No Pessoal só o Assistente (o do Pessoal); o
// Cérebro é da Harmonize. Somem na própria tela de cada um, e os dois somem
// no Assistente, para não cobrir o campo da pergunta.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Brain, Sparkles } from "lucide-react";
import { ehEspacoPessoal } from "@/lib/espaco";

export default function BotoesFlutuantesIA({ podeVer, podePessoal }: { podeVer: boolean; podePessoal: boolean }) {
  const pathname = usePathname() ?? "";
  const pessoal = ehEspacoPessoal(pathname);
  if (pathname.startsWith("/assistente") || pathname.startsWith("/pessoal/assistente")) return null;
  // Na Harmonize o Assistente e o Cérebro estão no leque do "+" (pedido do
  // dono, 15/12/2026: a cápsula ao lado do "+" cobria o texto dos cartões).
  if (!pessoal) return null;
  if (!podePessoal) return null;

  const botoes = pessoal
    ? [{ href: "/pessoal/assistente", rotulo: "Assistente", Icone: Sparkles }]
    : [
        { href: "/assistente", rotulo: "Assistente", Icone: Sparkles },
        ...(pathname.startsWith("/insights") ? [] : [{ href: "/insights", rotulo: "Cérebro", Icone: Brain }]),
      ];

  // Uma cápsula branca ao lado do "+", na mesma altura dele (pedido do dono,
  // 14/12/2026: empilhados acima do "+" cobriam o texto dos cartões). No
  // Pessoal não há "+", então ela fica no canto.
  return (
    <div
      className={`fixed z-20 flex items-center gap-1 rounded-full border border-neutral-200 bg-white/95 p-1 shadow-lg backdrop-blur ${
        pessoal ? "bottom-[5.25rem] right-4 md:bottom-[1.75rem]" : "bottom-[5.25rem] right-[5.25rem] md:bottom-[1.75rem]"
      }`}
    >
      {botoes.map(({ href, rotulo, Icone }) => (
        <Link
          key={href}
          href={href}
          aria-label={rotulo}
          title={rotulo}
          className={`flex h-10 w-10 items-center justify-center rounded-full transition active:scale-95 ${
            rotulo === "Cérebro" ? "bg-violet-50 text-violet-600" : "bg-teal-50 text-teal-700"
          }`}
        >
          <Icone size={21} strokeWidth={2} />
        </Link>
      ))}
    </div>
  );
}
