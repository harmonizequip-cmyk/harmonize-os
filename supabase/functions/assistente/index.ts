// Função "assistente" (Supabase Edge Function): a IA do Harmonize.
//
// Quem chama: a tela /assistente, com o login de quem está no app.
//   { "mensagem": "quem me deve?", "conversa_id": "<uuid opcional>", "cliente_id": "<uuid opcional>" }
// Responde { conversa_id, cliente_id, resposta, whatsapp, planilhas, agendas, gasto_mes_usd }.
// cliente_id amarra uma conversa nova a um cliente (histórico e memórias dele);
// whatsapp traz as mensagens prontas para o botão "Abrir no WhatsApp";
// planilhas traz a consulta e as colunas: a tela roda de novo na hora de
// baixar (dado sempre atual) e monta o .xlsx com o layout da Harmonize;
// agendas traz o período e uma mensagem por cliente: a tela gera a imagem das
// datas livres e mostra "Enviar com imagem" e "Marcar enviado" para cada uma.
//
// Roda com o login de quem pergunta (não usa service_role): a RLS de cada
// tabela vale para a IA igual vale para a tela. A IA lê o banco pela função
// assistente_consultar (só SELECT, transação só leitura) e guarda o que o
// dono ensina em assistente_memoria (geral ou por cliente). Mensagem de
// WhatsApp ela só prepara: quem envia é o dono. Nesta etapa não grava mais nada.
//
// Segredo: ANTHROPIC_API_KEY (Edge Functions > Secrets no painel do Supabase).
// Opcionais: ASSISTENTE_MODELO, ASSISTENTE_LIMITE_MENSAL_USD.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { CONHECIMENTO, CONHECIMENTO_PESSOAL, INSIGHTS } from "./conhecimento.ts";
import { NEUROVENDAS, REESCREVER } from "./neurovendas.ts";
import { validarMensagem, problemasGraves, textoDosProblemas, separarAbordagem, type Checagem } from "./validar-mensagem.ts";

const SITE = "https://harmonize-os.vercel.app";
const CORS = {
  "Access-Control-Allow-Origin": SITE,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MODELO = Deno.env.get("ASSISTENTE_MODELO") || "claude-sonnet-5-5";
const LIMITE_MENSAL_USD = Number(Deno.env.get("ASSISTENTE_LIMITE_MENSAL_USD") || "20");
const MAX_RODADAS = 10; // consultas por pergunta
const MAX_MENSAGENS_HISTORICO = 40;

// US$ por milhão de tokens (entrada, saída, leitura de cache, escrita de cache).
// Estimativa para o "gasto do mês" na tela; a conta oficial é a do console da Anthropic.
const PRECOS: Record<string, [number, number, number, number]> = {
  "claude-sonnet-5-5": [2, 10, 0.2, 2.5],
  "claude-opus-5-5": [5, 25, 0.5, 6.25],
  "claude-haiku-5-5": [1, 5, 0.1, 1.25],
};

type Bloco =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string }; title?: string };
type Mensagem = { role: "user" | "assistant"; content: string | Bloco[] };

// Áreas do seletor (lib/planejamento.ts CATALOGO_AREAS + lib/boneco-corporal.ts CATALOGO_CORPORAL).
const AREAS_CORPORAIS = ["abdomen", "flancos", "bracos", "maos", "costas", "gluteos", "culote", "coxa_interna", "coxa_anterior", "coxa_posterior", "joelhos", "panturrilhas"];
const AREAS_SELETOR = ["pescoco", "papada", "submandibular", "jowls", "arcomandibular", "frontal", "perioral_sup", "perioral_inf", "olhos", "mento", "abdomen", "flancos", "bracos", "maos", "costas", "gluteos", "culote", "coxa_interna", "coxa_anterior", "coxa_posterior", "joelhos", "panturrilhas"];

const FERRAMENTAS = [
  {
    name: "consultar_banco",
    description:
      "Roda uma consulta SELECT (Postgres) no banco do Harmonize, com os direitos de quem está logado, e devolve as linhas em JSON (no máximo 200). Use para qualquer dado: agenda, clientes, locações, pagamentos, financeiro, tarefas, equipamentos.",
    input_schema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "Uma consulta SELECT ou WITH, sem ponto e vírgula." },
        motivo: { type: "string", description: "Em poucas palavras, o que você quer descobrir." },
      },
      required: ["sql"],
    },
  },
  {
    name: "guardar_memoria",
    description:
      "Guarda algo que vale para as próximas conversas. Sem client_id: preferência geral do dono (jeito de escrever, como ele chama as coisas). Com client_id: fato, preferência ou combinado de uma cliente. Frase curta e clara.",
    input_schema: {
      type: "object",
      properties: {
        texto: { type: "string", description: "O que lembrar, em até 300 caracteres." },
        client_id: { type: "string", description: "id da cliente (clients.id), quando a memória é dela." },
      },
      required: ["texto"],
    },
  },
  {
    name: "vincular_cliente",
    description: "Amarra esta conversa a uma cliente (clients.id): o histórico e as memórias dela passam a vir junto.",
    input_schema: {
      type: "object",
      properties: { client_id: { type: "string" } },
      required: ["client_id"],
    },
  },
  {
    name: "ler_dossie_cliente",
    description:
      "Tudo o que existe de uma cliente numa chamada só (cadastro, anotações, memórias, agenda, locações, pagamentos, quanto deve, créditos, lançamentos, tarefas, agendas enviadas, planejamentos, mentorias, histórico e um resumo com totais e ritmo). Use antes de responder sobre uma cliente que não é a da conversa, ou para comparar clientes. A cliente da conversa já vem com o dossiê no contexto.",
    input_schema: {
      type: "object",
      properties: { client_id: { type: "string", description: "id da cliente (clients.id)." } },
      required: ["client_id"],
    },
  },
  {
    name: "guardar_anotacao",
    description:
      "Grava uma anotação com data e hora no histórico da cliente (o mesmo das Anotações da ficha). Use quando ele contar um acontecimento ou informação sobre ela (\"ela vai abrir outra clínica\", \"reclamou do horário\", \"pediu orçamento de 2 dias\"). Preferência ou combinado que vale sempre vai em guardar_memoria.",
    input_schema: {
      type: "object",
      properties: {
        client_id: { type: "string", description: "id da cliente (clients.id)." },
        texto: { type: "string", description: "A anotação, clara e curta, em até 500 caracteres." },
      },
      required: ["client_id", "texto"],
    },
  },
  {
    name: "gerar_planilha",
    description:
      "Prepara uma planilha (.xlsx com o layout da Harmonize) que o dono baixa com um toque. Use quando ele pedir planilha, lista para baixar ou exportar. A consulta pode trazer até 5000 linhas.",
    input_schema: {
      type: "object",
      properties: {
        titulo: { type: "string", description: "Título da planilha, ex.: Clientes que estão devendo." },
        sql: { type: "string", description: "Uma consulta SELECT ou WITH, sem ponto e vírgula, já na ordem certa." },
        colunas: {
          type: "array",
          description: "Colunas na ordem de exibição.",
          items: {
            type: "object",
            properties: {
              campo: { type: "string", description: "Nome da coluna no resultado do SQL." },
              titulo: { type: "string", description: "Cabeçalho em português." },
              tipo: { type: "string", enum: ["texto", "moeda", "data", "inteiro"] },
              total: { type: "boolean", description: "Somar na linha de total (moeda ou inteiro)." },
            },
            required: ["campo", "titulo"],
          },
        },
        grafico: {
          type: "object",
          description: "Opcional: gráfico de barras (ranking) na aba Gráficos.",
          properties: {
            titulo: { type: "string" },
            categoria: { type: "string", description: "Campo do rótulo (ex.: cliente)." },
            valor: { type: "string", description: "Campo numérico (ex.: total)." },
            tipo: { type: "string", enum: ["moeda", "inteiro"] },
          },
          required: ["categoria", "valor"],
        },
      },
      required: ["titulo", "sql", "colunas"],
    },
  },
  {
    name: "preparar_envio_agenda",
    description:
      "Monta o cartão de envio da agenda (imagem das datas livres + mensagem) para várias clientes de uma vez. A tela gera a imagem e mostra, para cada cliente, os botões Enviar com imagem e Marcar enviado. Cada mensagem tem que ser diferente das outras do lote e das que a cliente já recebeu (consulte agenda_envios antes).",
    input_schema: {
      type: "object",
      properties: {
        inicio: { type: "string", description: "Primeiro dia do período (AAAA-MM-DD): dia 1 do mês na abertura, hoje na atualização." },
        fim: { type: "string", description: "Último dia do período (AAAA-MM-DD): o último dia do mês." },
        itens: {
          type: "array",
          description: "Uma entrada por cliente, no máximo 30.",
          items: {
            type: "object",
            properties: {
              client_id: { type: "string" },
              texto: { type: "string", description: "Mensagem que vai junto da imagem, única para esta cliente." },
            },
            required: ["client_id", "texto"],
          },
        },
      },
      required: ["inicio", "fim", "itens"],
    },
  },
  {
    name: "escolher_areas",
    description:
      "Mostra ao Eder o seletor: caixinhas do rosto, campos da papada e o boneco corporal (toque na região). O seletor já monta o planejamento pelas regras e abre no planejador; só volta para você se ele pedir ajuste. Use quando as áreas não estiverem definidas (full face, corporal, 'monta um planejamento').",
    input_schema: {
      type: "object",
      properties: {
        marcadas: {
          type: "array",
          description: "Áreas que já vêm marcadas (sugestão pela queixa).",
          items: { type: "string", enum: [...AREAS_SELETOR] },
        },
        saldo_total: { type: "integer" },
        queixa: { type: "string" },
        paciente: { type: "string" },
      },
      required: ["marcadas"],
    },
  },
  {
    name: "preparar_planejamento",
    description:
      "Monta um planejamento do Planejador HIPRO (distribuição de disparos por área e profundidade) para um paciente. A tela mostra o resumo e o botão que abre o planejador já preenchido. Respeite o saldo e o protocolo do Eder (memórias 'Protocolo HIPRO').",
    input_schema: {
      type: "object",
      properties: {
        client_id: { type: "string", description: "Cliente (profissional) do atendimento, quando houver." },
        calendar_event_id: { type: "string", description: "Atendimento da agenda, quando houver." },
        paciente: { type: "string", description: "Nome do paciente (vazio se não souber)." },
        queixa: { type: "string", description: "Queixa principal." },
        saldo_total: { type: "integer", description: "Saldo total de disparos (sem sessões: o que será distribuído)." },
        sessoes_total: { type: "integer", description: "Quantas sessões o paciente vai fazer (1 a 12). Pergunte sempre." },
        saldo_pacote: { type: "integer", description: "Disparos do pacote inteiro (todas as sessões), ex.: 16000." },
        disparos_sessao: { type: "integer", description: "Disparos desta sessão, ex.: 10000. Distribua só isso; o resto do pacote fica para a próxima." },
        procedimento: { type: "string", description: "Ex.: HIPRO Full Face." },
        observacoes: { type: "string", description: "Observações clínicas / explicação da distribuição." },
        areas: {
          type: "array",
          description: "Áreas com disparos. Cada linha é uma profundidade.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", enum: ["pescoco", "papada", "submandibular", "jowls", "arcomandibular", "olhos", "frontal", "perioral_sup", "perioral_inf"] },
              linhas: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    prof: { type: "string", description: "Profundidade em mm, ex.: 4.5" },
                    direito: { type: "integer", description: "Bilateral: disparos do lado direito." },
                    esquerdo: { type: "integer", description: "Bilateral: disparos do lado esquerdo." },
                    disparos: { type: "integer", description: "Área única (papada): disparos." },
                  },
                  required: ["prof"],
                },
              },
            },
            required: ["id", "linhas"],
          },
        },
        papada_config: {
          type: "object",
          description: "Papada pelo adipômetro (o Eder informa). A função calcula as profundidades e divide os disparos; não mande linhas de papada em 'areas' quando usar isto.",
          properties: {
            adipometro_mm: { type: "number", description: "Medida do adipômetro em mm." },
            profundidades: { type: "integer", description: "Quantas profundidades (1 a 5)." },
            disparos: { type: "integer", description: "Disparos na papada." },
          },
          required: ["adipometro_mm", "profundidades", "disparos"],
        },
        areas_extras: {
          type: "array",
          description: "Áreas manuais (as que não são fixas no planejador): mento, áreas corporais... Terço médio é a área fixa arcomandibular e Pálpebras inferiores e lateral dos olhos é a área fixa olhos (mande em \"areas\", nunca aqui).",
          items: {
            type: "object",
            properties: {
              nome: { type: "string" },
              regiao: { type: "string", enum: ["facial", "corporal"] },
              bilateral: { type: "boolean" },
              quadrantes: { type: "integer", description: "Corporal: quantos quadrantes de 10 x 10 cm (multiplica os disparos)." },
              parte_do_corpo: { type: "string", enum: [...AREAS_CORPORAIS], description: "Corporal: região do boneco (vira a imagem da área no planejador)." },
              linhas: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    prof: { type: "string" },
                    direito: { type: "integer" },
                    esquerdo: { type: "integer" },
                    disparos: { type: "integer", description: "Área única: disparos (no corporal, por quadrante)." },
                  },
                  required: ["prof"],
                },
              },
            },
            required: ["nome", "regiao", "bilateral", "linhas"],
          },
        },
      },
      required: ["saldo_total", "areas"],
    },
  },
  {
    name: "preparar_whatsapp",
    description:
      "Deixa uma mensagem pronta para o dono enviar no WhatsApp da cliente (aparece um botão Abrir no WhatsApp). Não envia nada sozinho.",
    input_schema: {
      type: "object",
      properties: {
        client_id: { type: "string", description: "id da cliente (clients.id)." },
        texto: { type: "string", description: "A mensagem completa, pronta para enviar." },
      },
      required: ["client_id", "texto"],
    },
  },
  {
    name: "esquecer_memoria",
    description: "Apaga uma memória pelo id (listado nas memórias do sistema).",
    input_schema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
];

// Assistente do Pessoal: só consulta, memória, planilha e orçamento.
const FERRAMENTAS_PESSOAL = [
  ...FERRAMENTAS.filter((f) => ["consultar_banco", "guardar_memoria", "esquecer_memoria", "gerar_planilha"].includes(f.name)),
  {
    name: "definir_orcamento",
    description:
      "Define o limite mensal de gasto de uma categoria pessoal (nome exato de categories, scope pessoal, tipo saida). limite 0 remove o orçamento daquela categoria.",
    input_schema: {
      type: "object",
      properties: {
        categoria: { type: "string", description: "Nome da categoria, igual ao cadastro." },
        limite: { type: "number", description: "Limite por mês em reais; 0 remove." },
      },
      required: ["categoria", "limite"],
    },
  },
];

// Áreas fixas do Planejador HIPRO (lib/planejador.ts AREAS_FIXAS; arcomandibular = Terço médio).
const PROF_STD = ["1.5", "2.0", "2.5", "3.0", "3.5", "4.0", "4.5"];
const PROF_PAP = [...PROF_STD, "6.0", "7.0", "8.0", "9.0", "10.0", "11.0", "12.0", "13.0"];
// Papada pelo adipômetro (espelha profundidadesPapada/dividirDisparos de lib/planejamento.ts).
const PROF_PAPADA = [4.5, 6, 7, 8, 9, 10, 11, 12, 13];
function profundidadesPapada(adip: number, quantidade: number): number[] {
  const cabem = PROF_PAPADA.filter((p) => p <= adip / 2);
  const max = cabem.length ? cabem[cabem.length - 1] : 4.5;
  const cands = PROF_PAPADA.filter((p) => p <= max);
  const n = Math.max(1, Math.min(5, Math.round(quantidade) || 1, cands.length));
  if (n === 1) return [max];
  const escolhidas = new Set<number>([4.5, max]);
  for (let i = 1; i < n - 1; i++) {
    const alvo = 4.5 + ((max - 4.5) * i) / (n - 1);
    const livre = cands.filter((p) => !escolhidas.has(p)).sort((a, b) => Math.abs(a - alvo) - Math.abs(b - alvo) || b - a)[0];
    if (livre !== undefined) escolhidas.add(livre);
  }
  return Array.from(escolhidas).sort((a, b) => b - a);
}
function dividirDisparos(total: number, partes: number): number[] {
  if (partes <= 0) return [];
  const base = Math.floor(total / partes / 10) * 10;
  const r = Array(partes).fill(base);
  r[0] += Math.max(0, Math.round(total) - base * partes);
  return r;
}

// Máximo por lado e por profundidade (papada, campo único, aceita a soma dos
// dois lados). Jowls: no máximo 1.500 por lado, só a profundidade 4,5 (dono, 22/10/2026).
// Mínimo por lado e por profundidade (dono, 22/10/2026): Terço médio e Submandibular
// têm de 600 a 1.200 de cada lado. Linha com os dois lados zerados não conta.
const MINIMO_POR_LINHA: Record<string, number> = {
  arcomandibular: 600,
  submandibular: 600,
};

const MAXIMO_POR_LINHA: Record<string, number | null> = {
  pescoco: 1200,
  papada: 2400,
  submandibular: 1200,
  jowls: 1500,
  arcomandibular: 1200,
  olhos: 500,
  frontal: 500,
  perioral_sup: 600,
  perioral_inf: 600,
};
// Áreas que só aceitam UMA profundidade com disparos (espelha MAX_PROFUNDIDADES de lib/planejamento.ts).
const MAX_PROFUNDIDADES: Record<string, number> = { frontal: 1, jowls: 1 };

const AREAS_PLANEJADOR: Record<string, { nome: string; bilateral: boolean; profs: string[] }> = {
  pescoco: { nome: "Pescoço", bilateral: true, profs: PROF_STD },
  papada: { nome: "Papada", bilateral: false, profs: PROF_PAP },
  submandibular: { nome: "Submandibular", bilateral: true, profs: PROF_STD },
  jowls: { nome: "Jowls", bilateral: true, profs: ["4.5"] },
  arcomandibular: { nome: "Terço médio", bilateral: true, profs: PROF_STD },
  olhos: { nome: "Pálpebras inferiores e lateral dos olhos", bilateral: true, profs: PROF_STD },
  frontal: { nome: "Frontal", bilateral: true, profs: ["1.5"] },
  perioral_sup: { nome: "Perioral Superior", bilateral: true, profs: PROF_STD },
  perioral_inf: { nome: "Perioral Inferior", bilateral: true, profs: PROF_STD },
};

// Nome do procedimento pelas áreas (espelha nomeProcedimento de lib/planejamento.ts):
// todas as áreas grandes do rosto = Full Face; papada, submandibular e pescoço somam no nome (ordem do CATALOGO_AREAS).
const ROSTO_GRANDES = ["frontal", "arcomandibular", "jowls"];
const FORA_DO_ROSTO: [string, string][] = [["papada", "Papada"], ["submandibular", "Submandibular"], ["pescoco", "Pescoço"]];
const ID_POR_NOME: Record<string, string> = { "terco medio": "arcomandibular", mento: "mento", olhos: "olhos" };
function nomeDoProcedimento(ids: Set<string>, nomes: string[]): string {
  if (ROSTO_GRANDES.every((id) => ids.has(id))) return ["Full Face", ...FORA_DO_ROSTO.filter(([id]) => ids.has(id)).map(([, n]) => n)].join(" + ");
  return nomes.join(" + ");
}

// Modo Cérebro: só lê o banco e grava insights.
const CATEGORIAS = ["prospeccao", "relacionamento", "vendas", "financeiro", "agenda", "marketing", "operacao"];
const FERRAMENTAS_INSIGHTS = [
  {
    name: "registrar_insights",
    description: "Grava os insights da rodada (de 5 a 7) na tela Cérebro. Uma chamada com todos.",
    input_schema: {
      type: "object",
      properties: {
        itens: {
          type: "array",
          items: {
            type: "object",
            properties: {
              categoria: { type: "string", enum: CATEGORIAS },
              titulo: { type: "string", description: "Frase forte e específica, até 160 caracteres." },
              texto: { type: "string", description: "O que os dados mostram e por que importa (2 a 4 frases)." },
              acao: { type: "string", description: "Próximo passo concreto para esta semana, com mensagem pronta quando for abordagem." },
              evidencia: { type: "string", description: "Números exatos que sustentam, ou 'ideia de mercado, sem dado próprio'." },
              impacto: { type: "integer", enum: [1, 2, 3] },
              client_ids: { type: "array", items: { type: "string" }, description: "Clientes envolvidas (clients.id), até 15." },
            },
            required: ["categoria", "titulo", "texto", "acao", "impacto"],
          },
        },
      },
      required: ["itens"],
    },
  },
];
const FOCOS: Record<string, string> = {
  prospeccao: "Foque em prospecção: como achar e converter clientes novas.",
  relacionamento: "Foque em relacionamento: reativação, fidelização, indicação.",
  vendas: "Foque em vendas: ticket, pacotes, conversão do funil.",
  financeiro: "Foque no financeiro: lucro, custos, recebimento, caixa.",
  agenda: "Foque na agenda: ocupação, dias vazios, rotas, cancelamentos.",
  marketing: "Foque em marketing: conteúdo, posicionamento, eventos, parcerias.",
  operacao: "Foque em operação: deslocamento, equipamentos, rotina do Eder.",
};


// Cérebro (28/10/2026): os números vêm prontos, numa leva só de consultas em paralelo,
// e a IA responde numa chamada única. Antes ela fazia até 8 consultas, uma por vez, e a
// rodada passava de 150 s (limite de tempo da Edge Function no plano gratuito).
const LENTES_INSIGHTS: Record<string, string> = {
  locacoes_por_mes: "select to_char(event_date,'YYYY-MM') mes, count(*) locacoes, round(sum(calculated_value)) faturado, round(avg(calculated_value)) ticket_medio, round(avg(shots)) disparos_medios, count(distinct client_id) clientes from rentals_contabilizaveis where event_date >= current_date - interval '12 months' and event_date <= current_date group by 1 order by 1",
  clientes_que_alugam: "with b as (select client_id, count(*) n, min(event_date) primeira, max(event_date) ultima, round(sum(calculated_value)) faturado from rentals_contabilizaveis where event_date <= current_date group by 1) select c.id client_id, c.name nome, c.city cidade, c.parceiro, b.n locacoes, b.primeira, b.ultima, current_date - b.ultima dias_sem_alugar, case when b.n > 1 then round((b.ultima - b.primeira)::numeric / (b.n - 1)) end ritmo_dias, b.faturado, round(l.lucro_liquido) lucro, (select min(e.date_start) from calendar_events e where e.client_id = c.id and e.status <> 'cancelada' and not e.is_test and e.date_start >= current_date) proxima_reserva from b join clients c on c.id = b.client_id left join clientes_lucro l on l.client_id = c.id order by b.faturado desc",
  funil_leads: "select stage etapa, count(*) leads, round(avg(current_date - created_at::date)) dias_medio_desde_cadastro, count(*) filter (where coalesce(whatsapp,'') = '') sem_whatsapp, count(*) filter (where coalesce(city,'') = '') sem_cidade from clients c where not is_test and not is_client and not exists (select 1 from rentals r where r.client_id = c.id) group by stage order by 2 desc",
  origem_e_conversao: "select coalesce(origem,'(sem origem)') origem, count(*) cadastros, count(*) filter (where exists (select 1 from rentals_contabilizaveis r where r.client_id = c.id)) ja_alugaram from clients c where not is_test group by 1 order by 2 desc",
  indicacoes: "select i.name quem_indicou, count(*) indicadas, count(*) filter (where exists (select 1 from rentals_contabilizaveis r where r.client_id = c.id)) indicadas_que_alugaram from clients c join clients i on i.id = c.indicado_por where not c.is_test group by 1 order by 2 desc",
  cidades: "select coalesce(nullif(trim(city),''),'(sem cidade)') cidade, count(*) cadastros, count(*) filter (where exists (select 1 from rentals_contabilizaveis r where r.client_id = c.id)) clientes_que_alugam from clients c where not is_test group by 1 order by 2 desc limit 30",
  dia_da_semana: "select extract(isodow from event_date)::int dia_semana_1_seg, count(*) locacoes, round(avg(calculated_value)) ticket from rentals_contabilizaveis where event_date >= current_date - interval '12 months' group by 1 order by 1",
  agenda_futura: "select to_char(date_trunc('week', date_start),'YYYY-MM-DD') semana, count(*) filter (where event_type in ('hipro_1','hipro_2')) reservas_hipro, count(*) filter (where rental_id is null) sem_finalizar, count(*) filter (where taxa_status = 'pendente') taxa_pendente from calendar_events where not is_test and status <> 'cancelada' and date_start between current_date and current_date + 60 group by 1 order by 1",
  cancelamentos: "select count(*) filter (where status = 'cancelada') canceladas, count(*) filter (where no_show) nao_compareceu, count(*) filter (where rescheduled) reagendadas, count(*) total from calendar_events where not is_test and event_type in ('hipro_1','hipro_2') and date_start >= current_date - 180",
  recebimento: "select c.name cliente, r.event_date, round(s.saldo) saldo, current_date - r.event_date dias from rentals_situacao_pagamento s join rentals_contabilizaveis r on r.id = s.rental_id join clients c on c.id = r.client_id where s.saldo > 0.5 and r.event_date <= current_date order by s.saldo desc limit 20",
  taxas_de_reserva: "select taxa_status, count(*) eventos, round(sum(coalesce(taxa_valor,0))) valor from calendar_events where not is_test and event_type in ('hipro_1','hipro_2') and date_start >= current_date - 180 group by 1",
  equipamentos: "select q.name equipamento, count(r.id) locacoes_6m, round(avg(r.shots)) disparos_medios from equipments q left join rentals_contabilizaveis r on r.equipment_id = q.id and r.event_date >= current_date - 180 group by 1 order by 1",
  despesas_3m: "select coalesce(k.name,'(sem categoria)') categoria, round(sum(t.amount)) total, count(*) lancamentos from transactions_contabilizaveis t left join categories k on k.id = t.category_id where t.scope = 'harmonize' and t.type = 'saida' and t.date >= current_date - 90 and coalesce(t.cartao_mov,'') <> 'pagamento' and coalesce(k.name,'') not in ('Retiradas','Empréstimo concedido','Pagamento de fatura','Ajuste de saldo') group by 1 order by 2 desc limit 15",
  lucro_por_locacao: "select round(avg(lucro_liquido)) lucro_medio, round(avg(total_despesas)) despesa_media, round(avg(valor_deslocamento)) deslocamento_medio, round(100 * sum(total_despesas) / nullif(sum(valor_total),0), 1) pct_despesas from rentals_lucro where event_date >= current_date - 180",
  campanhas: "select k.nome campanha, k.arquivada, count(e.id) filter (where e.enviado_em is not null) enviados, count(e.id) filter (where e.status = 'respondeu') responderam, count(e.id) filter (where e.status = 'agendou') agendaram, count(e.id) filter (where e.status = 'nao_quer') nao_querem from campanhas k left join campanha_envios e on e.campanha_id = k.id group by k.id, k.nome, k.arquivada order by k.created_at desc limit 10",
  tarefas: "select count(*) filter (where status = 'pendente' and due_date < current_date) atrasadas, count(*) filter (where status = 'pendente' and due_date >= current_date) pendentes_futuras, count(*) filter (where status = 'concluida' and completed_at >= current_date - 30) concluidas_30d from tasks where not is_test",
  conversas_travas: "select x.tipo, x.valor, count(*) vezes from (select 'resultado' tipo, r.resultado valor from conversas_registro r join clients c on c.id = r.client_id where not c.is_test and r.created_at >= now() - interval '90 days' union all select 'objecao', o from conversas_registro r join clients c on c.id = r.client_id, unnest(r.objecoes) o where not c.is_test and r.created_at >= now() - interval '90 days' union all select 'etapa_onde_parou', r.etapa from conversas_registro r join clients c on c.id = r.client_id where not c.is_test and r.created_at >= now() - interval '90 days' and r.etapa is not null and r.resultado <> 'agendou') x group by 1, 2 order by 1, 3 desc",
  conversas_recentes: "select r.client_id, c.name nome, c.is_client cliente, r.created_at::date dia, r.resultado, r.objecoes, r.etapa, r.proximo_passo, left(r.observacao, 160) observacao from conversas_registro r join clients c on c.id = r.client_id where not c.is_test and r.created_at >= now() - interval '60 days' order by r.created_at desc limit 40",
  insights_anteriores: "select categoria, titulo, status, util, created_at::date criado from insights order by created_at desc limit 60",
  motivos_sem_contato: "select a.client_id, c.name nome, a.created_at::date dia, a.texto from cliente_anotacoes a join clients c on c.id = a.client_id where not c.is_test and a.texto like 'Cérebro: não chamei%' and a.created_at >= now() - interval '60 days' order by a.created_at desc limit 40",
  insights_resultado: "select i.categoria, i.titulo, i.util, i.created_at::date criado, x.inicio::date acao_em, case when i.contatos <> '{}'::jsonb then 'fila' else 'fiz' end como, cardinality(x.ids) clientes_medidas, (select count(distinct e.client_id) from calendar_events e where e.client_id = any(x.ids) and not e.is_test and e.status <> 'cancelada' and e.event_type <> 'outros' and e.created_at >= x.inicio and e.created_at < x.inicio + interval '30 days') marcaram, (select round(coalesce(sum(r.calculated_value), 0)) from calendar_events e join rentals_contabilizaveis r on r.id = e.rental_id where e.client_id = any(x.ids) and not e.is_test and e.created_at >= x.inicio and e.created_at < x.inicio + interval '30 days') faturado, current_date - x.inicio::date dias_desde_acao from insights i cross join lateral (select coalesce((select min(t.v::timestamptz) from jsonb_each_text(i.contatos) t(k, v)), i.resolvido_em) inicio, case when i.contatos <> '{}'::jsonb then array(select k::uuid from jsonb_object_keys(i.contatos) k) else i.client_ids end ids) x where x.inicio is not null and i.created_at >= now() - interval '120 days' and (i.status = 'feito' or i.contatos <> '{}'::jsonb) order by x.inicio desc limit 30",
};

async function pacoteDeDados(supabase: SupabaseClient): Promise<string> {
  const pares = await Promise.all(
    Object.entries(LENTES_INSIGHTS).map(async ([nome, sql]) => {
      const { data, error } = await supabase.rpc("assistente_consultar", { p_sql: sql, p_limite: 100 });
      return [nome, error ? { erro: error.message } : data] as const;
    })
  );
  return JSON.stringify(Object.fromEntries(pares));
}

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function hojeSaoPaulo(): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
}

function inicioDoMesIso(): string {
  const [ano, mes] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" })
    .format(new Date())
    .split("-");
  return `${ano}-${mes}-01T00:00:00-03:00`;
}

/**
 * Tira o raciocínio interno (blocos "thinking") das respostas antigas. Ele fica
 * preso ao texto do sistema da pergunta em que nasceu (que tem a hora), e a API
 * recusa a conversa se ele voltar numa pergunta seguinte. Dentro da mesma
 * pergunta (rodadas de consulta) ele continua, porque o sistema é o mesmo.
 */
function semRaciocinio(msgs: Mensagem[]): Mensagem[] {
  const saida: Mensagem[] = [];
  for (const m of msgs) {
    if (m.role !== "assistant" || !Array.isArray(m.content)) {
      saida.push(m);
      continue;
    }
    const blocos = m.content.filter((b) => {
      const t = (b as { type: string }).type;
      return t !== "thinking" && t !== "redacted_thinking";
    });
    saida.push({ role: "assistant", content: blocos.length ? blocos : [{ type: "text", text: "(sem texto)" }] });
  }
  return saida;
}

/** Corta o histórico mantendo o começo numa pergunta de texto (nunca num resultado de ferramenta solto). */
/** Pergunta do dono (texto, ou texto com anexos), e não resultado de ferramenta. */
function ehPergunta(m: Mensagem): boolean {
  if (m.role !== "user") return false;
  if (typeof m.content === "string") return true;
  return !m.content.some((b) => b.type === "tool_result");
}

function recortarHistorico(msgs: Mensagem[]): Mensagem[] {
  if (msgs.length <= MAX_MENSAGENS_HISTORICO) return msgs;
  let i = msgs.length - MAX_MENSAGENS_HISTORICO;
  while (i < msgs.length && !ehPergunta(msgs[i])) i++;
  return msgs.slice(i);
}

// ------------------------------------------------------------
// Anexos (04/12/2026, pedido do dono): foto, print, PDF e arquivos de texto
// (Excel, CSV, Word e .txt chegam já convertidos em texto pelo celular).
// Limites para não gastar muito; imagem e PDF não ficam guardados no
// histórico (só uma marca), e o texto de arquivo fica guardado cortado.
// ------------------------------------------------------------
type Anexo = { tipo: "imagem" | "pdf" | "texto"; nome: string; mime?: string; dados: string };
const MAX_ANEXOS = 3;
const MAX_IMAGEM_B64 = 2_000_000; // ~1,5 MB (a tela já reduz para 1.568 px)
const MAX_PDF_B64 = 4_500_000; // ~3,3 MB
const MAX_TEXTO_ANEXO = 60_000; // caracteres
const MAX_TEXTO_GUARDADO = 2_000;
const IMAGENS_ACEITAS = ["image/jpeg", "image/png", "image/webp", "image/gif"];

function lerAnexos(bruto: unknown): { anexos: Anexo[]; erro?: string } {
  if (!Array.isArray(bruto) || !bruto.length) return { anexos: [] };
  if (bruto.length > MAX_ANEXOS) return { anexos: [], erro: `Mande no máximo ${MAX_ANEXOS} arquivos por pergunta.` };
  const anexos: Anexo[] = [];
  for (const a of bruto as Record<string, unknown>[]) {
    const tipo = a?.tipo;
    const nome = String(a?.nome ?? "arquivo").slice(0, 120);
    const dados = typeof a?.dados === "string" ? a.dados : "";
    if (!dados) return { anexos: [], erro: `O arquivo ${nome} chegou vazio.` };
    if (tipo === "imagem") {
      const mime = String(a?.mime ?? "");
      if (!IMAGENS_ACEITAS.includes(mime)) return { anexos: [], erro: `Formato de imagem não aceito: ${nome}.` };
      if (dados.length > MAX_IMAGEM_B64) return { anexos: [], erro: `A imagem ${nome} é grande demais.` };
      anexos.push({ tipo, nome, mime, dados });
    } else if (tipo === "pdf") {
      if (dados.length > MAX_PDF_B64) return { anexos: [], erro: `O PDF ${nome} é grande demais (até uns 3 MB).` };
      anexos.push({ tipo, nome, dados });
    } else if (tipo === "texto") {
      anexos.push({ tipo, nome, dados: dados.slice(0, MAX_TEXTO_ANEXO) });
    } else return { anexos: [], erro: `Tipo de arquivo não aceito: ${nome}.` };
  }
  return { anexos };
}

function blocosDosAnexos(anexos: Anexo[]): Bloco[] {
  return anexos.map((a): Bloco => {
    if (a.tipo === "imagem") return { type: "image", source: { type: "base64", media_type: a.mime!, data: a.dados } };
    if (a.tipo === "pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: a.dados }, title: a.nome };
    return { type: "text", text: `Arquivo anexado "${a.nome}" (convertido em texto):\n${a.dados}` };
  });
}

/** Para guardar a conversa: imagem e PDF viram uma marca; texto de arquivo fica cortado. */
function semAnexosPesados(msgs: Mensagem[]): Mensagem[] {
  return msgs.map((m) => {
    if (m.role !== "user" || typeof m.content === "string") return m;
    if (!m.content.some((b) => b.type === "image" || b.type === "document" || (b.type === "text" && b.text.startsWith("Arquivo anexado ")))) return m;
    return {
      role: "user",
      content: m.content.map((b): Bloco => {
        if (b.type === "image") return { type: "text", text: "[Imagem anexada: não fica guardada; o que foi lido está na resposta seguinte.]" };
        if (b.type === "document") return { type: "text", text: `[PDF anexado "${b.title ?? "arquivo"}": não fica guardado; o que foi lido está na resposta seguinte.]` };
        if (b.type === "text" && b.text.startsWith("Arquivo anexado ") && b.text.length > MAX_TEXTO_GUARDADO)
          return { type: "text", text: b.text.slice(0, MAX_TEXTO_GUARDADO) + "\n[... resto do arquivo não guardado]" };
        return b;
      }),
    };
  });
}

/** Cópia das mensagens com marca de cache na última, para as rodadas seguintes saírem baratas. */
function comCacheNoFim(msgs: Mensagem[]): unknown[] {
  return msgs.map((m, i) => {
    if (i !== msgs.length - 1) return m;
    const blocos: Bloco[] = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    return {
      role: m.role,
      content: blocos.map((b, j) => (j === blocos.length - 1 ? { ...b, cache_control: { type: "ephemeral" } } : b)),
    };
  });
}

type Whats = { client_id: string; nome: string; telefone: string; texto: string };
type ColunaPedida = { campo: string; titulo: string; tipo?: string; total?: boolean };
type Planilha = {
  titulo: string;
  sql: string;
  colunas: ColunaPedida[];
  grafico?: { titulo?: string; categoria: string; valor: string; tipo?: string };
  linhas: number;
};
type ItemAgenda = { client_id: string; nome: string; telefone: string; texto: string; ultimo_envio: string | null };
type Agenda = { inicio: string; fim: string; itens: ItemAgenda[] };
type PlanejamentoIA = {
  client_id: string | null;
  calendar_event_id: string | null;
  cliente_nome: string | null;
  paciente: string;
  saldo: number;
  total: number;
  resumo: { area: string; total: number }[];
  estado: Record<string, unknown>;
};
type Estado = {
  escopo: "harmonize" | "pessoal";
  clienteId: string | null;
  whatsapp: Whats[];
  planilhas: Planilha[];
  agendas: Agenda[];
  insights: number;
  planejamentos: PlanejamentoIA[];
  orcamentos: number;
  escolhas: { marcadas: string[]; saldo: number | null; queixa: string | null; paciente: string | null }[];
  /** Mensagens de WhatsApp já devolvidas para correção, por cliente (só uma vez). */
  reprovadas: Record<string, number>;
};

const DATA = /^\d{4}-\d{2}-\d{2}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function executarFerramenta(
  supabase: SupabaseClient,
  userId: string,
  nome: string,
  entrada: Record<string, unknown>,
  estado: Estado
): Promise<{ texto: string; erro: boolean }> {
  try {
    if (nome === "consultar_banco") {
      const { data, error } = await supabase.rpc("assistente_consultar", { p_sql: String(entrada.sql ?? "") });
      if (error) return { texto: `Erro na consulta: ${error.message}`, erro: true };
      const linhas = Array.isArray(data) ? data : [];
      let texto = JSON.stringify(linhas.slice(0, 200));
      if (linhas.length > 200) texto += "\n(Mais de 200 linhas: agregue ou filtre melhor.)";
      if (texto.length > 20000) texto = texto.slice(0, 20000) + "\n(Resultado cortado: agregue ou filtre melhor.)";
      return { texto, erro: false };
    }
    if (nome === "guardar_memoria") {
      const texto = String(entrada.texto ?? "").trim().slice(0, 500);
      if (!texto) return { texto: "Texto vazio.", erro: true };
      const clientId = estado.escopo === "pessoal" ? null : entrada.client_id ? String(entrada.client_id) : null;
      if (clientId && !UUID.test(clientId)) return { texto: "client_id inválido.", erro: true };
      const { error } = await supabase
        .from("assistente_memoria")
        .insert({ texto, user_id: userId, client_id: clientId, escopo: estado.escopo });
      if (error) return { texto: `Não guardei: ${error.message}`, erro: true };
      return { texto: clientId ? "Guardado na memória da cliente." : "Guardado.", erro: false };
    }
    if (nome === "gerar_planilha") {
      const sql = String(entrada.sql ?? "");
      const titulo = String(entrada.titulo ?? "Planilha").slice(0, 80);
      const colunas = (Array.isArray(entrada.colunas) ? entrada.colunas : []) as ColunaPedida[];
      if (!colunas.length) return { texto: "Faltaram as colunas.", erro: true };
      const { data, error } = await supabase.rpc("assistente_consultar", { p_sql: sql, p_limite: 5000 });
      if (error) return { texto: `Erro na consulta: ${error.message}`, erro: true };
      const linhas = Array.isArray(data) ? data : [];
      const faltando = colunas.filter((c) => linhas.length && !(c.campo in linhas[0])).map((c) => c.campo);
      if (faltando.length) return { texto: `Campos que o SQL não trouxe: ${faltando.join(", ")}.`, erro: true };
      const grafico = entrada.grafico as Planilha["grafico"] | undefined;
      estado.planilhas.push({ titulo, sql, colunas, ...(grafico?.categoria && grafico?.valor ? { grafico } : {}), linhas: Math.min(linhas.length, 5000) });
      return {
        texto: JSON.stringify({
          ok: true,
          linhas: Math.min(linhas.length, 5000),
          cortada: linhas.length > 5000,
          amostra: linhas.slice(0, 5),
        }),
        erro: false,
      };
    }
    if (nome === "escolher_areas") {
      const validas: string[] = AREAS_SELETOR;
      const marcadas = (Array.isArray(entrada.marcadas) ? entrada.marcadas : []).map(String).filter((x) => validas.includes(x));
      estado.escolhas.push({
        marcadas,
        saldo: Math.max(0, Math.round(Number(entrada.saldo_total) || 0)) || null,
        queixa: entrada.queixa ? String(entrada.queixa).slice(0, 200) : null,
        paciente: entrada.paciente ? String(entrada.paciente).slice(0, 120) : null,
      });
      return { texto: JSON.stringify({ ok: true, marcadas }), erro: false };
    }
    if (nome === "preparar_planejamento") {
      const saldo = Math.max(0, Math.round(Number(entrada.saldo_total) || 0));
      const sessoesTotal = Math.min(12, Math.max(1, Math.round(Number(entrada.sessoes_total) || 1)));
      const saldoPacote = Math.max(0, Math.round(Number(entrada.saldo_pacote) || 0));
      const disparosSessao = Math.max(0, Math.round(Number(entrada.disparos_sessao) || 0));
      const pacote = saldoPacote || saldo;
      const areas = (Array.isArray(entrada.areas) ? entrada.areas : []) as { id?: string; linhas?: Record<string, unknown>[] }[];
      const DATA: Record<string, unknown[]> = {};
      const resumo: { area: string; total: number }[] = [];
      const problemas: string[] = [];
      let total = 0;
      // Papada pelo adipômetro: a conta é fixa, não fica a cargo da IA.
      const pc = entrada.papada_config as { adipometro_mm?: number; profundidades?: number; disparos?: number } | undefined;
      let papadaCalculada = false;
      if (pc && Number(pc.adipometro_mm) > 0 && Number(pc.disparos) > 0) {
        const profs = profundidadesPapada(Number(pc.adipometro_mm), Number(pc.profundidades) || 1);
        const partes = dividirDisparos(Number(pc.disparos), profs.length);
        DATA.papada = profs.map((p, i) => ({ prof: p.toFixed(1), disp: partes[i] }));
        const tot = partes.reduce((x, y) => x + y, 0);
        resumo.push({ area: "Papada", total: tot });
        total += tot;
        papadaCalculada = true;
      }
      for (const a of areas) {
        if (papadaCalculada && String(a.id) === "papada") continue;
        const def = AREAS_PLANEJADOR[String(a.id)];
        if (!def) {
          problemas.push(`área desconhecida: ${a.id}`);
          continue;
        }
        const linhas: unknown[] = [];
        let totArea = 0;
        for (const l of Array.isArray(a.linhas) ? a.linhas : []) {
          const prof = Number(l.prof).toFixed(1);
          if (!def.profs.includes(prof)) {
            problemas.push(`${def.nome}: profundidade ${l.prof} mm não existe`);
            continue;
          }
          const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
          const teto = MAXIMO_POR_LINHA[String(a.id)];
          if (def.bilateral) {
            const d = n(l.direito ?? l.disparos);
            const e = n(l.esquerdo ?? l.disparos);
            if (teto && (d > teto || e > teto)) problemas.push(`${def.nome} ${prof} mm passa do máximo de ${teto} por lado`);
            const minimo = MINIMO_POR_LINHA[String(a.id)];
            if (minimo && d + e > 0 && (d < minimo || e < minimo)) problemas.push(`${def.nome} ${prof} mm fica abaixo do mínimo de ${minimo} por lado (direito ${d}, esquerdo ${e})`);
            linhas.push({ prof, dispD: d, dispE: e });
            totArea += d + e;
          } else {
            const d = n(l.disparos ?? (n(l.direito) + n(l.esquerdo)));
            if (teto && d > teto) problemas.push(`${def.nome} ${prof} mm passa do máximo de ${teto}`);
            linhas.push({ prof, disp: d });
            totArea += d;
          }
        }
        const limiteProf = MAX_PROFUNDIDADES[String(a.id)];
        if (limiteProf) {
          const comDisparo = new Set(
            (linhas as { prof: string; dispD?: number; dispE?: number; disp?: number }[])
              .filter((l) => (l.dispD ?? 0) + (l.dispE ?? 0) + (l.disp ?? 0) > 0)
              .map((l) => l.prof)
          );
          if (comDisparo.size > limiteProf) problemas.push(`${def.nome} só pode ter ${limiteProf} profundidade (${def.profs[0]} mm), mas veio com ${comDisparo.size}`);
        }
        if (linhas.length) {
          DATA[String(a.id)] = linhas;
          resumo.push({ area: def.nome, total: totArea });
          total += totArea;
        }
      }
      // Áreas manuais, no mesmo formato do botão "Adicionar área manual".
      const customAreas: Record<string, unknown>[] = [];
      for (const x of (Array.isArray(entrada.areas_extras) ? entrada.areas_extras : []) as Record<string, unknown>[]) {
        const nomeArea = String(x.nome ?? "").trim().slice(0, 60);
        if (!nomeArea) continue;
        const corporal = x.regiao === "corporal";
        if (!corporal && /p[aá]lpebra|olho|temporal/i.test(nomeArea)) {
          problemas.push(`${nomeArea}: é a área fixa "olhos" (Pálpebras inferiores e lateral dos olhos, até 500 por lado, normalmente 1,5 mm); mande em "areas"`);
          continue;
        }
        const bilateral = !!x.bilateral;
        const quad = corporal ? Math.max(1, Math.round(Number(x.quadrantes) || 1)) : 1;
        const id = `custom_${customAreas.length + 1}`;
        const linhas: unknown[] = [];
        let totArea = 0;
        for (const l of (Array.isArray(x.linhas) ? x.linhas : []) as Record<string, unknown>[]) {
          const prof = Number(l.prof).toFixed(1);
          if (!PROF_PAP.includes(prof)) {
            problemas.push(`${nomeArea}: profundidade ${l.prof} mm não existe`);
            continue;
          }
          const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
          const base: Record<string, unknown> = bilateral
            ? { prof, dispD: n(l.direito ?? l.disparos), dispE: n(l.esquerdo ?? l.disparos) }
            : { prof, disp: n(l.disparos ?? (n(l.direito) + n(l.esquerdo))) };
          if (corporal) {
            base.quad = quad;
            const valores = bilateral ? [base.dispD as number, base.dispE as number] : [base.disp as number];
            if (valores.some((v) => v < 3200 || v > 4000)) problemas.push(`${nomeArea} ${prof} mm: corporal vai de 3.200 a 4.000 por profundidade por quadrante`);
          }
          const soma = bilateral ? (base.dispD as number) + (base.dispE as number) : (base.disp as number);
          totArea += soma * quad;
          linhas.push(base);
        }
        if (!linhas.length) continue;
        const parte = corporal && AREAS_CORPORAIS.includes(String(x.parte_do_corpo)) ? String(x.parte_do_corpo) : "corpo";
        customAreas.push({ id, nome: nomeArea, bilateral, opts: PROF_PAP, regiao: corporal ? "corporal" : "facial", ...(corporal ? { img: `/ferramentas/corpo/${parte}.svg` } : {}) });
        DATA[id] = linhas;
        resumo.push({ area: nomeArea, total: totArea });
        total += totArea;
      }
      if (problemas.length) return { texto: `Corrija e chame de novo: ${problemas.join("; ")}.`, erro: true };
      if (!total) return { texto: "Nenhum disparo distribuído.", erro: true };
      if (disparosSessao && total > disparosSessao) return { texto: `Distribuiu ${total} disparos, acima dos ${disparosSessao} desta sessão. Ajuste.`, erro: true };
      if (pacote && total > pacote) return { texto: `Distribuiu ${total} disparos, acima do saldo de ${pacote}. Ajuste.`, erro: true };
      let clienteNome: string | null = null;
      const clientId = entrada.client_id && UUID.test(String(entrada.client_id)) ? String(entrada.client_id) : null;
      if (clientId) {
        const { data: c } = await supabase.from("clients").select("name, display_name, treatment").eq("id", clientId).maybeSingle();
        if (c) clienteNome = [c.treatment, c.display_name || c.name].filter(Boolean).join(" ");
      }
      const eventId = entrada.calendar_event_id && UUID.test(String(entrada.calendar_event_id)) ? String(entrada.calendar_event_id) : null;
      let data = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
      if (eventId) {
        const { data: ev } = await supabase.from("calendar_events").select("date_start").eq("id", eventId).maybeSingle();
        if (ev?.date_start) data = ev.date_start;
      }
      const txt = (v: unknown, max = 2000) => String(v ?? "").trim().slice(0, max);
      const semAcento = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
      const idsUsados = new Set<string>(Object.keys(DATA).filter((k) => !k.startsWith("custom_")));
      for (const c of customAreas) {
        const nomeC = semAcento(String(c.nome));
        const achado = Object.keys(ID_POR_NOME).find((k) => nomeC.includes(k)) ?? (nomeC.includes("palpebr") ? "olhos" : null);
        if (achado) idsUsados.add(ID_POR_NOME[achado] ?? achado);
      }
      const procedimento = txt(entrada.procedimento, 120) || nomeDoProcedimento(idsUsados, resumo.map((r) => r.area));
      const estadoPlano: Record<string, unknown> = {
        paciente: txt(entrada.paciente, 120),
        data,
        queixa: txt(entrada.queixa, 300),
        profissional: clienteNome ?? "",
        procNome: procedimento,
        saldoTotal: String(pacote || total),
        obs: txt(entrada.observacoes),
        DATA,
        customAreas,
        customSeq: customAreas.length,
        sessoesTotal,
        sessaoAtual: 1,
        sessoesAnteriores: [],
      };
      const plano: PlanejamentoIA = {
        client_id: clientId,
        calendar_event_id: eventId,
        cliente_nome: clienteNome,
        paciente: txt(entrada.paciente, 120),
        saldo: (sessoesTotal > 1 && disparosSessao) || pacote || total,
        total,
        resumo,
        estado: estadoPlano,
      };
      estado.planejamentos.push(plano);
      // O plano inteiro vai no resultado para a tela remontar o cartão ao reabrir a conversa.
      return { texto: JSON.stringify({ ok: true, ...plano }), erro: false };
    }
    if (nome === "registrar_insights") {
      const itens = (Array.isArray(entrada.itens) ? entrada.itens : []).slice(0, 15) as Record<string, unknown>[];
      const linhas = itens
        .map((i) => ({
          user_id: userId,
          categoria: CATEGORIAS.includes(String(i.categoria)) ? String(i.categoria) : "operacao",
          titulo: String(i.titulo ?? "").trim().slice(0, 160),
          texto: String(i.texto ?? "").trim().slice(0, 1500),
          acao: i.acao ? String(i.acao).trim().slice(0, 1200) : null,
          evidencia: i.evidencia ? String(i.evidencia).trim().slice(0, 800) : null,
          impacto: [1, 2, 3].includes(Number(i.impacto)) ? Number(i.impacto) : 2,
          client_ids: (Array.isArray(i.client_ids) ? i.client_ids : []).map(String).filter((id) => UUID.test(id)).slice(0, 15),
        }))
        .filter((l) => l.titulo && l.texto);
      if (!linhas.length) return { texto: "Nenhum insight válido.", erro: true };
      const { error } = await supabase.from("insights").insert(linhas);
      if (error) return { texto: `Não gravei: ${error.message}`, erro: true };
      estado.insights += linhas.length;
      return { texto: `Gravados ${linhas.length} insights.`, erro: false };
    }
    if (nome === "preparar_envio_agenda") {
      const inicio = String(entrada.inicio ?? "");
      const fim = String(entrada.fim ?? "");
      if (!DATA.test(inicio) || !DATA.test(fim) || fim < inicio) return { texto: "Período inválido (use AAAA-MM-DD).", erro: true };
      const pedidos = (Array.isArray(entrada.itens) ? entrada.itens : []).slice(0, 30) as { client_id?: string; texto?: string }[];
      const ids = pedidos.map((i) => String(i.client_id ?? "")).filter((id) => UUID.test(id));
      if (!ids.length) return { texto: "Nenhuma cliente válida.", erro: true };
      const [{ data: clientes }, { data: envios }] = await Promise.all([
        supabase.from("clients").select("id, name, display_name, treatment, whatsapp").in("id", ids),
        supabase.from("agenda_envios").select("client_id, enviado_em").in("client_id", ids).order("enviado_em", { ascending: false }),
      ]);
      const ultimo = new Map<string, string>();
      for (const e of envios ?? []) if (!ultimo.has(e.client_id)) ultimo.set(e.client_id, e.enviado_em);
      const porId = new Map((clientes ?? []).map((c) => [c.id, c]));
      const itens: ItemAgenda[] = [];
      const semWhats: string[] = [];
      const vistos = new Set<string>();
      for (const p of pedidos) {
        const c = porId.get(String(p.client_id ?? ""));
        const texto = String(p.texto ?? "").trim();
        if (!c || !texto || vistos.has(c.id)) continue;
        vistos.add(c.id);
        const nomeC = [c.treatment, c.display_name || c.name].filter(Boolean).join(" ");
        if (!c.whatsapp) {
          semWhats.push(nomeC);
          continue;
        }
        itens.push({ client_id: c.id, nome: nomeC, telefone: c.whatsapp, texto, ultimo_envio: ultimo.get(c.id) ?? null });
      }
      // Duas mensagens iguais no mesmo lote denunciam envio em massa.
      const textos = new Set<string>();
      for (const i of itens) {
        const k = i.texto.toLowerCase().replace(/\s+/g, " ");
        if (textos.has(k)) return { texto: `A mensagem de ${i.nome} repete a de outra cliente. Reescreva diferente.`, erro: true };
        textos.add(k);
      }
      if (!itens.length) return { texto: `Nenhuma cliente com WhatsApp. Sem WhatsApp: ${semWhats.join(", ") || "-"}.`, erro: true };
      estado.agendas.push({ inicio, fim, itens });
      return {
        texto: JSON.stringify({
          ok: true,
          inicio,
          fim,
          itens: itens.map((i) => ({ client_id: i.client_id, nome: i.nome, telefone: i.telefone, ultimo_envio: i.ultimo_envio })),
          sem_whatsapp: semWhats,
        }),
        erro: false,
      };
    }
    if (nome === "ler_dossie_cliente") {
      if (estado.escopo === "pessoal") return { texto: "Dossiê de cliente só existe na Harmonize.", erro: true };
      const clientId = String(entrada.client_id ?? "");
      if (!UUID.test(clientId)) return { texto: "client_id inválido.", erro: true };
      const { data, error } = await supabase.rpc("dossie_cliente", { p_client_id: clientId });
      if (error) return { texto: `Erro ao ler o dossiê: ${error.message}`, erro: true };
      if (!data) return { texto: "Cliente não encontrada.", erro: true };
      return { texto: JSON.stringify(data), erro: false };
    }
    if (nome === "guardar_anotacao") {
      if (estado.escopo === "pessoal") return { texto: "Anotação de cliente só existe na Harmonize.", erro: true };
      const clientId = String(entrada.client_id ?? "");
      const texto = String(entrada.texto ?? "").trim().slice(0, 500);
      if (!UUID.test(clientId)) return { texto: "client_id inválido.", erro: true };
      if (!texto) return { texto: "Anotação vazia.", erro: true };
      const { error } = await supabase.rpc("salvar_anotacao_cliente", { p_client_id: clientId, p_texto: texto, p_origem: "assistente" });
      if (error) return { texto: `Não consegui anotar: ${error.message}`, erro: true };
      return { texto: "Anotação guardada no histórico da cliente.", erro: false };
    }
    if (nome === "vincular_cliente" || nome === "preparar_whatsapp") {
      const clientId = String(entrada.client_id ?? "");
      if (!UUID.test(clientId)) return { texto: "client_id inválido.", erro: true };
      const { data: c, error } = await supabase
        .from("clients")
        .select("id, name, display_name, treatment, whatsapp")
        .eq("id", clientId)
        .maybeSingle();
      if (error || !c) return { texto: "Cliente não encontrada.", erro: true };
      const nomeCliente = [c.treatment, c.display_name || c.name].filter(Boolean).join(" ");
      if (nome === "vincular_cliente") {
        estado.clienteId = c.id;
        const { data: dossie } = await supabase.rpc("dossie_cliente", { p_client_id: c.id });
        return {
          texto: `Conversa amarrada a ${nomeCliente}.` + (dossie ? `\nDossiê dela:\n${JSON.stringify(dossie)}` : ""),
          erro: false,
        };
      }
      const texto = String(entrada.texto ?? "").trim();
      if (!texto) return { texto: "Mensagem vazia.", erro: true };
      // Conferência automática (neurovendas fase 1): regras do guia + dados reais.
      const checagem = [...validarMensagem(texto, { variaveis: null }), ...(await conferirDados(supabase, c.id, texto))];
      const graves = problemasGraves(checagem);
      if (graves.length && !estado.reprovadas[c.id]) {
        estado.reprovadas[c.id] = 1;
        return {
          texto: `A conferência automática recusou a mensagem. Reescreva corrigindo só isto e chame preparar_whatsapp de novo:\n${textoDosProblemas(graves)}`,
          erro: true,
        };
      }
      if (!c.whatsapp) return { texto: `${nomeCliente} não tem WhatsApp no cadastro. Mostre o texto para ele copiar.`, erro: true };
      estado.whatsapp.push({ client_id: c.id, nome: nomeCliente, telefone: c.whatsapp, texto });
      if (!estado.clienteId) estado.clienteId = c.id;
      // O telefone fica no resultado para a tela remontar o botão ao reabrir a conversa.
      const pendentes = checagem.filter((x) => !x.ok).map((x) => x.texto);
      return {
        texto: JSON.stringify({
          ok: true,
          nome: nomeCliente,
          telefone: c.whatsapp,
          ...(pendentes.length ? { conferencia: `Avise o Eder destes pontos da conferência: ${pendentes.join("; ")}` } : {}),
        }),
        erro: false,
      };
    }
    if (nome === "definir_orcamento") {
      if (estado.escopo !== "pessoal") return { texto: "Orçamento só existe no Pessoal.", erro: true };
      const categoria = String(entrada.categoria ?? "").trim();
      const limite = Math.max(0, Number(entrada.limite) || 0);
      if (!categoria) return { texto: "Faltou a categoria.", erro: true };
      const { data: cat } = await supabase
        .from("categories")
        .select("name")
        .eq("scope", "pessoal")
        .eq("type", "saida")
        .ilike("name", categoria)
        .maybeSingle();
      if (!cat) return { texto: `Categoria "${categoria}" não existe entre os gastos pessoais. Confira o nome em categories.`, erro: true };
      const { error } = await supabase.rpc("salvar_orcamento_pessoal", { p_categoria: cat.name, p_limite: limite });
      if (error) return { texto: `Não consegui: ${error.message}`, erro: true };
      estado.orcamentos += 1;
      return { texto: limite > 0 ? `Orçamento de ${cat.name} definido em ${limite}.` : `Orçamento de ${cat.name} removido.`, erro: false };
    }
    if (nome === "esquecer_memoria") {
      const { error } = await supabase.from("assistente_memoria").delete().eq("id", String(entrada.id ?? ""));
      if (error) return { texto: `Não apaguei: ${error.message}`, erro: true };
      return { texto: "Apagado.", erro: false };
    }
    return { texto: `Ferramenta desconhecida: ${nome}`, erro: true };
  } catch (e) {
    return { texto: `Falhou: ${(e as Error).message}`, erro: true };
  }
}

// Botão "Melhorar com neurovendas" (03/12/2026): uma chamada curta, sem conversa
// nem ferramentas, que devolve só o texto reescrito para o dono aprovar.
// Dados reais que a mensagem cita: desconto de indicação e datas oferecidas como livres.
async function conferirDados(supabase: SupabaseClient, clientId: string, texto: string): Promise<Checagem[]> {
  const out: Checagem[] = [];
  const hoje = hojeSaoPaulo();
  try {
    const pcts = [...texto.matchAll(/(\d{1,2})\s*%/g)].map((m) => Number(m[1]));
    if (pcts.length && /indica/i.test(texto)) {
      const { data } = await supabase
        .from("descontos_indicacao")
        .select("percentual")
        .eq("client_id", clientId)
        .is("usado_em", null)
        .gte("valido_ate", hoje);
      const tem = new Set((data ?? []).map((d: { percentual: number }) => Number(d.percentual)));
      const falsos = pcts.filter((p) => !tem.has(p));
      out.push({
        id: "desconto",
        ok: falsos.length === 0,
        nivel: "erro",
        texto: falsos.length ? `Ela não tem desconto de indicação de ${falsos.join("% ou ")}% disponível` : "Desconto confere com o disponível",
      });
    }
    const oferece = /livre|dispon[ií]ve|encaix|separ|vaga/i.test(texto);
    const datas = [...texto.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?!\d)/g)];
    if (oferece && datas.length) {
      const ano = Number(hoje.slice(0, 4));
      const ocupadas: string[] = [];
      for (const m of datas.slice(0, 8)) {
        const dd = m[1].padStart(2, "0"), mm = m[2].padStart(2, "0");
        let iso = `${m[3] ? (m[3].length === 2 ? "20" + m[3] : m[3]) : ano}-${mm}-${dd}`;
        if (!m[3] && iso < hoje) iso = `${ano + 1}-${mm}-${dd}`;
        if (!DATA.test(iso)) continue;
        const [{ data: ev }, { data: bl }] = await Promise.all([
          supabase
            .from("calendar_events")
            .select("id, client_id")
            .in("event_type", ["hipro_1", "hipro_2"])
            .neq("status", "cancelada")
            .eq("is_test", false)
            .lte("date_start", iso)
            .or(`date_end.gte.${iso},and(date_end.is.null,date_start.eq.${iso})`),
          supabase.from("bloqueios_equipamento").select("id").lte("data_inicio", iso).gte("data_fim", iso),
        ]);
        const deOutra = (ev ?? []).some((e: { client_id: string | null }) => e.client_id !== clientId);
        if (deOutra || (bl ?? []).length) ocupadas.push(`${dd}/${mm}`);
      }
      out.push({
        id: "datas",
        ok: ocupadas.length === 0,
        nivel: "erro",
        texto: ocupadas.length ? `Data que não está livre na agenda: ${ocupadas.join(", ")}` : "Datas oferecidas estão livres",
      });
    }
  } catch {
    // Sem conseguir conferir, não bloqueia: o checklist do guia continua valendo.
  }
  return out;
}

async function reescrever(
  supabase: SupabaseClient,
  chave: string,
  userId: string,
  corpo: { texto?: string; situacao?: string; variaveis?: string[]; limite?: number }
): Promise<Response> {
  const texto = String(corpo.texto ?? "").trim().slice(0, 2000);
  if (!texto) return json({ erro: "Escreva a mensagem antes de melhorar." }, 400);
  const variaveis = (Array.isArray(corpo.variaveis) ? corpo.variaveis : [])
    .map((v) => String(v).replace(/[^a-z_]/g, ""))
    .filter(Boolean)
    .slice(0, 12);
  const limite = Math.max(100, Math.min(1200, Math.round(Number(corpo.limite) || 600)));
  const situacao = String(corpo.situacao ?? "").trim().slice(0, 600) || "não informada";

  const { data: usoMes } = await supabase.from("assistente_uso").select("custo_usd").eq("user_id", userId).gte("created_at", inicioDoMesIso());
  const gastoAntes = (usoMes ?? []).reduce((s, u) => s + Number(u.custo_usd), 0);
  if (gastoAntes >= LIMITE_MENSAL_USD)
    return json({ erro: `O assistente chegou ao limite do mês (US$ ${LIMITE_MENSAL_USD.toFixed(2)}).` }, 429);

  const pedido =
    `Situação: ${situacao}\n` +
    `Variáveis permitidas: ${variaveis.length ? variaveis.map((v) => `{${v}}`).join(", ") : "nenhuma (não use chaves)"}\n` +
    `Limite: ${limite} caracteres (mire em até ${Math.min(limite, 600)}).\n\n` +
    `Mensagem do Eder:\n${texto}`;
  const [pe, ps, pcl, pce] = PRECOS[MODELO] ?? PRECOS["claude-sonnet-5-5"];
  let e = 0, sa = 0, cl = 0, ce = 0;
  const mensagens: { role: string; content: string }[] = [{ role: "user", content: pedido }];
  // Uma chamada; se a conferência achar erro grave, uma segunda pedindo a correção.
  async function chamar(): Promise<{ bruto: string } | Response> {
    let r: Response;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": chave, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: MODELO,
          max_tokens: 1500,
          system: [{ type: "text", text: `${NEUROVENDAS}\n\n${REESCREVER}`, cache_control: { type: "ephemeral" } }],
          messages: mensagens,
        }),
      });
    } catch {
      return json({ erro: "A IA não respondeu. Confira a internet e tente de novo." }, 502);
    }
    if (!r.ok) return json({ erro: r.status === 429 ? "A IA está ocupada. Tente em um minuto." : "A IA não respondeu. Tente de novo." }, 502);
    const dados = await r.json();
    const u = dados.usage ?? {};
    e += Number(u.input_tokens ?? 0);
    sa += Number(u.output_tokens ?? 0);
    cl += Number(u.cache_read_input_tokens ?? 0);
    ce += Number(u.cache_creation_input_tokens ?? 0);
    const bruto = ((dados.content ?? []) as { type: string; text?: string }[])
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("")
      .trim();
    return { bruto };
  }
  const limpar = (m: string) => m.trim().replace(/^["“]|["”]$/g, "").slice(0, limite);
  let resp = await chamar();
  if (resp instanceof Response) return resp;
  const primeira = separarAbordagem(resp.bruto);
  let abordagem = primeira.abordagem;
  let saida = limpar(primeira.mensagem);
  const graves = problemasGraves(validarMensagem(saida, { limite, variaveis, original: texto }));
  if (saida && graves.length) {
    mensagens.push({ role: "assistant", content: resp.bruto }, {
      role: "user",
      content: `A conferência automática recusou esta versão:\n${textoDosProblemas(graves)}\nReescreva corrigindo só isso, no mesmo formato.`,
    });
    resp = await chamar();
    if (!(resp instanceof Response)) {
      const nova = separarAbordagem(resp.bruto);
      const limpa = limpar(nova.mensagem);
      if (limpa) {
        abordagem = nova.abordagem ?? abordagem;
        saida = limpa;
      }
    }
  }
  const custo = (e * pe + sa * ps + cl * pcl + ce * pce) / 1_000_000;
  await supabase.from("assistente_uso").insert({
    user_id: userId,
    conversa_id: null,
    modelo: MODELO,
    tokens_entrada: e,
    tokens_saida: sa,
    tokens_cache_leitura: cl,
    tokens_cache_escrita: ce,
    custo_usd: Math.round(custo * 100000) / 100000,
  });
  if (!saida) return json({ erro: "A IA não devolveu texto. Tente de novo." }, 502);
  return json({ texto: saida, abordagem, custo_usd: Math.round(custo * 10000) / 10000 });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);

  const chave = Deno.env.get("ANTHROPIC_API_KEY");
  if (!chave) return json({ erro: "A chave da IA ainda não foi colocada no Supabase (segredo ANTHROPIC_API_KEY)." }, 503);

  const auth = req.headers.get("Authorization") ?? "";
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });

  const { data: usuario } = await supabase.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  const userId = usuario?.user?.id;
  if (!userId) return json({ erro: "Entre no Harmonize de novo." }, 401);

  const { data: perfil } = await supabase
    .from("profiles")
    .select("name, active, somente_leitura, cliente_id")
    .eq("id", userId)
    .maybeSingle();
  if (!perfil?.active || perfil.somente_leitura || perfil.cliente_id) return json({ erro: "Seu acesso não inclui o assistente." }, 403);

  let corpo: { mensagem?: string; anexos?: unknown; conversa_id?: string | null; cliente_id?: string | null; modo?: string; foco?: string; escopo?: string; texto?: string; situacao?: string; variaveis?: string[]; limite?: number };
  try {
    corpo = await req.json();
  } catch {
    return json({ erro: "Pedido inválido." }, 400);
  }
  const pessoal = corpo.escopo === "pessoal";
  if (pessoal) {
    const { data: temAcesso } = await supabase.rpc("has_module_permission", { module: "pessoal" });
    if (!temAcesso) return json({ erro: "Seu acesso não inclui o Pessoal." }, 403);
  }
  const escopo: "harmonize" | "pessoal" = pessoal ? "pessoal" : "harmonize";
  if (!pessoal && corpo.modo === "reescrever") return await reescrever(supabase, chave, userId, corpo);
  const modoInsights = !pessoal && corpo.modo === "insights";
  const pergunta = modoInsights
    ? `Gere uma nova rodada de insights para a Harmonize. ${FOCOS[String(corpo.foco)] ?? "Olhe tudo, de forma ampla."}`
    : String(corpo.mensagem ?? "").trim().slice(0, 4000);
  const { anexos, erro: erroAnexo } = modoInsights ? { anexos: [] as Anexo[] } : lerAnexos(corpo.anexos);
  if (erroAnexo) return json({ erro: erroAnexo }, 400);
  if (!pergunta && !anexos.length) return json({ erro: "Escreva ou fale a pergunta." }, 400);

  // Trava de gasto do mês (além do limite que fica no console da Anthropic).
  const { data: usoMes } = await supabase
    .from("assistente_uso")
    .select("custo_usd")
    .eq("user_id", userId)
    .gte("created_at", inicioDoMesIso());
  const gastoAntes = (usoMes ?? []).reduce((s, u) => s + Number(u.custo_usd), 0);
  if (gastoAntes >= LIMITE_MENSAL_USD) {
    return json(
      { erro: `O assistente chegou ao limite do mês (US$ ${LIMITE_MENSAL_USD.toFixed(2)}). Volta no dia 1º ou aumente o limite.` },
      429
    );
  }

  // Conversa: continua a anterior ou começa uma nova.
  let conversaId = modoInsights ? null : corpo.conversa_id || null;
  let historico: Mensagem[] = [];
  const estado: Estado = { escopo, orcamentos: 0, clienteId: !pessoal && corpo.cliente_id && UUID.test(corpo.cliente_id) ? corpo.cliente_id : null, whatsapp: [], planilhas: [], agendas: [], insights: 0, planejamentos: [], escolhas: [], reprovadas: {} };
  if (conversaId) {
    const { data: conv } = await supabase
      .from("assistente_conversas")
      .select("mensagens, client_id")
      .eq("id", conversaId)
      .eq("escopo", escopo)
      .maybeSingle();
    if (conv) {
      historico = semRaciocinio((conv.mensagens as Mensagem[]) ?? []);
      estado.clienteId = conv.client_id ?? estado.clienteId;
    } else conversaId = null;
  }
  const clienteInicial = estado.clienteId;

  const { data: memorias } = await supabase
    .from("assistente_memoria")
    .select("id, texto")
    .eq("escopo", escopo)
    .is("client_id", null)
    .order("created_at", { ascending: true })
    .limit(100);

  let blocoCliente = "";
  let blocoDossie = "";
  if (estado.clienteId && !pessoal) {
    const [{ data: c }, { data: memCliente }] = await Promise.all([
      supabase
        .from("clients")
        .select("id, name, display_name, treatment, clinic_name, city, state, whatsapp, parceiro, stage, notes")
        .eq("id", estado.clienteId)
        .maybeSingle(),
      supabase
        .from("assistente_memoria")
        .select("id, texto, created_at")
        .eq("client_id", estado.clienteId)
        .order("created_at", { ascending: true })
        .limit(100),
    ]);
    if (c) {
      blocoCliente =
        `\n\nEsta conversa é sobre a cliente ${[c.treatment, c.display_name || c.name].filter(Boolean).join(" ")} ` +
        `(client_id ${c.id}; cadastro: ${c.name}${c.clinic_name ? `, clínica ${c.clinic_name}` : ""}${c.city ? `, ${c.city}${c.state ? "/" + c.state : ""}` : ""}` +
        `${c.parceiro ? ", PARCEIRA (não paga taxa de reserva)" : ""}, etapa ${c.stage}${c.whatsapp ? ", tem WhatsApp" : ", sem WhatsApp no cadastro"}).` +
        (c.notes ? `\nObservações do cadastro: ${String(c.notes).slice(0, 800)}` : "") +
        (memCliente?.length
          ? `\nMemórias desta cliente:\n${memCliente.map((m) => `- [${m.id}] ${m.texto}`).join("\n")}`
          : "\nMemórias desta cliente: nenhuma ainda.") +
        "\nO dossiê dela vem logo abaixo: use-o antes de responder e consulte o banco só para o que não estiver nele.";
      const { data: dossie } = await supabase.rpc("dossie_cliente", { p_client_id: c.id });
      if (dossie) blocoDossie = `Dossiê da cliente ${c.name} (JSON gerado agora; listas trazem os itens mais recentes, o resumo usa tudo):\n${JSON.stringify(dossie)}`;
    }
  }

  let blocoOrcamento = "";
  if (pessoal) {
    const { data: orc } = await supabase.from("orcamentos_pessoais").select("categoria, limite").order("categoria");
    blocoOrcamento = orc?.length
      ? `\nOrçamentos mensais definidos: ${orc.map((o) => `${o.categoria} R$ ${o.limite}`).join("; ")}.`
      : "\nNenhum orçamento mensal definido ainda.";
  }

  const contexto =
    `Agora: ${hojeSaoPaulo()} (horário de Brasília). Quem pergunta: ${perfil.name}.\n` +
    (memorias?.length
      ? `Memórias gerais (o que ele já te ensinou; siga sempre):\n${memorias.map((m) => `- [${m.id}] ${m.texto}`).join("\n")}`
      : "Memórias gerais: nenhuma ainda.") +
    blocoCliente +
    blocoOrcamento;

  const textoPergunta = pergunta || "Veja o que mandei e me diga o que encontrou.";
  const mensagens: Mensagem[] = [
    ...historico,
    anexos.length
      ? { role: "user", content: [...blocosDosAnexos(anexos), { type: "text", text: textoPergunta }] }
      : { role: "user", content: pergunta },
  ];
  const enviar = () => recortarHistorico(mensagens);

  const uso = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
  let resposta = "";

  // Cérebro: tudo precisa caber nos 150 s da Edge Function (plano gratuito); prazo com folga.
  const prazoCerebro = Date.now() + 135_000;
  const blocoDados = modoInsights ? `Dados para os insights (JSON gerado agora pelas consultas do sistema; cada chave é uma lente):\n${await pacoteDeDados(supabase)}` : "";
  // Cérebro: uma chamada; se a IA responder em texto sem gravar, uma segunda pedindo a gravação.
  // (Forçar a ferramenta por tool_choice não é aceito por este modelo: a API devolve 400.)
  const maxRodadas = modoInsights ? 1 : MAX_RODADAS;
  for (let rodada = 0; rodada <= maxRodadas; rodada++) {
    const ultimaRodada = rodada === maxRodadas;
    // Cérebro: corta antes dos 150 s da Edge Function, para a tela receber o motivo de verdade.
    const corte = modoInsights ? new AbortController() : null;
    const restante = prazoCerebro - Date.now();
    if (corte && restante < 15_000)
      return json({ erro: "A IA demorou demais para montar os insights. Tente de novo em alguns minutos." }, 504);
    const relogio = corte ? setTimeout(() => corte.abort(), restante) : null;
    let r: Response;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        signal: corte?.signal,
        method: "POST",
        headers: { "x-api-key": chave, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: MODELO,
          max_tokens: modoInsights ? 12000 : 8000,
          system: [
            { type: "text", text: pessoal ? CONHECIMENTO_PESSOAL : `${CONHECIMENTO}\n\n${NEUROVENDAS}`, cache_control: { type: "ephemeral" } },
            ...(modoInsights ? [{ type: "text", text: INSIGHTS }] : []),
            { type: "text", text: contexto },
            ...(blocoDados ? [{ type: "text", text: blocoDados }] : []),
            ...(blocoDossie && !modoInsights ? [{ type: "text", text: blocoDossie, cache_control: { type: "ephemeral" } }] : []),
          ],
          tools: modoInsights ? FERRAMENTAS_INSIGHTS : pessoal ? FERRAMENTAS_PESSOAL : FERRAMENTAS,
          // Fora do Cérebro, a última rodada é sem ferramentas: responde com o que já tem.
          ...(!modoInsights && ultimaRodada ? { tool_choice: { type: "none" } } : {}),
          messages: comCacheNoFim(enviar()),
        }),
      });
    } catch (e) {
      if (relogio) clearTimeout(relogio);
      if ((e as Error)?.name === "AbortError")
        return json({ erro: "A IA demorou demais para montar os insights. Tente de novo em alguns minutos." }, 504);
      console.error("anthropic fetch", e);
      return json({ erro: "Não consegui falar com a IA agora. Tente de novo." }, 502);
    }
    if (relogio) clearTimeout(relogio);
    if (!r.ok) {
      const txt = await r.text();
      console.error("anthropic", r.status, txt);
      const msg =
        r.status === 401
          ? "A chave da IA não foi aceita. Confira o segredo ANTHROPIC_API_KEY."
          : r.status === 429 || r.status === 529
          ? "A IA está ocupada agora. Tente de novo em instantes."
          : /credit|billing|balance/i.test(txt)
          ? "Acabou o crédito da conta da IA (console da Anthropic)."
          : r.status === 400
          ? `A IA recusou o pedido: ${(() => { try { return String(JSON.parse(txt)?.error?.message ?? "").slice(0, 160); } catch { return ""; } })() || "motivo não informado"}.`
          : "A IA não respondeu. Tente de novo.";
      // Rodadas anteriores desta pergunta já gastaram: registra, senão a trava do mês não as vê.
      if (uso.entrada + uso.saida > 0) {
        const [pe, ps, pcl, pce] = PRECOS[MODELO] ?? PRECOS["claude-sonnet-5-5"];
        const gasto = (uso.entrada * pe + uso.saida * ps + uso.cacheLeitura * pcl + uso.cacheEscrita * pce) / 1_000_000;
        await supabase.from("assistente_uso").insert({
          user_id: userId,
          conversa_id: conversaId,
          modelo: MODELO,
          tokens_entrada: uso.entrada,
          tokens_saida: uso.saida,
          tokens_cache_leitura: uso.cacheLeitura,
          tokens_cache_escrita: uso.cacheEscrita,
          custo_usd: Math.round(gasto * 100000) / 100000,
        });
      }
      return json({ erro: msg }, 502);
    }
    const dados = await r.json();
    uso.entrada += dados.usage?.input_tokens ?? 0;
    uso.saida += dados.usage?.output_tokens ?? 0;
    uso.cacheLeitura += dados.usage?.cache_read_input_tokens ?? 0;
    uso.cacheEscrita += dados.usage?.cache_creation_input_tokens ?? 0;

    const blocos = (dados.content ?? []) as Bloco[];
    mensagens.push({ role: "assistant", content: blocos });

    const usos = blocos.filter((b): b is Extract<Bloco, { type: "tool_use" }> => b.type === "tool_use");
    // Cérebro: aceita a gravação mesmo se a resposta foi cortada no fim (max_tokens), desde que
    // já tenham vindo insights. Sem isso, tenta de novo trocando o pedido (sem deixar um tool_use
    // sem tool_result na conversa, que a API recusa com 400).
    const comItens = usos.some((u) => Array.isArray((u.input as { itens?: unknown[] })?.itens) && ((u.input as { itens?: unknown[] }).itens?.length ?? 0) > 0);
    if (modoInsights && !(usos.length > 0 && (dados.stop_reason === "tool_use" || comItens))) {
      if (ultimaRodada) return json({ erro: "A IA não conseguiu gravar os insights desta vez. Tente de novo em alguns minutos." }, 502);
      mensagens.pop();
      mensagens[mensagens.length - 1] = {
        role: "user",
        content:
          pergunta +
          " Grave já, com a ferramenta registrar_insights, no máximo 5 insights, cada campo curto (texto em 2 frases, acao em até 3 frases), sem texto antes.",
      };
      continue;
    }
    if (dados.stop_reason !== "tool_use" || usos.length === 0) {
      resposta = blocos
        .filter((b): b is Extract<Bloco, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (dados.stop_reason === "refusal") resposta ||= "Não posso ajudar com isso.";
      break;
    }

    const resultados: Bloco[] = [];
    for (const u of usos) {
      const res = await executarFerramenta(supabase, userId, u.name, u.input ?? {}, estado);
      resultados.push({ type: "tool_result", tool_use_id: u.id, content: res.texto, ...(res.erro ? { is_error: true } : {}) });
    }
    mensagens.push({ role: "user", content: resultados });
    if (modoInsights) {
      const falha = resultados.find((x) => x.type === "tool_result" && (x as { is_error?: boolean }).is_error);
      resposta = falha ? "" : `Gravados ${estado.insights} insights.`;
      if (falha) return json({ erro: "A IA respondeu, mas não consegui gravar os insights. Tente de novo." }, 502);
      break;
    }
  }

  if (!resposta) resposta = "Não consegui fechar a resposta. Tente perguntar de outro jeito.";

  const [pe, ps, pcl, pce] = PRECOS[MODELO] ?? PRECOS["claude-sonnet-5-5"];
  const custo = (uso.entrada * pe + uso.saida * ps + uso.cacheLeitura * pcl + uso.cacheEscrita * pce) / 1_000_000;

  // Guarda a conversa inteira (inclusive as consultas, para a IA lembrar do contexto).
  // A rodada do Cérebro não vira conversa: o resultado fica na tabela insights.
  if (modoInsights) {
    // nada a guardar
  } else if (conversaId) {
    await supabase
      .from("assistente_conversas")
      .update({ mensagens: semRaciocinio(semAnexosPesados(mensagens)), client_id: estado.clienteId, updated_at: new Date().toISOString() })
      .eq("id", conversaId);
  } else {
    const base = pergunta || `Arquivo: ${anexos.map((a) => a.nome).join(", ")}`;
    const titulo = base.length > 60 ? base.slice(0, 57) + "..." : base;
    const { data: nova } = await supabase
      .from("assistente_conversas")
      .insert({ user_id: userId, client_id: estado.clienteId, escopo, titulo, mensagens: semRaciocinio(semAnexosPesados(mensagens)) })
      .select("id")
      .single();
    conversaId = nova?.id ?? null;
  }

  await supabase.from("assistente_uso").insert({
    user_id: userId,
    conversa_id: conversaId,
    modelo: MODELO,
    tokens_entrada: uso.entrada,
    tokens_saida: uso.saida,
    tokens_cache_leitura: uso.cacheLeitura,
    tokens_cache_escrita: uso.cacheEscrita,
    custo_usd: Math.round(custo * 100000) / 100000,
  });

  return json({
    conversa_id: conversaId,
    cliente_id: estado.clienteId,
    cliente_mudou: estado.clienteId !== clienteInicial,
    resposta,
    whatsapp: estado.whatsapp,
    planilhas: estado.planilhas,
    agendas: estado.agendas,
    insights_criados: estado.insights,
    orcamentos_alterados: estado.orcamentos,
    planejamentos: estado.planejamentos,
    escolhas_areas: estado.escolhas,
    gasto_mes_usd: Math.round((gastoAntes + custo) * 100) / 100,
  });
});
