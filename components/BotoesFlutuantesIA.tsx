"use client";

// Botões flutuantes do Assistente e do Cérebro (pedido do dono, 14/12/2026):
// ficam empilhados acima do "+", no canto de baixo de toda tela, para abrir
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
  if (pessoal ? !podePessoal : !podeVer) return null;

  const botoes = pessoal
    ? [{ href: "/pessoal/assistente", rotulo: "Assistente", Icone: Sparkles }]
    : [
        { href: "/assistente", rotulo: "Assistente", Icone: Sparkles },
        ...(pathname.startsWith("/insights") ? [] : [{ href: "/insights", rotulo: "Cérebro", Icone: Brain }]),
      ];

  // No Pessoal não há "+", então a pilha começa onde ele estaria.
  return (
    <div
      className={`fixed right-[1.125rem] z-20 flex flex-col-reverse items-center gap-3 ${
        pessoal ? "bottom-20 md:bottom-6" : "bottom-[9.25rem] md:bottom-[5.25rem]"
      }`}
    >
      {botoes.map(({ href, rotulo, Icone }) => (
        <Link
          key={href}
          href={href}
          aria-label={rotulo}
          title={rotulo}
          className="flex h-12 w-12 items-center justify-center rounded-full bg-neutral-900 text-white shadow-lg ring-2 ring-white transition hover:brightness-110 active:scale-95"
        >
          <Icone size={22} strokeWidth={2} />
        </Link>
      ))}
    </div>
  );
}
