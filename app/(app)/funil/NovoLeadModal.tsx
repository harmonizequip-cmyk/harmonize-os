"use client";

import { nomeDeExibicaoPadrao } from "@/lib/saudacao";
import CaixaIsencaoTaxa from "@/components/CaixaIsencaoTaxa";
import { useEffect, useState } from "react";
import { BookUser } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import IndicadoPorSelect from "@/components/IndicadoPorSelect";
import { escolherContato, podeEscolherContato } from "@/lib/contatos";
import { DEFAULT_PREFERENCIAS } from "@/lib/preferencias";
import { usePreferencias } from "@/lib/usar-preferencias";
import { extractCityFromAddress, toUpperOrNull, toUpperTrim } from "@/lib/format";

// Exportado para o filtro do Funil usar a mesma lista, em vez de duplicar
// os valores em outro arquivo.
// A lista vem de Configurações (preferencias.listas.origens); este export é o
// padrão, para quem ainda usa a lista fixa.
export const ORIGENS = DEFAULT_PREFERENCIAS.listas.origens.map((o) => ({ value: o.valor, label: o.rotulo }));

/** Origens configuradas no formato { value, label } das telas. */
export function origensParaTela(origens: { valor: string; rotulo: string }[]) {
  return origens.map((o) => ({ value: o.valor, label: o.rotulo }));
}

/** Rótulo de uma origem; se foi removida da lista, o código com a primeira letra maiúscula. */
export function rotuloDaOrigem(origens: { value: string; label: string }[], valor: string | null | undefined): string {
  if (!valor) return "";
  const achada = origens.find((o) => o.value === valor);
  if (achada) return achada.label;
  if (valor === "formulario") return "Formulário";
  const t = valor.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export default function NovoLeadModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const supabase = createClient();
  const preferencias = usePreferencias();
  const origens = origensParaTela(preferencias.listas.origens);
  const [name, setName] = useState("");
  // Tratamento + Nome de exibição alimentam as mensagens automáticas
  // (ex: pedido de confirmação por WhatsApp) em vez do campo "Nome"
  // acima. Um lead pode virar cliente mais tarde sem nunca ter passado
  // por aqui de novo, então já vale coletar isso desde a entrada.
  const [treatment, setTreatment] = useState<"" | "Dr." | "Dra.">("");
  const [displayName, setDisplayName] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [origem, setOrigem] = useState(DEFAULT_PREFERENCIAS.listas.origens[0].valor);
  const [indicadoPor, setIndicadoPor] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [parceiro, setParceiro] = useState(false);
  const [isentoTaxa, setIsentoTaxa] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [temContatos, setTemContatos] = useState(false);

  useEffect(() => {
    setTemContatos(podeEscolherContato());
  }, []);

  async function puxarDosContatos() {
    try {
      const c = await escolherContato();
      if (!c) return;
      if (c.nome) setName(c.nome);
      if (c.telefone) setWhatsapp(c.telefone);
    } catch {
      setError("Não consegui abrir os contatos do celular.");
    }
  }

  async function handleSave() {
    if (!name.trim()) {
      setError("Informe o nome.");
      return;
    }
    setSaving(true);
    setError(null);
    const { error } = await supabase.from("clients").insert({
      name: toUpperTrim(name),
      treatment: treatment || null,
      display_name: displayName.trim() || nomeDeExibicaoPadrao(name) || null,
      whatsapp: whatsapp || null,
      city: toUpperOrNull(city),
      address: toUpperOrNull(address),
      origem,
      indicado_por: origem === "indicacao" ? indicadoPor : null,
      notes: notes || null,
      stage: "lead",
      parceiro,
      isento_taxa: isentoTaxa,
    });
    setSaving(false);
    if (error) {
      setError("Não foi possível salvar. Tente novamente.");
      return;
    }
    onCreated();
  }

  return (
    <div className="fixed inset-0 z-20 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white/90 p-6 shadow-2xl backdrop-blur-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-4 text-lg font-semibold text-neutral-900">Novo lead</h2>

        <div className="space-y-3">
          {temContatos && (
            <button
              type="button"
              onClick={puxarDosContatos}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-brand-teal py-2.5 text-sm font-medium text-brand-teal"
            >
              <BookUser size={16} />
              Puxar dos contatos do celular
            </button>
          )}
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Nome</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-[auto_1fr] gap-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-neutral-600">Tratamento</label>
              <select
                value={treatment}
                onChange={(e) => setTreatment(e.target.value as typeof treatment)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              >
                <option value="">-</option>
                <option value="Dr.">Dr.</option>
                <option value="Dra.">Dra.</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-neutral-600">Nome de exibição</label>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={nomeDeExibicaoPadrao(name) || "Primeiro nome, ex: Camila"}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <p className="-mt-2 text-[11px] text-neutral-400">
            Usados nas mensagens ao cliente. Sem os dois, a mensagem usa uma saudação genérica.
          </p>
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">WhatsApp</label>
            <input
              value={whatsapp}
              onChange={(e) => setWhatsapp(e.target.value)}
              placeholder="(83) 90000-0000"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Cidade</label>
            <input
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Endereço (opcional)</label>
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              onBlur={() => {
                if (!city.trim()) {
                  const detected = extractCityFromAddress(address);
                  if (detected) setCity(detected);
                }
              }}
              placeholder="Rua, número, bairro"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Origem</label>
            <select
              value={origem}
              onChange={(e) => setOrigem(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            >
              {origens.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {origem === "indicacao" && <IndicadoPorSelect value={indicadoPor} onChange={setIndicadoPor} />}
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Observação</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>
          {/* Era "Cobrar taxa de reserva (R$ 250)". Cobrar deixou de ser
              decisão do cadastro: a taxa nasce pendente sozinha quando uma
              data futura é reservada, porque é a data que ela garante. O
              que se decide aqui é o contrário, quem não paga. */}
          <label className="flex items-center gap-2 text-sm text-neutral-600">
            <input
              type="checkbox"
              checked={parceiro}
              onChange={(e) => setParceiro(e.target.checked)}
              className="h-4 w-4 rounded border-neutral-300"
            />
            Parceiro: reserva data sem pagar a taxa
          </label>
          <CaixaIsencaoTaxa compacta checked={isentoTaxa} onChange={setIsentoTaxa} />
        </div>

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <div className="mt-5 flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600"
          >
            Cancelar
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex-1 rounded-xl bg-brand-gradient py-2.5 text-sm font-medium text-white shadow-glow-teal transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60 disabled:hover:brightness-100"
          >
            {saving ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </div>
    </div>
  );
}
