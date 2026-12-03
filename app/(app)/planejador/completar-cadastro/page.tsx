import Link from "next/link";
import { ArrowLeft, Eye } from "lucide-react";
import CompletarCadastro from "@/components/CompletarCadastro";

// Prévia para o dono (Configurações > Recursos em teste > "cadastro-portal"):
// o cartão que a cliente vê no portal quando falta a profissão. Nada é gravado.
export default function PreviaCompletarCadastro() {
  return (
    <div className="mx-auto max-w-xl space-y-3 p-4">
      <Link href="/configuracoes?secao=recursos" className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800">
        <ArrowLeft size={15} /> Recursos em teste
      </Link>
      <div className="flex items-start gap-2 rounded-2xl border border-violet-200 bg-violet-50 p-3 text-sm text-violet-800">
        <Eye size={16} className="mt-0.5 flex-shrink-0" />
        <span>Prévia: é assim que a cliente vê ao entrar no portal enquanto não tem profissão no cadastro. Aqui nada é gravado.</span>
      </div>
      <CompletarCadastro inicial={{ profissao: null, especialidade: null }} previa />
    </div>
  );
}
