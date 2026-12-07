import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  agruparPorDia,
  esperandoResposta,
  filtrarConversas,
  formatarTelefone,
  horaNaLista,
  mesmoTelefone,
  nomeDaConversa,
  ordenarConversas,
  previaMensagem,
  rotuloDia,
  tempoDaJanela,
  type ConversaWa,
} from "./whatsapp";
import {
  caminhoMidiaRecebida,
  chaveTelefone,
  corpoEnvio,
  ehUrlTelnyx,
  extensaoDoMime,
  fimDaJanela,
  janelaAberta,
  normalizarEvento,
  telefoneE164,
  verificarAssinatura,
} from "./whatsapp-telnyx";

// Exemplos no formato da especificação da Telnyx (OpenAPI v2, webhooks
// inboundMessage, whatsappMessageEcho, deliveryUpdate e whatsappAccountUpdate).
const recebidaTexto = {
  data: {
    record_type: "event",
    id: "bf6307bd-884d-4c1f-b6ea-c62b8c495d3c",
    event_type: "message.received",
    occurred_at: "2026-12-07T13:10:02.574Z",
    payload: {
      record_type: "message",
      direction: "inbound",
      id: "7ee4241c-f127-47e5-9c34-3aac291f8058",
      type: "WHATSAPP",
      messaging_profile_id: "0f512bda-ae1e-4597-8e11-e5f5686b97d3",
      organization_id: "b448f9cc-a842-4784-98e9-03c1a5872950",
      from: { phone_number: "+558498765432", carrier: "", line_type: "" },
      to: "+558332221111",
      body: {
        from: "+558498765432",
        id: "7ee4241c-f127-47e5-9c34-3aac291f8058",
        foreign_id: "wamid.HBgMNTU4NDk4NzY1NDMyFQIAEhgg",
        timestamp: "1796649000",
        type: "text",
        text: { body: "Oi! Tem data livre dia 15?" },
        contacts: [{ profile: { name: "Ana Clínica" }, wa_id: "558498765432" }],
      },
      media: [],
      received_at: "2026-12-07T13:10:02.574Z",
      errors: [],
    },
  },
};

const recebidaImagem = {
  data: {
    record_type: "event",
    id: "c1",
    event_type: "message.received",
    occurred_at: "2026-12-07T13:12:00.000Z",
    payload: {
      direction: "inbound",
      id: "img-1",
      type: "WHATSAPP",
      from: { phone_number: "+558498765432" },
      to: "+558332221111",
      body: {
        from: "+558498765432",
        id: "img-1",
        foreign_id: "wamid.IMG",
        timestamp: "1796649120",
        type: "image",
        image: { id: "1234567890", mime_type: "image/jpeg", sha256: "abc", caption: "Comprovante" },
      },
      media: [{ url: "https://media.telnyx.com/whatsapp/abc.jpg", content_type: "image/jpeg", size: 120000 }],
      errors: [],
    },
  },
};

const recebidaAudio = {
  data: {
    event_type: "message.received",
    occurred_at: "2026-12-07T13:13:00.000Z",
    payload: {
      id: "aud-1",
      type: "WHATSAPP",
      from: { phone_number: "+558498765432" },
      body: { from: "+558498765432", foreign_id: "wamid.AUD", timestamp: "1796649180", type: "audio", audio: { id: "999", mime_type: "audio/ogg; codecs=opus", voice: true } },
    },
  },
};

const eco = {
  data: {
    record_type: "event",
    id: "4f923db9-186f-4c6a-9a14-0b6d46e31d77",
    event_type: "message.echo",
    occurred_at: "2026-12-07T13:15:30.000Z",
    payload: {
      record_type: "message",
      direction: "outbound",
      origin: "whatsapp_business_app",
      id: "c7b87bc9-d220-4b2c-916a-83c11ef9821f",
      type: "WHATSAPP",
      from: { phone_number: "+558332221111", carrier: "", line_type: "" },
      to: "+558498765432",
      body: {
        from: "+558498765432",
        id: "c7b87bc9-d220-4b2c-916a-83c11ef9821f",
        foreign_id: "wamid.HBgLMTg2NTU1NTAwMDEFQIAERgSODQ2",
        timestamp: "1796649330",
        type: "text",
        text: { body: "Tem sim, dia 15 está livre." },
      },
      tags: [],
      cost: { amount: null, currency: null },
      received_at: "2026-12-07T13:15:29.000Z",
      errors: [],
    },
  },
};

function status(evento: string, s?: string, errors: unknown[] = []) {
  return {
    data: {
      event_type: evento,
      payload: { id: "40385f64-5717-4562-b3fc-2c963f66afa6", type: "WHATSAPP", direction: "outbound", to: s ? [{ phone_number: "+558498765432", status: s }] : [], errors },
    },
  };
}

describe("normalizarEvento", () => {
  it("lê a mensagem de texto recebida", () => {
    const e = normalizarEvento(recebidaTexto);
    expect(e).toMatchObject({
      evento: "mensagem",
      direcao: "entrada",
      origem: "cliente",
      telnyxId: "7ee4241c-f127-47e5-9c34-3aac291f8058",
      wamid: "wamid.HBgMNTU4NDk4NzY1NDMyFQIAEhgg",
      contato: "+558498765432",
      telefone: "558498765432",
      nomePerfil: "Ana Clínica",
      tipo: "texto",
      texto: "Oi! Tem data livre dia 15?",
      midia: null,
    });
    if (e.evento === "mensagem") expect(e.enviadaEm).toBe(new Date(1796649000 * 1000).toISOString());
  });

  it("lê a foto com legenda e o link da mídia", () => {
    const e = normalizarEvento(recebidaImagem);
    expect(e).toMatchObject({
      evento: "mensagem",
      tipo: "imagem",
      texto: "Comprovante",
      midia: { url: "https://media.telnyx.com/whatsapp/abc.jpg", id: "1234567890", mime: "image/jpeg", tamanho: 120000 },
    });
  });

  it("áudio sem link fica com o id da mídia", () => {
    const e = normalizarEvento(recebidaAudio);
    expect(e).toMatchObject({ tipo: "audio", texto: null, midia: { url: null, id: "999", mime: "audio/ogg; codecs=opus" } });
  });

  it("eco do celular: saída, origem celular, a pessoa é o payload.to", () => {
    const e = normalizarEvento(eco);
    expect(e).toMatchObject({
      evento: "mensagem",
      direcao: "saida",
      origem: "celular",
      contato: "+558498765432",
      telefone: "558498765432",
      nomePerfil: null,
      texto: "Tem sim, dia 15 está livre.",
      wamid: "wamid.HBgLMTg2NTU1NTAwMDEFQIAERgSODQ2",
    });
  });

  it("pessoa que esconde o número: usa o identificador do WhatsApp", () => {
    const e = normalizarEvento({
      data: { event_type: "message.received", payload: { id: "x", type: "WHATSAPP", from: { phone_number: "" }, body: { from: "", from_user_id: "BR.1349120865", type: "text", text: { body: "oi" } } } },
    });
    expect(e).toMatchObject({ evento: "mensagem", contato: "BR.1349120865", telefone: null });
  });

  it("situação das mensagens mandadas", () => {
    expect(normalizarEvento(status("message.sent", "sent"))).toEqual({ evento: "status", telnyxId: "40385f64-5717-4562-b3fc-2c963f66afa6", status: "enviada", erro: null });
    expect(normalizarEvento(status("message.finalized", "delivered"))).toMatchObject({ status: "entregue" });
    expect(normalizarEvento(status("message.read"))).toMatchObject({ status: "lida" });
    expect(normalizarEvento(status("message.finalized", "delivery_failed", [{ code: "40008", title: "Undeliverable" }]))).toMatchObject({
      status: "falhou",
      erro: "40008 · Undeliverable",
    });
  });

  it("edição, mensagem apagada e conta", () => {
    expect(
      normalizarEvento({ data: { event_type: "message.received", payload: { type: "WHATSAPP", body: { type: "edit", edit: { original_message_id: "wamid.A", message: { type: "text", text: { body: "novo" } } } } } } })
    ).toEqual({ evento: "edicao", original: "wamid.A", texto: "novo" });
    expect(normalizarEvento({ data: { event_type: "message.received", payload: { type: "WHATSAPP", body: { type: "revoke", revoke: { original_message_id: "wamid.B" } } } } })).toEqual({
      evento: "apagada",
      original: "wamid.B",
    });
    expect(
      normalizarEvento({ data: { event_type: "whatsapp.account.update", payload: { record_type: "whatsapp_account", waba_id: "106540352242922", event: "ACCOUNT_OFFBOARDED" } } })
    ).toEqual({ evento: "conta", acao: "ACCOUNT_OFFBOARDED", waba: "106540352242922" });
  });

  it("ignora SMS, eventos desconhecidos e lixo", () => {
    expect(normalizarEvento({ data: { event_type: "message.received", payload: { type: "SMS", text: "oi", from: { phone_number: "+1" } } } }).evento).toBe("ignorado");
    expect(normalizarEvento({ data: { event_type: "call.initiated", payload: {} } }).evento).toBe("ignorado");
    expect(normalizarEvento(null).evento).toBe("ignorado");
    expect(normalizarEvento({ data: { event_type: "message.received", payload: { type: "WHATSAPP", body: { type: "text" } } } }).evento).toBe("ignorado");
  });

  it("tipo desconhecido vira outro sem perder o texto; botão e localização", () => {
    const base = { event_type: "message.received", payload: { id: "b", type: "WHATSAPP", from: { phone_number: "+558498765432" } } };
    expect(normalizarEvento({ data: { ...base, payload: { ...base.payload, body: { type: "button", button: { text: "Quero" } } } } })).toMatchObject({ tipo: "outro", texto: "Quero" });
    expect(
      normalizarEvento({ data: { ...base, payload: { ...base.payload, body: { type: "location", location: { latitude: -7.1, longitude: -34.8, name: "Clínica" } } } } })
    ).toMatchObject({ tipo: "localizacao", texto: "Clínica · -7.1, -34.8" });
  });
});

describe("telefone e janela", () => {
  it("chave do telefone com e sem o 9 e com ou sem 55", () => {
    expect(chaveTelefone("+5584998765432")).toBe("8498765432");
    expect(chaveTelefone("558498765432")).toBe("8498765432");
    expect(chaveTelefone("(84) 99876-5432")).toBe("8498765432");
    expect(chaveTelefone("+13125551234")).toBe("1325551234");
    expect(chaveTelefone("123")).toBeNull();
    expect(mesmoTelefone("84 99876-5432", "+558498765432")).toBe(true);
    expect(mesmoTelefone("84 99876-5433", "+558498765432")).toBe(false);
  });

  it("E.164", () => {
    expect(telefoneE164("(84) 99876-5432")).toBe("+5584998765432");
    expect(telefoneE164("+558498765432")).toBe("+558498765432");
    expect(telefoneE164("abc")).toBeNull();
  });

  it("janela de 24 h", () => {
    expect(fimDaJanela("2026-12-07T10:00:00Z")).toBe("2026-12-08T10:00:00.000Z");
    const agora = new Date("2026-12-07T20:00:00Z");
    expect(janelaAberta("2026-12-08T10:00:00Z", agora)).toBe(true);
    expect(janelaAberta("2026-12-07T19:59:00Z", agora)).toBe(false);
    expect(janelaAberta(null, agora)).toBe(false);
    expect(tempoDaJanela("2026-12-08T10:00:00Z", agora)).toBe("fecha em 14 h");
    expect(tempoDaJanela("2026-12-07T20:30:00Z", agora)).toBe("fecha em 30 min");
    expect(tempoDaJanela("2026-12-07T19:00:00Z", agora)).toBeNull();
  });
});

describe("assinatura do webhook", () => {
  async function par() {
    const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
    return { k, pub: Buffer.from(pub).toString("base64") };
  }
  async function assinar(k: CryptoKeyPair, ts: string, corpo: string) {
    const s = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, k.privateKey, new TextEncoder().encode(`${ts}|${corpo}`)));
    return Buffer.from(s).toString("base64");
  }

  it("aceita a assinatura certa e recusa corpo mexido, carimbo velho e chave errada", async () => {
    const { k, pub } = await par();
    const corpo = JSON.stringify(recebidaTexto);
    const ts = "1796649000";
    const agoraMs = 1796649000 * 1000 + 60_000;
    const assinatura = await assinar(k, ts, corpo);
    expect(await verificarAssinatura({ corpo, timestamp: ts, assinatura, chavePublica: pub, agoraMs })).toEqual({ ok: true });
    expect((await verificarAssinatura({ corpo: corpo + " ", timestamp: ts, assinatura, chavePublica: pub, agoraMs })).ok).toBe(false);
    expect(await verificarAssinatura({ corpo, timestamp: ts, assinatura, chavePublica: pub, agoraMs: agoraMs + 10 * 60_000 })).toEqual({ ok: false, motivo: "carimbo vencido" });
    const outra = await par();
    expect((await verificarAssinatura({ corpo, timestamp: ts, assinatura, chavePublica: outra.pub, agoraMs })).ok).toBe(false);
    expect(await verificarAssinatura({ corpo, timestamp: null, assinatura, chavePublica: pub, agoraMs })).toEqual({ ok: false, motivo: "sem assinatura" });
    expect((await verificarAssinatura({ corpo, timestamp: ts, assinatura: "!!!", chavePublica: pub, agoraMs })).ok).toBe(false);
  });
});

describe("mídia e envio", () => {
  it("extensão, caminho e link da Telnyx", () => {
    expect(extensaoDoMime("audio/ogg; codecs=opus")).toBe("ogg");
    expect(extensaoDoMime(null, "contrato.PDF")).toBe("pdf");
    expect(extensaoDoMime("application/x-desconhecido")).toBe("bin");
    expect(caminhoMidiaRecebida("c1", "m1", "image/jpeg", null)).toBe("recebidas/c1/m1.jpg");
    expect(ehUrlTelnyx("https://media.telnyx.com/a.jpg")).toBe(true);
    expect(ehUrlTelnyx("https://telnyx.com.golpe.io/a.jpg")).toBe(false);
    expect(ehUrlTelnyx("http://media.telnyx.com/a.jpg")).toBe(false);
  });

  it("corpo do envio", () => {
    expect(corpoEnvio({ de: "+558332221111", para: "+558498765432", tipo: "texto", texto: "Oi" })).toEqual({
      from: "+558332221111",
      to: "+558498765432",
      type: "WHATSAPP",
      whatsapp_message: { type: "text", text: { body: "Oi", preview_url: true } },
    });
    expect(corpoEnvio({ de: "a", para: "b", tipo: "documento", texto: "Contrato", link: "https://x/y.pdf", nomeArquivo: "contrato.pdf" }).whatsapp_message).toEqual({
      type: "document",
      document: { link: "https://x/y.pdf", caption: "Contrato", filename: "contrato.pdf" },
    });
  });
});

describe("tela", () => {
  const base: ConversaWa = {
    id: "1",
    contato: "+558498765432",
    telefone: "558498765432",
    client_id: null,
    nome_perfil: "Ana",
    ultima_mensagem: "Oi",
    ultima_tipo: "texto",
    ultima_direcao: "entrada",
    ultima_em: "2026-12-07T10:00:00Z",
    nao_lidas: 0,
    janela_ate: null,
    arquivada: false,
    created_at: "2026-12-01T10:00:00Z",
  };

  it("prévia sem emoji", () => {
    expect(previaMensagem("texto", "Oi")).toBe("Oi");
    expect(previaMensagem("audio", null)).toBe("Áudio");
    expect(previaMensagem("imagem", "Comprovante")).toBe("Foto: Comprovante");
    expect(previaMensagem("documento", "")).toBe("Documento");
  });

  it("nome e telefone", () => {
    expect(nomeDaConversa(base, { name: "DRA. ANA - NATAL", display_name: "Ana" })).toBe("Ana");
    expect(nomeDaConversa({ ...base, nome_perfil: null }, null)).toBe("(84) 9876-5432");
    expect(formatarTelefone("+5584998765432")).toBe("(84) 99876-5432");
  });

  it("não lidas primeiro, depois a mais recente", () => {
    const a = { ...base, id: "a", ultima_em: "2026-12-07T10:00:00Z" };
    const b = { ...base, id: "b", ultima_em: "2026-12-07T12:00:00Z" };
    const c = { ...base, id: "c", ultima_em: "2026-12-06T12:00:00Z", nao_lidas: 2 };
    expect(ordenarConversas([a, b, c]).map((x) => x.id)).toEqual(["c", "b", "a"]);
  });

  it("filtros e busca", () => {
    const lista = [
      { ...base, id: "a", nao_lidas: 1 },
      { ...base, id: "b", client_id: "x", nome_perfil: "Bruna" },
      { ...base, id: "c", arquivada: true },
    ];
    const nome = (c: ConversaWa) => c.nome_perfil ?? "";
    expect(filtrarConversas(lista, "todas", "", nome).map((c) => c.id)).toEqual(["a", "b"]);
    expect(filtrarConversas(lista, "nao_lidas", "", nome).map((c) => c.id)).toEqual(["a"]);
    expect(filtrarConversas(lista, "sem_cliente", "", nome).map((c) => c.id)).toEqual(["a"]);
    expect(filtrarConversas(lista, "arquivadas", "", nome).map((c) => c.id)).toEqual(["c"]);
    expect(filtrarConversas(lista, "todas", "brúna", nome).map((c) => c.id)).toEqual(["b"]);
    expect(filtrarConversas(lista, "todas", "98765", nome).map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("esperando resposta: só quando a última é dela, âmbar depois de 1 h, vermelho depois de 24 h", () => {
    const agora = new Date("2026-12-07T12:00:00Z");
    const em = (min: number) => new Date(agora.getTime() - min * 60000).toISOString();
    expect(esperandoResposta({ ultima_direcao: "saida", ultima_em: em(30) }, agora)).toBeNull();
    expect(esperandoResposta({ ultima_direcao: "entrada", ultima_em: null }, agora)).toBeNull();
    expect(esperandoResposta({ ultima_direcao: "entrada", ultima_em: em(0) }, agora)).toEqual({ minutos: 0, texto: "sem resposta agora", nivel: "normal" });
    expect(esperandoResposta({ ultima_direcao: "entrada", ultima_em: em(16) }, agora)).toEqual({ minutos: 16, texto: "sem resposta há 16 min", nivel: "normal" });
    expect(esperandoResposta({ ultima_direcao: "entrada", ultima_em: em(60) }, agora)?.nivel).toBe("ambar");
    expect(esperandoResposta({ ultima_direcao: "entrada", ultima_em: em(3 * 60 + 20) }, agora)).toMatchObject({ texto: "sem resposta há 3 h", nivel: "ambar" });
    expect(esperandoResposta({ ultima_direcao: "entrada", ultima_em: em(24 * 60) }, agora)).toMatchObject({ texto: "sem resposta há 1 dia", nivel: "vermelho" });
    expect(esperandoResposta({ ultima_direcao: "entrada", ultima_em: em(2 * 24 * 60 + 5) }, agora)?.texto).toBe("sem resposta há 2 dias");
  });

  it("filtros Esperando você e temperatura", () => {
    const lista: ConversaWa[] = [
      { ...base, id: "a", ultima_direcao: "entrada", ia_temperatura: "quente" },
      { ...base, id: "b", ultima_direcao: "saida", ia_temperatura: "morno" },
      { ...base, id: "c", ultima_direcao: "entrada", ia_temperatura: "frio" },
      { ...base, id: "d", ultima_direcao: "entrada", arquivada: true, ia_temperatura: "quente" },
    ];
    const nome = (c: ConversaWa) => c.nome_perfil ?? "";
    expect(filtrarConversas(lista, "esperando", "", nome).map((c) => c.id)).toEqual(["a", "c"]);
    expect(filtrarConversas(lista, "quentes", "", nome).map((c) => c.id)).toEqual(["a"]);
    expect(filtrarConversas(lista, "mornos", "", nome).map((c) => c.id)).toEqual(["b"]);
    expect(filtrarConversas(lista, "frios", "", nome).map((c) => c.id)).toEqual(["c"]);
  });

  it("dias e horas de Brasília", () => {
    const msgs = [
      { id: "2", enviada_em: "2026-12-07T13:00:00Z" },
      { id: "1", enviada_em: "2026-12-07T02:00:00Z" },
      { id: "3", enviada_em: "2026-12-07T14:00:00Z" },
    ];
    const g = agruparPorDia(msgs);
    expect(g.map((x) => [x.dia, x.mensagens.map((m) => m.id)])).toEqual([
      ["2026-12-06", ["1"]],
      ["2026-12-07", ["2", "3"]],
    ]);
    expect(rotuloDia("2026-12-07", "2026-12-07")).toBe("Hoje");
    expect(rotuloDia("2026-12-06", "2026-12-07")).toBe("Ontem");
    expect(rotuloDia("2026-12-03", "2026-12-07")).toBe("Quinta");
    expect(rotuloDia("2026-11-20", "2026-12-07")).toBe("20/11/2026");
    expect(horaNaLista("2026-12-07T13:05:00Z", "2026-12-07")).toBe("10:05");
    expect(horaNaLista("2026-11-20T13:05:00Z", "2026-12-07")).toBe("20/11");
  });
});

describe("cópias das Edge Functions", () => {
  it("são iguais a lib/whatsapp-telnyx.ts", () => {
    const raiz = process.cwd();
    const a = readFileSync(join(raiz, "lib/whatsapp-telnyx.ts"), "utf8");
    for (const f of ["supabase/functions/whatsapp-webhook/telnyx.ts", "supabase/functions/whatsapp-enviar/telnyx.ts"]) {
      expect(readFileSync(join(raiz, f), "utf8")).toBe(a);
    }
  });
});
