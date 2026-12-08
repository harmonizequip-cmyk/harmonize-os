# Plano do WhatsApp no Harmonize

Pedido do dono em 07/12/2026: conversas do WhatsApp Business dentro do app (Telnyx, coexistência com o celular) e uma IA que faz o trabalho do funil sozinha.

## Situação (07/12/2026)

- Verificação da empresa na Meta: aprovada em 07/12/2026 (HARMONIZE BELLA PRIME LTDA, 41.107.803/0001-27).
- Provedor escolhido: Telnyx (coexistência documentada, aviso `message.echo` do que sai pelo celular, sem mensalidade). A 360dialog foi descartada pelo preço; a WAIA Connect por não haver confirmação de que é parceira da Meta.
- Conta na Telnyx: criada em 07/12/2026 com o e-mail da Harmonize, confirmação em duas etapas ligada, nível Verified desde 08/12/2026 (US$ 5 de crédito pré-pago). Perfil de mensagens "Harmonize WhatsApp" (API V2, só Brasil, sem respostas automáticas) com o webhook apontando para `whatsapp-webhook`. Segredos `TELNYX_PUBLIC_KEY`, `TELNYX_API_KEY` e `TELNYX_NUMERO` salvos. Falta ligar o número (coexistência).
- Banco e funções: SQL das etapas 1 e 2 rodado em 07/12/2026 (3 tabelas, relógio da IA, pasta `whatsapp`); funções `whatsapp-webhook`, `whatsapp-enviar` e `whatsapp-ia` publicadas e conferidas byte a byte. App com as telas de Conversas publicado em 07/12/2026.
- Etapa 1 (Conversas no app): pronta na branch, fora do ar.
- Etapa 2 (IA lendo as conversas, com temperatura da conversa e "sem resposta há X"): pronta na branch, fora do ar. Ao rodar o SQL, nasce o relógio `harmonize-whatsapp-ia` (a cada 10 minutos).

## Para ligar

1. Dono roda o SQL das conversas (etapas 1 e 2).
2. Publicar o app e as funções `whatsapp-webhook`, `whatsapp-enviar` e `whatsapp-ia`.
3. Dono grava os segredos no Supabase: `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`, `TELNYX_NUMERO` (e o segredo do relógio da IA).
4. Ligar o número na Telnyx (cadastro de coexistência) e cadastrar o endereço do webhook.
5. Mensagem de teste e conferência do formato real das mídias e do nome do perfil.

## Depois das etapas 1 e 2 (ideias aprovadas pelo dono em 07/12/2026, a partir do vídeo do "Loop Vendas")

Ordem combinada: 1 e 2 logo depois do WhatsApp ligado, depois 3, por último 4 e 5.

1. **Resultado da campanha em reais.** Caminho da mensagem: enviadas, entregues, lidas (status da API), responderam, agendaram, e quanto faturaram as locações de quem agendou, com o custo das mensagens e o retorno. Hoje "agendou" é marcado à mão.
2. **Follow-up com aprovação.** A IA escreve o lembrete para quem parou de responder (horário comercial) e o dono aprova com um toque numa fila "Para aprovar". Nunca envia sozinha.
3. **Situações prontas para locação**, cada uma gerando mensagem para aprovar:
   - "Hora de alugar de novo" pelo ritmo de cada cliente.
   - Pós-locação com avaliação no dia seguinte.
   - Desconto de volta: cupom para a próxima locação em até 30 dias.
   - Reativar quem sumiu há 120 dias.
4. **Mapa das clientes** por cidade (tabela `cidades_coordenadas`), colorido pela classe do Relacionamento.
5. **Públicos salvos**: regras com nome (dias sem alugar, cidade, quantidade de locações, classe) para usar nas Campanhas.

## Pendências conhecidas

- Áudio sem transcrição (precisa de outro serviço; a IA da Anthropic não ouve áudio).
- Fotos e áudios no Storage: 1 GB no plano gratuito e fora do backup.
- Mensagem fora das 24 h só por modelo aprovado pela Meta (modelos ainda não suportados; a tela oferece o link wa.me).
