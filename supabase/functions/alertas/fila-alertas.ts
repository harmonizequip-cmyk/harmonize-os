// Avisos da fila de datas para o celular (13/12/2026, pedido do dono: "manda
// os avisos da fila também no celular"). Mesma conta da tela /agenda/fila e do
// Dashboard (lib/carregar-fila-datas.ts + alertasDaFila), feita aqui a partir
// das linhas cruas do banco, sem depender de outras partes do app, porque a
// função "alertas" (Supabase) usa uma cópia deste arquivo:
// supabase/functions/alertas/fila-alertas.ts (o teste confere que é igual,
// trocando só os imports "./x" por "./x.ts").

import { aplicarPrazos, filaCompleta, ofertasDasAnotacoes, type AnotacaoFila, type Oferta, type PessoaComPrazo, type PosicaoFila, type ReservaFila } from "./fila-datas.ts";
import { alertasDaFila, avisosListaEspera, avisosOutrasDatas, clienteAvisada, DIAS_CHEGANDO, DIAS_PASSOU, type AlertasFila } from "./lista-espera.ts";

export interface ClienteAlerta {
  id: string;
  name: string | null;
  display_name: string | null;
  is_test: boolean;
}

export interface DadosFilaAlerta {
  /** cliente_anotacoes dos últimos 180 dias (fora campanha e indicação). */
  anotacoes: AnotacaoFila[];
  /** Reservas de HIPRO (não canceladas, fora teste) criadas nos últimos 180 dias. */
  reservas: ReservaFila[];
  /** pedidos_data respondidos "disponivel". */
  pedidosLivres: { client_id: string; datas: string[]; respondido_em: string }[];
  clientes: ClienteAlerta[];
  /** Atendimentos de HIPRO (não cancelados, fora teste). */
  eventos: { date_start: string; date_end: string | null; event_type: string | null }[];
  bloqueios: { data_inicio: string; data_fim: string }[];
}

export type PessoaAlertaFila = PessoaComPrazo<PosicaoFila> & {
  cliente: ClienteAlerta;
  naoAvisada: boolean;
  outrasDatasEm: string | null;
};

/** Pedido feito pelo "Anotar interesse" (igual a lib/carregar-fila-datas.ts). */
const PELO_ANOTAR = /^\s*interesse em data \(lista de espera/i;

function somar(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Dia que dá para atender: os dois HIPROs livres, ou só um livre fora domingo (regra de situacaoDaData). */
export function diaAtendivel(dia: string, hoje: string, eventos: DadosFilaAlerta["eventos"], bloqueios: DadosFilaAlerta["bloqueios"]): boolean {
  if (dia <= hoje) return false;
  if (bloqueios.some((b) => b.data_inicio <= dia && b.data_fim >= dia)) return false;
  const ocupado = (tipo: string) =>
    eventos.some((e) => e.event_type === tipo && e.date_start <= dia && (e.date_end && e.date_end > e.date_start ? e.date_end : e.date_start) >= dia);
  const h1 = ocupado("hipro_1");
  const h2 = ocupado("hipro_2");
  if (!h1 && !h2) return true;
  if (h1 && h2) return false;
  return new Date(`${dia}T12:00:00Z`).getUTCDay() !== 0;
}

export function alertasDaFilaPelosDados(d: DadosFilaAlerta, hoje: string, agora: string): AlertasFila<PessoaAlertaFila> {
  const ofertas: Oferta[] = ofertasDasAnotacoes(d.anotacoes);
  for (const p of d.pedidosLivres) for (const data of p.datas) ofertas.push({ client_id: p.client_id, data, em: p.respondido_em, tipo: "oferta" });
  const { filas } = filaCompleta(d.anotacoes, hoje, d.reservas, somar(hoje, -(DIAS_PASSOU + 1)));
  const avisosLista = avisosListaEspera(d.anotacoes);
  const avisosOutras = avisosOutrasDatas(d.anotacoes);
  const clientes = new Map(d.clientes.map((c) => [c.id, c]));
  const valido = (p: PosicaoFila) => clientes.has(p.clientId) && !clientes.get(p.clientId)!.is_test;
  const datas = [...filas.keys()]
    .sort()
    .map((data) => ({
      data,
      atende: diaAtendivel(data, hoje, d.eventos, d.bloqueios),
      fila: aplicarPrazos(data, (filas.get(data) ?? []).filter(valido), ofertas, agora).map((p) => ({
        ...p,
        cliente: clientes.get(p.clientId)!,
        naoAvisada: PELO_ANOTAR.test(p.texto) && !clienteAvisada({ clientId: p.clientId, data, pediuEm: p.pediuEm, ofertaEm: p.ofertaEm }, avisosLista),
        outrasDatasEm: avisosOutras.get(`${p.clientId}|${data}`) ?? null,
      })),
    }))
    .filter((x) => x.fila.length > 0);
  return alertasDaFila(
    datas.filter((x) => x.data > hoje),
    datas.filter((x) => x.data < hoje),
    hoje,
    somar(hoje, DIAS_CHEGANDO)
  );
}

export interface AvisoFilaCelular {
  title: string;
  body: string;
  url: string;
  tag: string;
}

const URL_FILA = "/agenda/fila#avisos-fila";

function dm(d: string) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

function nome(c: ClienteAlerta) {
  return c.display_name || c.name || "Uma cliente";
}

/** Até 3 avisos (um por tipo), com o mesmo texto do Dashboard, todos levando ao "O que fazer agora" da fila. */
export function avisosCelularDaFila(a: AlertasFila<PessoaAlertaFila>, hoje: string): AvisoFilaCelular[] {
  const saida: AvisoFilaCelular[] = [];
  if (a.liberadas.length > 0) {
    const l = a.liberadas[0];
    const n = a.liberadas.length;
    saida.push({
      title: n === 1 ? `Dia ${dm(l.data)} está livre: é a vez de ${nome(l.pessoa.cliente)}` : `${n} datas pedidas estão livres`,
      body:
        n === 1
          ? "Avise que está livre: ela tem 24 h para pagar a taxa."
          : a.liberadas.map((x) => `${dm(x.data)}: ${nome(x.pessoa.cliente)}`).join("\n") + "\nAvise quem é a vez (24 h para pagar a taxa).",
      url: URL_FILA,
      tag: `fila-liberada-${hoje}`,
    });
  }
  if (a.chegando.length > 0) {
    const pessoas = a.chegando.flatMap((x) => x.pessoas);
    const c = a.chegando[0];
    saida.push({
      title:
        pessoas.length === 1
          ? `${nome(c.pessoas[0].cliente)} espera o dia ${dm(c.data)}, que continua sem vaga`
          : `${pessoas.length} pessoas esperando datas que estão chegando sem vaga`,
      body: "Ofereça outra data antes que ela fique sem atendimento.",
      url: URL_FILA,
      tag: `fila-chegando-${hoje}`,
    });
  }
  if (a.passaram.length > 0) {
    const pessoas = a.passaram.flatMap((x) => x.pessoas);
    const p0 = a.passaram[0];
    saida.push({
      title: pessoas.length === 1 ? `O dia ${dm(p0.data)} passou e ${nome(p0.pessoas[0].cliente)} ficou sem vaga` : `${pessoas.length} pessoas ficaram sem a data que pediram`,
      body: "Ofereça as próximas datas livres.",
      url: URL_FILA,
      tag: `fila-passou-${hoje}`,
    });
  }
  return saida;
}
