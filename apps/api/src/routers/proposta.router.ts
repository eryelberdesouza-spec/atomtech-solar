// ═══════════════════════════════════════════════════════════════════
// Router de Propostas — o núcleo do sistema
// Integra: dimensionamento, precificação, financeiro, pagamentos
// ═══════════════════════════════════════════════════════════════════

import { z } from 'zod'
import { eq, and, or, desc, like, not, sql } from 'drizzle-orm'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure, getRawPool } from './trpc'
import {
  proposta,
  dimensionamento,
  dimensionamento as dimTable,
  precificacao as precTable,
  itemCustoProposta as itemPrecTable,
  analiseFinanceira as afTable,
  condicaoComercial as ccTable,
  condicaoComercial as condicaoComercialTable,
  parcelaPagamento as ppTable,
  parcelaPagamento as parcelaCondicaoTable,
  blocoProposta as blocoTable,
  premissasConfig,
  premissasSnapshot,
  equipamentoProposta,
  itemServicoProposta,
  fatura,
  cliente,
  empresa,
  historicoConsumo,
  usuario,
} from '../db/schema'
import { classificarItemCusto, NOME_ITEM_CUSTO, type TipoItemCusto } from '../lib/itensCusto'
import { calcularDimensionamento, calcularIrradiacaoMensal, getTaxaDesempenho, getAreaFatorTelhado } from '../engines/sizing.engine'
import { calcularFinanceiro } from '../engines/financial.engine'
import { parametrosGD } from '../lib/regrasGD'
import { calcularPrecificacao, gerarItensCustomizadosPadrao } from '../engines/pricing.engine'
import { gerarCondicoesCompletasAtomTech } from '../engines/payment.engine'
import { BLOCOS_PADRAO, BLOCOS_SERVICO_PADRAO, BLOCOS_DIRETO_SOLAR, BLOCOS_DIRETO_SERVICO } from '../shared'

// ─── GERADOR DE NÚMERO DA PROPOSTA ───────────────────────────────────────────

// Formas aceitas no pagamento de fechamento. Chave curta no banco, rótulo
// legível no contrato e nas telas — mantidas juntas pra não divergirem.
export const FORMAS_PAGAMENTO: Record<string, string> = {
  pix:            'PIX',
  dinheiro:       'Dinheiro',
  cartao_credito: 'Cartão de Crédito',
  cartao_debito:  'Cartão de Débito',
  transferencia:  'Transferência (TED)',
  boleto:         'Boleto',
  financiamento:  'Financiamento',
  cheque:         'Cheque',
}
function rotuloForma(f: string): string {
  return FORMAS_PAGAMENTO[f] ?? f
}

// Nestas formas quem parcela é o CLIENTE junto a um terceiro (operadora do
// cartão, banco do financiamento) — a Atom recebe o valor cheio de uma vez.
// Gerar N parcelas aqui produziria um cronograma de cobrança que não existe:
// no contrato dava a entender que a Atom concede crédito próprio em N
// prestações mensais, e no financeiro criava N recebíveis inexistentes.
export const FORMAS_RECEBIMENTO_UNICO = new Set(['cartao_credito', 'cartao_debito', 'financiamento'])
function fmtBRLServidor(v: number): string {
  return `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

async function gerarNumeroProposta(db: any, empresaId: number): Promise<string> {
  const now = new Date()
  const ano = now.getFullYear()
  const mes = String(now.getMonth() + 1).padStart(2, '0')

  const propostas = await db
    .select({ numero: proposta.numero })
    .from(proposta)
    .where(eq(proposta.empresaId, empresaId))

  const sequenciais = propostas
    .map((p: any) => p.numero as string)
    .filter((n: string) => n.startsWith('AT-') && n.includes(`${ano}`))
    .map((n: string) => {
      const partes = n.split('-')
      if (partes.length >= 3) {
        const sufixo = partes[2]
        if (sufixo.length >= 3) {
          return parseInt(sufixo.slice(-3), 10)
        }
      }
      return parseInt(n.split('-').pop() ?? '0', 10)
    })
    .filter((n: number) => !isNaN(n) && n > 0)

  const proximo = sequenciais.length > 0 ? Math.max(...sequenciais) + 1 : 1
  return `AT-${ano}-${mes}${String(proximo).padStart(3, '0')}`
}

// Nomes e identificação dos itens de custo: lib/itensCusto.ts

// Responsável recebe o alerta de vencimento por WhatsApp — tem que ser
// usuário ativo da mesma empresa, senão o alerta não tem para quem ir.
async function validarResponsavel(db: any, empresaId: number, responsavelId: number) {
  const [u] = await db.select({ id: usuario.id }).from(usuario)
    .where(and(eq(usuario.id, responsavelId), eq(usuario.empresaId, empresaId), eq(usuario.ativo, true)))
    .limit(1)
  if (!u) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Responsável pela proposta inválido ou inativo' })
}

// mysql2 devolve colunas DATE como objeto Date, não string (mesmo com drizzle
// date() sem mode explícito) — String(dateObj).slice(0,10) vira lixo tipo
// "Thu May 07" em vez de "2026-05-07", quebrando comparação de string em
// silêncio. Mesmo padrão já usado em fin.router.ts (fmtDateISO) — getters
// UTC pelo mesmo motivo (TZ=America/Sao_Paulo recuava um dia).
function dataParaISO(d: unknown): string {
  if (d instanceof Date) {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
  }
  return String(d).slice(0, 10)
}

// ─── AUTO-EXPIRAÇÃO ───────────────────────────────────────────────────────────
// Propostas em rascunho/enviada cuja data de validade já passou são marcadas
// como 'expirada' de forma lazy, na primeira leitura após o vencimento (não há
// cron na infra atual). Idempotente e barato — usa o índice de status.
async function expirarPropostasVencidas(db: any, empresaId: number) {
  await db.execute(sql`
    UPDATE proposta
    SET status = 'expirada'
    WHERE empresa_id = ${empresaId}
      AND status IN ('rascunho', 'enviada')
      AND data_validade IS NOT NULL
      AND data_validade < CURDATE()
  `)
}

// ─── ROUTER ───────────────────────────────────────────────────────────────────

export const propostaRouter = router({

  // Lista propostas com filtros
  list: protectedProcedure
    .input(
      z.object({
        status: z.enum(['rascunho', 'enviada', 'aceita', 'recusada', 'expirada', 'cancelada']).optional(),
        clienteId: z.number().optional(),
        usuarioId: z.number().optional(),
        isTemplate: z.boolean().optional(),
        /** Recorte por data de emissão (YYYY-MM-DD), usado pelo Dashboard. */
        desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        /**
         * Busca por número, cliente ou título. Feita AQUI, no SQL, e não no
         * cliente: a tela filtrava só o que já tinha baixado (as 100 mais
         * recentes), então proposta antiga simplesmente não era encontrada —
         * a AT-2026-06046 (junho/2026) não aparecia em busca nenhuma.
         */
        busca: z.string().trim().max(120).optional(),
        /** true lista SÓ as arquivadas (tela "Arquivadas"). Padrão: só as ativas. */
        arquivadas: z.boolean().optional(),
        pagina: z.number().int().default(1),
        porPagina: z.number().int().default(20),
      }).optional(),
    )
    .query(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario
      const { pagina = 1, porPagina = 20, status, clienteId, isTemplate, desde, busca, arquivadas } = input ?? {}
      const offset = (pagina - 1) * porPagina

      // Arquivada nunca aparece junto com as ativas — some das listas, dos
      // contadores e do funil, mas continua no banco.
      const filtroArquivo = arquivadas
        ? sql`${proposta.arquivada} = 1`
        : sql`${proposta.arquivada} = 0`

      const termo = busca ? `%${busca}%` : null
      const filtroBusca = termo
        ? or(
            like(proposta.numero, termo),
            like(cliente.nome, termo),
            like(proposta.tituloServico, termo),
          )
        : undefined

      await expirarPropostasVencidas(ctx.db, empresaId)

      // Subquery: soma dos itens de serviço por proposta
      const itemServicoSum = ctx.db
        .select({
          propostaId: itemServicoProposta.propostaId,
          total: sql<string>`CAST(SUM(${itemServicoProposta.valorTotal}) AS CHAR)`.as('total'),
        })
        .from(itemServicoProposta)
        .groupBy(itemServicoProposta.propostaId)
        .as('item_servico_sum')

      const propostas = await ctx.db
        .select({
          id: proposta.id,
          numero: proposta.numero,
          tipoProposta: proposta.tipoProposta,
          tituloServico: proposta.tituloServico,
          status: proposta.status,
          versao: proposta.versao,
          dataEmissao: proposta.dataEmissao,
          dataValidade: proposta.dataValidade,
          isTemplate: proposta.isTemplate,
          nomeTemplate: proposta.nomeTemplate,
          createdAt: proposta.createdAt,
          clienteId: proposta.clienteId,
          clienteNome: cliente.nome,
          clienteEstado: cliente.estado,
          // Valor final: precoFinal (fotovoltaico) OU soma dos itens (serviço)
          valorFinal: sql<string>`CAST(COALESCE(${precTable.precoFinal}, ${itemServicoSum.total}) AS CHAR)`,
        })
        .from(proposta)
        .leftJoin(cliente, eq(proposta.clienteId, cliente.id))
        .leftJoin(precTable, eq(precTable.propostaId, proposta.id))
        .leftJoin(itemServicoSum, eq(itemServicoSum.propostaId, proposta.id))
        .where(
          and(
            eq(proposta.empresaId, empresaId),
            status ? eq(proposta.status, status) : undefined,
            clienteId ? eq(proposta.clienteId, clienteId) : undefined,
            isTemplate !== undefined ? eq(proposta.isTemplate, isTemplate) : undefined,
            // sql cru: o Drizzle tipa data_emissao como Date e recusa string,
            // e converter pra Date reintroduz o bug de fuso já documentado no
            // CLAUDE.md. A comparação YYYY-MM-DD no MySQL é direta.
            desde ? sql`${proposta.dataEmissao} >= ${desde}` : undefined,
            filtroBusca,
            filtroArquivo,
          ),
        )
        .orderBy(desc(proposta.createdAt))
        .limit(porPagina)
        .offset(offset)

      // Total real (sem paginação) e contagem por status. A tela mostrava
      // "N propostas no total" e os cards por status contando só a página
      // baixada — number errado com cara de completo. O `porStatus` ignora de
      // propósito o filtro de status (senão o card selecionado zeraria os
      // outros), mas respeita a busca.
      const filtrosBase = and(
        eq(proposta.empresaId, empresaId),
        clienteId ? eq(proposta.clienteId, clienteId) : undefined,
        isTemplate !== undefined ? eq(proposta.isTemplate, isTemplate) : undefined,
        desde ? sql`${proposta.dataEmissao} >= ${desde}` : undefined,
        filtroBusca,
        filtroArquivo,
      )

      const contagens = await ctx.db
        .select({ status: proposta.status, quantidade: sql<number>`COUNT(*)` })
        .from(proposta)
        .leftJoin(cliente, eq(proposta.clienteId, cliente.id))
        .where(filtrosBase)
        .groupBy(proposta.status)

      const porStatus: Record<string, number> = {}
      let totalGeral = 0
      for (const c of contagens) {
        const n = Number(c.quantidade ?? 0)
        porStatus[c.status] = n
        totalGeral += n
      }
      const total = status ? (porStatus[status] ?? 0) : totalGeral

      return { data: propostas, pagina, porPagina, total, totalGeral, porStatus }
    }),

  // ── Resumo agregado para o Dashboard ──────────────────────────────────────
  // Criado em 2026-08-31. Antes o Dashboard buscava proposta.list e contava no
  // cliente — e passava `{page, pageSize}` enquanto este router espera
  // `{pagina, porPagina}`. O Zod descarta chave desconhecida e aplicava os
  // DEFAULTS (página 1, 20 por página): o painel media sempre as 20 propostas
  // mais recentes, rotulando-as como "Mês atual"/"Este ano"/"Todo período".
  // Em agosto/2026 isso mostrava 4 aceitas quando existiam 15.
  //
  // Agregar em SQL elimina a classe inteira do problema: não há página para
  // truncar silenciosamente, e o painel não degrada conforme a base cresce.
  // `desde` vem PRONTO do cliente (YYYY-MM-DD) porque "mês atual" é o mês do
  // calendário de quem olha a tela — calcular no servidor (UTC no Railway)
  // erraria a virada do mês pra quem está em -03.
  resumo: protectedProcedure
    .input(z.object({ desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario
      const desde = input?.desde

      await expirarPropostasVencidas(ctx.db, empresaId)

      const itemServicoSum = ctx.db
        .select({
          propostaId: itemServicoProposta.propostaId,
          total: sql<string>`CAST(SUM(${itemServicoProposta.valorTotal}) AS CHAR)`.as('total'),
        })
        .from(itemServicoProposta)
        .groupBy(itemServicoProposta.propostaId)
        .as('item_servico_sum')

      const linhas = await ctx.db
        .select({
          status: proposta.status,
          quantidade: sql<number>`COUNT(*)`,
          valor: sql<string>`CAST(COALESCE(SUM(COALESCE(${precTable.precoFinal}, ${itemServicoSum.total}, 0)), 0) AS CHAR)`,
        })
        .from(proposta)
        .leftJoin(precTable, eq(precTable.propostaId, proposta.id))
        .leftJoin(itemServicoSum, eq(itemServicoSum.propostaId, proposta.id))
        .where(
          and(
            eq(proposta.empresaId, empresaId),
            eq(proposta.isTemplate, false),
            sql`${proposta.arquivada} = 0`,
            // sql cru: o Drizzle tipa data_emissao como Date e recusa string,
            // e converter pra Date reintroduz o bug de fuso já documentado no
            // CLAUDE.md. A comparação YYYY-MM-DD no MySQL é direta.
            desde ? sql`${proposta.dataEmissao} >= ${desde}` : undefined,
          ),
        )
        .groupBy(proposta.status)

      // "Fechadas no período" — recortadas pela data do ACEITE, não pela de
      // emissão. Responde "quanto fechamos neste mês", enquanto o funil acima
      // responde "das que emitimos neste mês, quantas fecharam". São perguntas
      // diferentes e cada uma tem sua base; misturar as duas produziria taxa
      // de conversão sem significado.
      const [fechadasRow]: any = await ctx.db
        .select({
          quantidade: sql<number>`COUNT(*)`,
          valor: sql<string>`CAST(COALESCE(SUM(COALESCE(${precTable.precoFinal}, ${itemServicoSum.total}, 0)), 0) AS CHAR)`,
        })
        .from(proposta)
        .leftJoin(precTable, eq(precTable.propostaId, proposta.id))
        .leftJoin(itemServicoSum, eq(itemServicoSum.propostaId, proposta.id))
        .where(
          and(
            eq(proposta.empresaId, empresaId),
            eq(proposta.isTemplate, false),
            sql`${proposta.arquivada} = 0`,
            sql`${proposta.status} = 'aceita'`,
            sql`${proposta.dataAceite} IS NOT NULL`,
            desde ? sql`${proposta.dataAceite} >= ${desde}` : undefined,
          ),
        )

      // Aceitas do período (por emissão) que não têm data de aceite: são as
      // anteriores a 2026-08-31, quando a data passou a ser gravada. O painel
      // usa isso pra avisar em vez de mostrar um número incompleto como se
      // fosse completo.
      const [semDataRow]: any = await ctx.db
        .select({ quantidade: sql<number>`COUNT(*)` })
        .from(proposta)
        .where(
          and(
            eq(proposta.empresaId, empresaId),
            eq(proposta.isTemplate, false),
            sql`${proposta.arquivada} = 0`,
            sql`${proposta.status} = 'aceita'`,
            sql`${proposta.dataAceite} IS NULL`,
            desde ? sql`${proposta.dataEmissao} >= ${desde}` : undefined,
          ),
        )

      const porStatus: Record<string, { quantidade: number; valor: number }> = {}
      for (const l of linhas) {
        porStatus[l.status] = { quantidade: Number(l.quantidade ?? 0), valor: Number(l.valor ?? 0) }
      }
      const de = (s: string) => porStatus[s] ?? { quantidade: 0, valor: 0 }

      // "cancelada" fica fora do total: é proposta anulada, não disputada —
      // mantê-la no denominador afundaria a taxa de conversão sem motivo.
      const considerados = ['rascunho', 'enviada', 'aceita', 'recusada', 'expirada']
      const total = considerados.reduce((s, k) => s + de(k).quantidade, 0)
      const valorTotal = considerados.reduce((s, k) => s + de(k).valor, 0)
      const aceitas = de('aceita').quantidade

      return {
        total,
        valorTotal,
        // aceitas/valorAceitas = coorte por EMISSÃO (das emitidas no período,
        // quantas estão aceitas hoje). Alimenta a taxa de conversão.
        aceitas,
        valorAceitas: de('aceita').valor,
        // fechadas/valorFechadas = por data de ACEITE (quanto fechamos no
        // período). aceitasSemDataAceite > 0 significa histórico anterior ao
        // registro da data — o painel avisa em vez de fingir completude.
        fechadas: Number(fechadasRow?.quantidade ?? 0),
        valorFechadas: Number(fechadasRow?.valor ?? 0),
        aceitasSemDataAceite: Number(semDataRow?.quantidade ?? 0),
        aguardando: de('enviada').quantidade,
        valorAguardando: de('enviada').valor,
        conversao: total > 0 ? Math.round((aceitas / total) * 100) : 0,
        funil: {
          rascunho: de('rascunho'),
          enviada: de('enviada'),
          aceita: de('aceita'),
          recusada: de('recusada'),
          expirada: de('expirada'),
        },
      }
    }),

  // ── Propostas perto de vencer ─────────────────────────────────────────────
  // Criado em 2026-08-31. "Expirada" é o maior grupo do funil (76 de 187 no
  // histórico, R$ 3,87 mi) e é status AUTOMÁTICO: expirarPropostasVencidas
  // vira rascunho/enviada em expirada assim que data_validade passa. Ou seja,
  // proposta morre sozinha por falta de follow-up e ninguém é avisado antes.
  // Este endpoint alimenta o alerta do Dashboard, com o número da proposta.
  //
  // Inclui rascunho de propósito: rascunho também expira automaticamente, e
  // proposta que nunca chegou a ser enviada e venceu é o caso mais evitável.
  // Não é recortado pelo período do painel — vencimento é sempre sobre o que
  // vem à frente, independente do filtro que estiver selecionado na tela.
  // Alertas de infraestrutura abertos pelo vigia (ex.: WhatsApp fora do ar).
  // Fica aqui por conveniência — é o router que o painel do AGO já consulta.
  alertasSistema: protectedProcedure
    .query(async ({ ctx }) => {
      const pool = getRawPool()
      const [rows]: any = await pool.execute(
        `SELECT id, tipo, severidade, titulo, descricao, criado_em AS criadoEm
           FROM sistema_alerta
          WHERE empresa_id = ? AND resolvido = 0
          ORDER BY id DESC LIMIT 5`,
        [ctx.usuario.empresaId],
      )
      return rows as any[]
    }),

  aVencer: protectedProcedure
    .input(z.object({ dias: z.number().int().min(1).max(60).default(7) }).optional())
    .query(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario
      const dias = input?.dias ?? 7

      await expirarPropostasVencidas(ctx.db, empresaId)

      const itemServicoSum = ctx.db
        .select({
          propostaId: itemServicoProposta.propostaId,
          total: sql<string>`CAST(SUM(${itemServicoProposta.valorTotal}) AS CHAR)`.as('total'),
        })
        .from(itemServicoProposta)
        .groupBy(itemServicoProposta.propostaId)
        .as('item_servico_sum')

      const linhas = await ctx.db
        .select({
          id: proposta.id,
          numero: proposta.numero,
          status: proposta.status,
          dataValidade: proposta.dataValidade,
          clienteNome: cliente.nome,
          valorFinal: sql<string>`CAST(COALESCE(${precTable.precoFinal}, ${itemServicoSum.total}, 0) AS CHAR)`,
          diasRestantes: sql<number>`DATEDIFF(${proposta.dataValidade}, CURDATE())`,
        })
        .from(proposta)
        .leftJoin(cliente, eq(proposta.clienteId, cliente.id))
        .leftJoin(precTable, eq(precTable.propostaId, proposta.id))
        .leftJoin(itemServicoSum, eq(itemServicoSum.propostaId, proposta.id))
        .where(
          and(
            eq(proposta.empresaId, empresaId),
            eq(proposta.isTemplate, false),
            sql`${proposta.arquivada} = 0`,
            sql`${proposta.status} IN ('rascunho','enviada')`,
            sql`${proposta.dataValidade} IS NOT NULL`,
            sql`DATEDIFF(${proposta.dataValidade}, CURDATE()) BETWEEN 0 AND ${dias}`,
          ),
        )
        .orderBy(sql`${proposta.dataValidade} ASC`)

      return linhas.map((l: any) => ({
        ...l,
        valorFinal: Number(l.valorFinal ?? 0),
        diasRestantes: Number(l.diasRestantes ?? 0),
      }))
    }),

  // Proposta completa com todos os relacionamentos
  byId: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario

      await expirarPropostasVencidas(ctx.db, empresaId)

      const [prop] = await ctx.db
        .select()
        .from(proposta)
        .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, empresaId)))
        .limit(1)

      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const [
        dim, prec, itens, af, condComerciais, blocos, equips, snapshot, itensServico,
      ] = await Promise.all([
        ctx.db.select().from(dimTable).where(eq(dimTable.propostaId, input.id)).limit(1),
        ctx.db.select().from(precTable).where(eq(precTable.propostaId, input.id)).limit(1),
        ctx.db.select().from(itemPrecTable).where(eq(itemPrecTable.propostaId, input.id)),
        ctx.db.select().from(afTable).where(eq(afTable.propostaId, input.id)).limit(1),
        ctx.db.select().from(ccTable).where(eq(ccTable.propostaId, input.id)).orderBy(ccTable.ordem),
        ctx.db.select().from(blocoTable).where(eq(blocoTable.propostaId, input.id)).orderBy(blocoTable.ordem),
        ctx.db.select().from(equipamentoProposta).where(eq(equipamentoProposta.propostaId, input.id)).orderBy(equipamentoProposta.ordem),
        ctx.db.select().from(premissasSnapshot).where(eq(premissasSnapshot.propostaId, input.id)).limit(1),
        ctx.db.select().from(itemServicoProposta).where(eq(itemServicoProposta.propostaId, input.id)).orderBy(itemServicoProposta.ordem),
      ])

      const parcelasMap: Record<number, any[]> = {}
      for (const cond of condComerciais) {
        if (cond.id) {
          parcelasMap[cond.id] = await ctx.db
            .select()
            .from(ppTable)
            .where(eq(ppTable.condicaoId, cond.id))
            .orderBy(ppTable.numeroParcela)
        }
      }

      return {
        proposta: prop,
        dimensionamento: dim[0] ?? null,
        precificacao: prec[0] ? { ...prec[0], itens } : null,
        analiseFinanceira: af[0] ?? null,
        condicoesComerciais: condComerciais.map((c) => ({
          ...c,
          parcelas: c.id ? (parcelasMap[c.id] ?? []) : [],
        })),
        blocos,
        equipamentos: equips,
        itensServico,
        premissasSnapshot: snapshot[0]?.dadosJson ?? null,
      }
    }),

  // Cria nova proposta com cálculo automático completo
  create: protectedProcedure
    .input(
      z.object({
        clienteId: z.number().int().positive(),
        faturaId: z.number().int().positive().optional(),
        responsavelId: z.number().int().positive({ message: 'Informe o responsável pela proposta' }),
        dataEmissao: z.string(),
        dataValidade: z.string().optional(),
        topologia: z.enum(['tradicional', 'microinversor', 'otimizador']).default('microinversor'),
        tipoSistema: z.enum(['on_grid', 'off_grid', 'hibrido']).default('on_grid'),
        tipoTelhado: z.enum(['carport', 'ceramico', 'fibrocimento', 'laje', 'shingle', 'metalico', 'zipado', 'solo']).default('ceramico'),
        desvioAzimutal: z.number().default(0),
        inclinacaoGraus: z.number().default(20),
        /** Consumo simultâneo (%) desta proposta; omitido = padrão da empresa. */
        pctSimultaneidade: z.number().min(0).max(100).optional(),
        custoKitFotovoltaico: z.number().positive('Informe o custo do kit'),
        margemOverride: z.number().optional(),
        comissao: z.number().default(0),
        templateOrigemId: z.number().optional(),
        observacoesInternas: z.string().optional(),
        tituloServico: z.string().optional(),
        propostaRapida: z.boolean().optional(),
        modeloProposta: z.enum(['classico', 'direto_ao_ponto']).default('classico'),
        sobredimensionamento: z.number().min(0).max(100).default(50),
        descontoAvista: z.number().optional(),
        // 2026-10-06: condições de pagamento passam a ser preenchidas na mão —
        // nada de fallback silencioso pro padrão Atom Tech (ver payment.engine.ts).
        condicoesAvista: z.string().min(1, 'Informe as condições de pagamento à vista'),
        marcoParcelas: z.array(z.object({
          descricao: z.string().min(1, 'Informe a descrição do marco'),
          percentual: z.number().positive(),
          prazoDias: z.number().min(0),
          tipoPrazo: z.enum(['uteis', 'corridos']),
        })).min(1, 'Informe ao menos um marco de pagamento'),
        incluirFinanciamento: z.boolean().default(false),
        incluirCartao: z.boolean().default(false),
        fabricanteModulo: z.string().optional(),
        modeloModulo: z.string().optional(),
        potenciaModuloWp: z.number().default(620),
        fabricanteInversor: z.string().optional(),
        modeloInversor: z.string().optional(),
        potenciaInversorKw: z.number().optional(),
        overloadInversor: z.number().min(0).max(100).default(0),
        entradasPorMicro: z.number().default(1),
        quantidadeModulosManual: z.number().optional(),
        quantidadeInversoresManual: z.number().optional(),
        portasMicroinversor: z.number().default(1),
        consumoMedioMensalKwh: z.number().optional(),
        potenciaFinalKwpManual: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { empresaId, id: usuarioId } = ctx.usuario
      await validarResponsavel(ctx.db, empresaId, input.responsavelId)

      const [cli] = await ctx.db
        .select()
        .from(cliente)
        .where(and(eq(cliente.id, input.clienteId), eq(cliente.empresaId, empresaId)))
        .limit(1)
      if (!cli) throw new TRPCError({ code: 'NOT_FOUND', message: 'Cliente não encontrado' })

      const consumoInformado = input.consumoMedioMensalKwh && input.consumoMedioMensalKwh > 0
        ? input.consumoMedioMensalKwh : null

      let consumoMensal: number[] = consumoInformado ? Array(12).fill(consumoInformado) : [1000]
      let tarifaMedia = 1.0684
      let cip = 0

      if (input.faturaId) {
        const [fat] = await ctx.db.select().from(fatura).where(eq(fatura.id, input.faturaId)).limit(1)
        if (fat) {
          tarifaMedia = Number(fat.tarifaMedia) || tarifaMedia
          cip = Number(fat.cip) || 0
          const historico = await ctx.db.select().from(historicoConsumo)
            .where(eq(historicoConsumo.faturaId, input.faturaId)).orderBy(historicoConsumo.ordem)
          if (historico.length > 0) {
            consumoMensal = historico.map((h) => Number(h.consumoKwh))
          } else if (fat.consumoKwh) {
            consumoMensal = [Number(fat.consumoKwh)]
          }
        }
      }

      const [prem] = await ctx.db.select().from(premissasConfig)
        .where(eq(premissasConfig.empresaId, empresaId)).limit(1)
      if (!prem) throw new TRPCError({ code: 'NOT_FOUND', message: 'Configure as premissas antes de criar propostas' })

      if (!input.faturaId && prem.tarifaPadrao) {
        tarifaMedia = Number(prem.tarifaPadrao)
      }

      if (input.potenciaFinalKwpManual && input.potenciaFinalKwpManual > 0) {
        const geracaoEstimada = input.potenciaFinalKwpManual * 5.6 * 0.77 * 30
        consumoMensal = Array(12).fill(geracaoEstimada)
      }

      const sizingResult = calcularDimensionamento({
        consumoMensalKwh: consumoMensal,
        tarifaMediaKwh: tarifaMedia,
        cip,
        potenciaFinalKwpManual: input.potenciaFinalKwpManual,
        // Kit informado manda: geração e kWp saem de quantidade × potência do
        // módulo escolhido, não de um sistema dimensionado com módulo de 620 Wp.
        potenciaModuloWp: input.potenciaModuloWp,
        quantidadeModulosManual: input.quantidadeModulosManual,
        topologia: input.topologia,
        tipoTelhado: input.tipoTelhado,
        desvioAzimutal: input.desvioAzimutal,
        inclinacaoGraus: input.inclinacaoGraus,
        premissas: prem as any,
      })

      const quantidadeModulos = sizingResult.quantidadeModulosAproximada
      const portasMicro = input.entradasPorMicro ?? input.portasMicroinversor ?? 1
      const quantidadeInversores = input.quantidadeInversoresManual && input.quantidadeInversoresManual > 0
        ? input.quantidadeInversoresManual
        : input.topologia === 'microinversor'
          ? Math.ceil(quantidadeModulos / portasMicro)
          : input.potenciaInversorKw && input.potenciaInversorKw > 0
            ? (() => {
                const overloadFator = 1 + (input.overloadInversor ?? 0) / 100
                const capacidadeRealKw = input.potenciaInversorKw * overloadFator
                return Math.ceil(sizingResult.potenciaFinalKwp / capacidadeRealKw)
              })()
            : Math.ceil(sizingResult.potenciaFinalKwp / 6)

      const margemAplicada = input.margemOverride ?? Number(prem.margemPadrao)
      const itensCustomizados = gerarItensCustomizadosPadrao(
        sizingResult.potenciaFinalKwp, quantidadeModulos, quantidadeInversores, input.custoKitFotovoltaico,
        Number(prem.custoMaoObraModulo), Number(prem.custoMaoObraInversor),
        Number(prem.custoProjeto), Number(prem.custoAdmin),
        (prem.itensAdicionaisPadrao as any[]) ?? [],
      )

      const pricingResult = calcularPrecificacao({
        itens: itensCustomizados,
        potenciaKwp: sizingResult.potenciaFinalKwp,
        quantidadeModulos,
        quantidadeInversores,
        metodoPrecificacao: prem.metodoPrecificacao as any,
        margemPadrao: margemAplicada,
        comissao: input.comissao,
      })

      const financialResult = calcularFinanceiro({
        investimentoTotal: pricingResult.precoFinal,
        geracaoAnualKwh: sizingResult.geracaoAnualKwh,
        tarifaInicialKwh: tarifaMedia,
        premissas: {
          inflacaoEnergetica: Number(prem.inflacaoEnergetica),
          taxaDescontoVpl: Number(prem.taxaDescontoVpl),
          perdaEficienciaAnualTradicional: Number(
            input.topologia === 'microinversor'
              ? prem.perdaEficienciaAnualMicroinversor
              : prem.perdaEficienciaAnualTradicional,
          ),
          trocaInversorAnosTradicional: Number(prem.trocaInversorAnosTradicional),
          custoTrocaInversorTrad: Number(prem.custoTrocaInversorTrad),
        },
        topologia: input.topologia,
        ...parametrosGD(prem, { pctSimultaneidade: input.pctSimultaneidade }),
      })

      const numero = await gerarNumeroProposta(ctx.db, empresaId)

      const [propostaResult] = await ctx.db.insert(proposta).values({
        empresaId, numero,
        clienteId: input.clienteId,
        faturaId: input.faturaId,
        usuarioId, responsavelId: input.responsavelId, status: 'rascunho', versao: 1,
        modeloProposta: input.modeloProposta,
        dataEmissao: input.dataEmissao,
        dataValidade: input.dataValidade,
        templateOrigemId: input.templateOrigemId,
        observacoesInternas: input.observacoesInternas,
        tituloServico: input.tituloServico,
        createdBy: usuarioId,
      }).execute()

      const propostaId = (propostaResult as { insertId: number }).insertId

      await ctx.db.insert(premissasSnapshot).values({
        propostaId,
        dadosJson: { ...prem, congeladoEm: new Date().toISOString() },
      }).execute()

      await ctx.db.insert(dimTable).values({
        propostaId,
        consumoMedioMensalKwh: String(sizingResult.consumoMedioMensal),
        consumoMensalReferencia: consumoMensal,
        tarifaUsada: String(tarifaMedia),
        tipoTelhado: input.tipoTelhado,
        desvioAzimutal: input.desvioAzimutal,
        inclinacaoGraus: input.inclinacaoGraus,
        topologia: input.topologia,
        tipoSistema: input.tipoSistema,
        ...(input.pctSimultaneidade !== undefined ? { pctSimultaneidade: String(input.pctSimultaneidade) } : {}),
        potenciaRecomendadaKwp: String(sizingResult.potenciaRecomendadaKwp),
        potenciaFinalKwp: String(sizingResult.potenciaFinalKwp),
        quantidadeModulos,
        potenciaModuloWp: input.potenciaModuloWp ?? 620,
        areaEstimadaM2: String(sizingResult.areaEstimadaM2),
        geracaoMensalKwh: sizingResult.geracaoMensalKwh,
        geracaoAnualKwh: String(sizingResult.geracaoAnualKwh),
        percentualCompensacao: String(sizingResult.percentualCompensacao),
        economiaMensalEstimada: String(sizingResult.economiaMensalEstimada),
        calculadoAutomaticamente: true,
      }).execute()

      if (input.modeloModulo || input.fabricanteModulo) {
        await ctx.db.insert(equipamentoProposta).values({
          propostaId, tipo: 'modulo',
          fabricante: input.fabricanteModulo || undefined,
          modelo: input.modeloModulo || undefined,
          potenciaWp: input.potenciaModuloWp ?? 620,
          quantidade: quantidadeModulos, garantiaAnos: 12, ordem: 1,
        }).execute()
      }

      if (input.modeloInversor || input.fabricanteInversor) {
        await ctx.db.insert(equipamentoProposta).values({
          propostaId,
          tipo: input.topologia === 'microinversor' ? 'microinversor' : 'inversor',
          fabricante: input.fabricanteInversor || undefined,
          modelo: input.modeloInversor || undefined,
          quantidade: quantidadeInversores,
          potenciaWp: input.potenciaInversorKw && input.potenciaInversorKw > 0
            ? input.topologia === 'microinversor'
              ? Math.round(input.potenciaInversorKw)
              : Math.round(input.potenciaInversorKw * 1000)
            : undefined,
          garantiaAnos: input.topologia === 'microinversor' ? 12 : 10,
          ordem: 2,
        }).execute()
      }

      await ctx.db.insert(precTable).values({
        propostaId,
        metodo: prem.metodoPrecificacao as any,
        margemAplicada: String(margemAplicada),
        comissaoAplicada: String(input.comissao),
        custoTotal: String(pricingResult.custoTotal),
        precoVenda: String(pricingResult.precoVenda),
        lucroBruto: String(pricingResult.lucro),
        descontoAplicado: '0',
        precoFinal: String(pricingResult.precoFinal),
      }).execute()

      for (const item of pricingResult.itensDetalhados) {
        await ctx.db.insert(itemPrecTable).values({
          propostaId,
          descricao: item.descricao,
          tipoCusto: item.tipoCusto,
          quantidade: item.quantidade ? String(item.quantidade) : undefined,
          custoUnitario: item.valorPorUnidade ? String(item.valorPorUnidade) : undefined,
          custoTotal: String(item.custoCalculado),
          margem: String(item.margemEfetiva),
          incluso: item.incluso,
        }).execute()
      }

      await ctx.db.insert(afTable).values({
        propostaId,
        investimentoTotal: String(pricingResult.precoFinal),
        economiaMensalAno1: String(financialResult.economiaMensalAno1),
        economiaAnualAno1: String(financialResult.economiaAnualAno1),
        paybackSimplesMeses: financialResult.paybackSimplesMeses,
        paybackDescontadoMeses: financialResult.paybackDescontadoMeses,
        vpl: String(financialResult.vpl),
        tir: String(financialResult.tir),
        rendimentoPrimeiroAnoPct: String(financialResult.rendimentoPrimeiroAnoPct),
        saldo25Anos: String(financialResult.saldo25Anos),
        comparativoPoupanca25a: String(financialResult.comparativoPoupanca25a),
        comparativoRendaFixa25a: String(financialResult.comparativoRendaFixa25a),
        fluxoCaixaJson: financialResult.fluxoCaixa as any,
      }).execute()

      const [emp] = await ctx.db
        .select({ bancoPixChave: empresa.bancoPixChave, bancoNome: empresa.bancoNome })
        .from(empresa).where(eq(empresa.id, empresaId)).limit(1)

      const dadosBancarios = { banco: emp?.bancoNome ?? undefined, pixChave: emp?.bancoPixChave ?? undefined }

      // Confere no servidor também (não só na tela) — é exatamente a checagem
      // que faltava e deixava passar splits que não fechavam em 100%.
      const totalMarcos = input.marcoParcelas.reduce((s, m) => s + m.percentual, 0)
      if (Math.abs(totalMarcos - 100) > 0.5) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Os marcos de pagamento somam ${totalMarcos}% — precisam somar 100%.` })
      }

      const condicoes = gerarCondicoesCompletasAtomTech(propostaId, pricingResult.precoFinal, dadosBancarios, {
        descontoAvista: input.descontoAvista,
        avistaDescricao: input.condicoesAvista,
        marcosCustom: input.marcoParcelas,
        incluirFinanciamento: input.incluirFinanciamento,
        incluirCartao: input.incluirCartao,
      })

      for (const cond of condicoes) {
        const [condResult] = await ctx.db.insert(ccTable).values({
          propostaId, tipo: cond.tipo, descricao: cond.descricao,
          valorTotal: String(cond.valorTotal), ativa: cond.ativa, ordem: cond.ordem,
        }).execute()

        const condId = (condResult as { insertId: number }).insertId

        for (const parcela of cond.parcelas) {
          await ctx.db.insert(ppTable).values({
            condicaoId: condId,
            numeroParcela: parcela.numeroParcela,
            descricaoEvento: parcela.descricaoEvento,
            valor: String(parcela.valor),
            percentualDoTotal: parcela.percentualDoTotal ? String(parcela.percentualDoTotal) : undefined,
            prazoDias: parcela.prazoDias,
            tipoPrazo: parcela.tipoPrazo,
            referenciaEvento: parcela.referenciaEvento,
            meiosPagamento: parcela.meiosPagamento,
            dadosBancariosJson: parcela.dadosBancarios as any,
          }).execute()
        }
      }

      // Proposta rápida: mantém capa, técnico/financeiro essencial e comercial;
      // desativa blocos institucionais (reativáveis em "Blocos da Proposta").
      // Só se aplica ao modelo clássico — "Direto ao Ponto" já nasce enxuto e
      // reordenado (ver BLOCOS_DIRETO_SOLAR em shared.ts).
      const BLOCOS_RAPIDA_SOLAR = new Set([
        'capa', 'dimensionamento', 'equipamentos', 'analise_financeira', 'indicadores_financeiros',
        'condicoes_comerciais', 'formas_pagamento', 'aceite', 'contato',
      ])
      const blocosParaInserir = input.modeloProposta === 'direto_ao_ponto' ? BLOCOS_DIRETO_SOLAR : BLOCOS_PADRAO
      for (const bloco of blocosParaInserir) {
        const ativo = input.modeloProposta === 'direto_ao_ponto'
          ? (bloco.ativo ?? true)
          : input.propostaRapida ? BLOCOS_RAPIDA_SOLAR.has(bloco.tipo) : true
        await ctx.db.insert(blocoTable).values({
          propostaId, tipoBloco: bloco.tipo, ativo, ordem: bloco.ordem,
        }).execute()
      }

      return { propostaId, numero, ok: true }
    }),

  // ─── EDIÇÃO DO DIMENSIONAMENTO ────────────────────────────────────────────
  //
  // ACHADO DE AUDITORIA (2026-08-01): editar quantidade de módulos/inversor
  // (ex.: logo após clonar uma proposta) só atualizava as linhas cruas de
  // equipamento — potência final, geração mensal/anual, % de compensação,
  // economia estimada e a análise financeira (payback/VPL/TIR) inteira
  // ficavam com os valores ANTIGOS, da proposta original. A tela chegava a
  // dizer "recalculada automaticamente", o que não era verdade.
  //
  // Esta mutation agora recalcula em cadeia sempre que módulos/inversor
  // mudam: potência final é sempre DERIVADA de módulos × potência unitária
  // (nunca mais um campo livre — evita o valor ficar dessincronizado da
  // quantidade real), geração/área/economia usam as mesmas fórmulas do
  // motor de dimensionamento (sizing.engine), e a análise financeira é
  // recalculada com o investimento já existente (a precificação não muda
  // aqui — só quando o usuário edita a aba Precificação).
  // ── ITENS ADICIONAIS DO KIT ────────────────────────────────────────────
  // Módulo e inversor têm campos próprios em updateDimensionamento porque
  // alimentam o cálculo de geração. Os demais (bateria, wallbox, estrutura,
  // cabo…) são DESCRITIVOS: compõem a lista técnica do PDF e do contrato,
  // sem entrar no dimensionamento nem na precificação — o custo continua
  // sendo lançado na aba Precificação.
  adicionarEquipamento: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      tipo: z.enum(['bateria', 'wallbox', 'otimizador', 'estrutura', 'cabo', 'outros']),
      fabricante: z.string().max(100).optional(),
      modelo: z.string().max(200).optional(),
      quantidade: z.number().int().positive().default(1),
      potenciaWp: z.number().int().optional(),
      capacidadeKwh: z.number().optional(),
      garantiaAnos: z.number().int().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const existentes = await ctx.db.select().from(equipamentoProposta)
        .where(eq(equipamentoProposta.propostaId, input.propostaId))
      const ordem = existentes.reduce((m: number, e: any) => Math.max(m, e.ordem ?? 0), 0) + 1

      await ctx.db.insert(equipamentoProposta).values({
        propostaId: input.propostaId,
        tipo: input.tipo,
        fabricante: input.fabricante || undefined,
        modelo: input.modelo || undefined,
        quantidade: input.quantidade,
        potenciaWp: input.potenciaWp ?? undefined,
        capacidadeKwh: input.capacidadeKwh != null ? String(input.capacidadeKwh) : undefined,
        garantiaAnos: input.garantiaAnos ?? undefined,
        ordem,
      }).execute()
      return { ok: true }
    }),

  atualizarEquipamento: protectedProcedure
    .input(z.object({
      id: z.number().int().positive(),
      propostaId: z.number().int().positive(),
      fabricante: z.string().max(100).optional(),
      modelo: z.string().max(200).optional(),
      quantidade: z.number().int().positive().optional(),
      potenciaWp: z.number().int().optional(),
      capacidadeKwh: z.number().optional(),
      garantiaAnos: z.number().int().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const updates: any = {}
      if (input.fabricante !== undefined) updates.fabricante = input.fabricante || null
      if (input.modelo !== undefined) updates.modelo = input.modelo || null
      if (input.quantidade !== undefined) updates.quantidade = input.quantidade
      if (input.potenciaWp !== undefined) updates.potenciaWp = input.potenciaWp
      if (input.capacidadeKwh !== undefined) updates.capacidadeKwh = String(input.capacidadeKwh)
      if (input.garantiaAnos !== undefined) updates.garantiaAnos = input.garantiaAnos
      if (Object.keys(updates).length) {
        await ctx.db.update(equipamentoProposta).set(updates)
          .where(and(
            eq(equipamentoProposta.id, input.id),
            eq(equipamentoProposta.propostaId, input.propostaId),
          )).execute()
      }
      return { ok: true }
    }),

  removerEquipamento: protectedProcedure
    .input(z.object({
      id: z.number().int().positive(),
      propostaId: z.number().int().positive(),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      // Módulo e inversor são estruturais (o dimensionamento depende deles);
      // só itens adicionais podem ser removidos por aqui.
      const [equip] = await ctx.db.select().from(equipamentoProposta)
        .where(eq(equipamentoProposta.id, input.id)).limit(1)
      if (!equip || equip.propostaId !== input.propostaId) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Item não encontrado' })
      }
      if (['modulo', 'inversor', 'microinversor'].includes(equip.tipo)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Módulo e inversor são editados em Parâmetros Técnicos, não podem ser removidos aqui.',
        })
      }
      await ctx.db.delete(equipamentoProposta)
        .where(eq(equipamentoProposta.id, input.id)).execute()
      return { ok: true }
    }),

  updateDimensionamento: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      fabricanteModulo: z.string().optional(),
      modeloModulo: z.string().optional(),
      potenciaModuloWp: z.number().optional(),
      quantidadeModulos: z.number().int().positive().optional(),
      fabricanteInversor: z.string().optional(),
      modeloInversor: z.string().optional(),
      potenciaInversorWp: z.number().optional(),
      quantidadeInversores: z.number().int().positive().optional(),
      desvioAzimutal: z.number().optional(),
      inclinacaoGraus: z.number().optional(),
      tipoSistema: z.enum(['on_grid', 'off_grid', 'hibrido']).optional(),
      // % da geração consumida no momento (não paga Fio B nem ECR); null = premissa da empresa
      pctSimultaneidade: z.number().min(0).max(100).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { propostaId } = input

      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const [dimAtual] = await ctx.db.select().from(dimTable)
        .where(eq(dimTable.propostaId, propostaId)).limit(1)
      if (!dimAtual) throw new TRPCError({ code: 'NOT_FOUND', message: 'Dimensionamento não encontrado' })

      const equipsAtuais = await ctx.db.select()
        .from(equipamentoProposta).where(eq(equipamentoProposta.propostaId, propostaId))
      const equipModuloAtual   = equipsAtuais.find((e: any) => e.tipo === 'modulo')
      const equipInversorAtual = equipsAtuais.find((e: any) => e.tipo === 'inversor' || e.tipo === 'microinversor')

      for (const equip of equipsAtuais) {
        if (equip.tipo === 'modulo') {
          const updates: any = {}
          if (input.fabricanteModulo !== undefined) updates.fabricante = input.fabricanteModulo
          if (input.modeloModulo !== undefined) updates.modelo = input.modeloModulo
          if (input.potenciaModuloWp !== undefined) updates.potenciaWp = input.potenciaModuloWp
          if (input.quantidadeModulos !== undefined) updates.quantidade = input.quantidadeModulos
          if (Object.keys(updates).length > 0) {
            await ctx.db.update(equipamentoProposta).set(updates)
              .where(eq(equipamentoProposta.id, equip.id)).execute()
          }
        } else if (equip.tipo === 'inversor' || equip.tipo === 'microinversor') {
          const updates: any = {}
          if (input.fabricanteInversor !== undefined) updates.fabricante = input.fabricanteInversor
          if (input.modeloInversor !== undefined) updates.modelo = input.modeloInversor
          if (input.potenciaInversorWp !== undefined) updates.potenciaWp = input.potenciaInversorWp
          if (input.quantidadeInversores !== undefined) updates.quantidade = input.quantidadeInversores
          if (Object.keys(updates).length > 0) {
            await ctx.db.update(equipamentoProposta).set(updates)
              .where(eq(equipamentoProposta.id, equip.id)).execute()
          }
        }
      }

      // ── Recalcula dimensionamento a partir dos valores finais (novos ou
      //    mantidos) de módulos — mesma física do sizing.engine, mas com a
      //    quantidade de módulos como fonte da verdade (não recalculada).
      const quantidadeModulosFinal = input.quantidadeModulos ?? equipModuloAtual?.quantidade ?? dimAtual.quantidadeModulos ?? 0
      const potenciaModuloWpFinal  = input.potenciaModuloWp  ?? equipModuloAtual?.potenciaWp  ?? 620
      const desvioAzimutalFinal    = input.desvioAzimutal    ?? dimAtual.desvioAzimutal    ?? 0
      const inclinacaoGrausFinal   = input.inclinacaoGraus   ?? dimAtual.inclinacaoGraus   ?? 20

      const potenciaFinalKwp = (quantidadeModulosFinal * potenciaModuloWpFinal) / 1000

      const [snap] = await ctx.db.select().from(premissasSnapshot)
        .where(eq(premissasSnapshot.propostaId, propostaId)).limit(1)
      const premissas = (snap?.dadosJson as any) ?? {}

      const irradiacaoMensal = calcularIrradiacaoMensal(desvioAzimutalFinal, inclinacaoGrausFinal)
      const taxaDesempenho   = getTaxaDesempenho((dimAtual.topologia as any) ?? 'tradicional', premissas) / 100
      const areaFator        = getAreaFatorTelhado((dimAtual.tipoTelhado as any) ?? 'ceramico', premissas)

      const diasPorMes = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
      const geracaoMensalKwh = irradiacaoMensal.map((h, i) =>
        Number((potenciaFinalKwp * h * taxaDesempenho * diasPorMes[i]).toFixed(2)))
      const geracaoAnualKwh = Number(geracaoMensalKwh.reduce((a: number, b: number) => a + b, 0).toFixed(2))

      const areaEstimadaM2 = Number((quantidadeModulosFinal * 3.10 * areaFator).toFixed(2))

      const consumoMedioMensal = Number(dimAtual.consumoMedioMensalKwh ?? 0)
      const consumoAnual = consumoMedioMensal * 12
      const percentualCompensacao = consumoAnual > 0
        ? Number(((geracaoAnualKwh / consumoAnual) * 100).toFixed(2))
        : 0

      const tarifaMediaKwh = Number(dimAtual.tarifaUsada ?? 0)
      const economiaMensalEstimada = Number(((geracaoAnualKwh / 12) * tarifaMediaKwh).toFixed(2))

      await ctx.db.update(dimTable).set({
        potenciaFinalKwp:      String(potenciaFinalKwp),
        quantidadeModulos:     quantidadeModulosFinal,
        // Não afeta o cálculo de geração — é caracterização do arranjo
        // (on-grid / off-grid / híbrido), que define se cabe bateria no kit.
        ...(input.tipoSistema !== undefined ? { tipoSistema: input.tipoSistema } : {}),
        ...(input.pctSimultaneidade !== undefined
          ? { pctSimultaneidade: input.pctSimultaneidade === null ? null : String(input.pctSimultaneidade) } : {}),
        desvioAzimutal:        desvioAzimutalFinal,
        inclinacaoGraus:       inclinacaoGrausFinal,
        areaEstimadaM2:        String(areaEstimadaM2),
        geracaoMensalKwh:      geracaoMensalKwh as any,
        geracaoAnualKwh:       String(geracaoAnualKwh),
        percentualCompensacao: String(percentualCompensacao),
        economiaMensalEstimada: String(economiaMensalEstimada),
        calculadoAutomaticamente: false,
        editadoEm: new Date(),
        editadoPor: ctx.usuario.id,
      }).where(eq(dimTable.propostaId, propostaId)).execute()

      // ── Propaga para a análise financeira (payback/VPL/TIR/economia) ──────
      // Usa o investimento JÁ EXISTENTE (precificação não muda aqui) — só a
      // geração mudou, então só o retorno financeiro precisa ser recalculado.
      const [prec] = await ctx.db.select().from(precTable)
        .where(eq(precTable.propostaId, propostaId)).limit(1)
      const [afAtual] = await ctx.db.select().from(afTable)
        .where(eq(afTable.propostaId, propostaId)).limit(1)

      const [premAtual] = await ctx.db.select().from(premissasConfig)
        .where(eq(premissasConfig.empresaId, ctx.usuario.empresaId)).limit(1)
      const dimParaGD = { ...dimAtual, ...(input.pctSimultaneidade !== undefined ? { pctSimultaneidade: input.pctSimultaneidade } : {}) }

      if (prec && afAtual && snap) {
        const financialResult = calcularFinanceiro({
          investimentoTotal: Number(prec.precoFinal),
          geracaoAnualKwh,
          tarifaInicialKwh: tarifaMediaKwh,
          premissas: {
            inflacaoEnergetica: Number(premissas.inflacaoEnergetica),
            taxaDescontoVpl: Number(premissas.taxaDescontoVpl),
            perdaEficienciaAnualTradicional: Number(
              dimAtual.topologia === 'microinversor'
                ? premissas.perdaEficienciaAnualMicroinversor
                : premissas.perdaEficienciaAnualTradicional,
            ),
            trocaInversorAnosTradicional: Number(premissas.trocaInversorAnosTradicional),
            custoTrocaInversorTrad: Number(premissas.custoTrocaInversorTrad),
          },
          topologia: (dimAtual.topologia as any) ?? 'tradicional',
          ...parametrosGD(premAtual, dimParaGD),
        })

        await ctx.db.update(afTable).set({
          economiaMensalAno1: String(financialResult.economiaMensalAno1),
          economiaAnualAno1: String(financialResult.economiaAnualAno1),
          paybackSimplesMeses: financialResult.paybackSimplesMeses,
          paybackDescontadoMeses: financialResult.paybackDescontadoMeses,
          vpl: String(financialResult.vpl),
          tir: String(financialResult.tir),
          rendimentoPrimeiroAnoPct: String(financialResult.rendimentoPrimeiroAnoPct),
          saldo25Anos: String(financialResult.saldo25Anos),
          comparativoPoupanca25a: String(financialResult.comparativoPoupanca25a),
          comparativoRendaFixa25a: String(financialResult.comparativoRendaFixa25a),
          fluxoCaixaJson: financialResult.fluxoCaixa as any,
        }).where(eq(afTable.propostaId, propostaId)).execute()
      }

      return { ok: true }
    }),

  // ─── EDIÇÃO DA PRECIFICAÇÃO ───────────────────────────────────────────────
  //
  // ESTRATÉGIA CORRETA (após análise de impacto completa):
  //
  // A tabela itemCustoProposta contém dois grupos de itens por proposta:
  //   1. Item do KIT (descricao LIKE 'Custo de Material%', tipoCusto 'avancado')
  //      → NUNCA deve ser deletado na edição. Apenas atualizado se custoKit mudou.
  //   2. Itens editáveis (instalações, homologação, administrativo, materiais)
  //      → PODEM ser deletados e reinseridos na edição.
  //
  // O bug anterior deletava TODOS os itens (inclusive o kit), causando:
  //   - Aba Precificação sem composição de custos
  //   - custoTotal inconsistente no banco
  //   - Cálculos financeiros baseados em precoFinal incorreto
  //
  updatePrecificacao: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      custoKit: z.number().positive().optional(),
      custoInstalacaoModulos: z.number().min(0).optional(),
      custoInstalacaoInversor: z.number().min(0).optional(),
      custoHomologacao: z.number().min(0).optional(),
      custoAdministrativo: z.number().min(0).optional(),
      custoMateriais: z.number().min(0).optional(),
      /** Nome antigo de custoMateriais (campo "Projeto de Engenharia" da tela). */
      custoProjeto: z.number().min(0).optional(),
      comissao: z.number().min(0).optional(),
      margemOverride: z.number().min(0).max(100).optional(),
      descontoAplicado: z.number().min(0).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { propostaId } = input

      // Valida proposta
      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      // Carrega precificação atual
      const [prec] = await ctx.db.select().from(precTable)
        .where(eq(precTable.propostaId, propostaId)).limit(1)
      if (!prec) throw new TRPCError({ code: 'NOT_FOUND', message: 'Precificação não encontrada' })

      // Carrega itens atuais
      const itensAtuais = await ctx.db.select().from(itemPrecTable)
        .where(eq(itemPrecTable.propostaId, propostaId))

      // Cada campo da tela substitui o(s) item(ns) do seu tipo; zero remove.
      // Itens que a tela não edita (ex.: itens adicionais das premissas)
      // ficam como estão. Nomes antigos são reconhecidos e regravados com o
      // nome novo (ver lib/itensCusto.ts).
      const substituir = async (tipo: Exclude<TipoItemCusto, 'kit' | 'outro'>, valor: number | undefined) => {
        if (valor === undefined) return
        for (const item of itensAtuais.filter(i => classificarItemCusto(i.descricao) === tipo)) {
          await ctx.db.delete(itemPrecTable).where(eq(itemPrecTable.id, item.id!)).execute()
        }
        if (valor > 0) {
          await ctx.db.insert(itemPrecTable).values({
            propostaId, descricao: NOME_ITEM_CUSTO[tipo], tipoCusto: 'fixo' as any,
            custoTotal: String(valor), margem: '0', incluso: true,
          }).execute()
        }
      }

      // O kit nunca é apagado — só tem o valor atualizado.
      const itemKit = itensAtuais.find(i => classificarItemCusto(i.descricao) === 'kit')
      if (input.custoKit !== undefined && itemKit?.id) {
        await ctx.db.update(itemPrecTable).set({ custoTotal: String(input.custoKit) })
          .where(eq(itemPrecTable.id, itemKit.id)).execute()
      }
      await substituir('instalacaoModulos', input.custoInstalacaoModulos)
      await substituir('instalacaoInversor', input.custoInstalacaoInversor)
      await substituir('homologacao', input.custoHomologacao)
      await substituir('administrativo', input.custoAdministrativo)
      await substituir('materiais', input.custoMateriais ?? input.custoProjeto)

      // Custo total = soma de TODOS os itens inclusos, como na criação.
      // Antes era kit + instalações + o campo "Projeto de Engenharia": ao
      // salvar, o projeto de homologação, o custo administrativo e os itens
      // adicionais das premissas continuavam listados mas saíam do preço
      // (corrigido em 2026-12-14).
      const itensFinais = await ctx.db.select().from(itemPrecTable)
        .where(eq(itemPrecTable.propostaId, propostaId))
      const custoTotal = Number(itensFinais
        .filter(i => i.incluso)
        .reduce((s, i) => s + Number(i.custoTotal), 0)
        .toFixed(2))

      const margem = input.margemOverride !== undefined ? input.margemOverride : Number(prec.margemAplicada)
      const comissao = input.comissao !== undefined ? input.comissao : Number(prec.comissaoAplicada ?? 0)
      const desconto = input.descontoAplicado !== undefined ? input.descontoAplicado : Number(prec.descontoAplicado ?? 0)

      const precoVenda = custoTotal * (1 + margem / 100)
      const comissaoValor = precoVenda * (comissao / 100)
      const precoFinal = Number((precoVenda + comissaoValor - desconto).toFixed(2))

      await ctx.db.update(precTable).set({
        custoTotal: String(custoTotal),
        margemAplicada: String(margem),
        comissaoAplicada: String(comissao),
        precoVenda: String(precoVenda),
        precoFinal: String(precoFinal),
        descontoAplicado: String(desconto),
      }).where(eq(precTable.propostaId, propostaId)).execute()

      // ── Atualiza condições comerciais proporcionalmente ao novo preço ──────
      const precAnteriorValor = Number(prec.precoFinal)
      if (precAnteriorValor > 0 && Math.abs(precoFinal - precAnteriorValor) > 0.01) {
        const ratio = precoFinal / precAnteriorValor
        const condicoesList = await ctx.db
          .select()
          .from(ccTable)
          .where(eq(ccTable.propostaId, propostaId))

        for (const cond of condicoesList) {
          const novoValorCond = Number(cond.valorTotal) * ratio
          await ctx.db
            .update(ccTable)
            .set({ valorTotal: String(novoValorCond) })
            .where(eq(ccTable.id, cond.id!))
            .execute()

          if (cond.id) {
            const parcelas = await ctx.db
              .select()
              .from(ppTable)
              .where(eq(ppTable.condicaoId, cond.id))

            for (const p of parcelas) {
              await ctx.db
                .update(ppTable)
                .set({ valor: String(Number(p.valor) * ratio) })
                .where(eq(ppTable.id, p.id!))
                .execute()
            }
          }
        }
      }
      // ─────────────────────────────────────────────────────────────────────

      // ── Recalcula fluxo de caixa com o novo precoFinal ───────────────────
      const [premAtualGD] = await ctx.db.select().from(premissasConfig)
        .where(eq(premissasConfig.empresaId, ctx.usuario.empresaId)).limit(1)
      const [dim] = await ctx.db.select().from(dimTable)
        .where(eq(dimTable.propostaId, propostaId)).limit(1)
      const [snap] = await ctx.db.select().from(premissasSnapshot)
        .where(eq(premissasSnapshot.propostaId, propostaId)).limit(1)

      if (dim && snap) {
        const prem = snap.dadosJson as any
        const novoFinanceiro = calcularFinanceiro({
          investimentoTotal: precoFinal,
          geracaoAnualKwh: Number(dim.geracaoAnualKwh),
          tarifaInicialKwh: Number(dim.tarifaUsada) || 1.0684,
          premissas: {
            inflacaoEnergetica: Number(prem.inflacaoEnergetica),
            taxaDescontoVpl: Number(prem.taxaDescontoVpl),
            perdaEficienciaAnualTradicional: Number(prem.perdaEficienciaAnualTradicional),
            trocaInversorAnosTradicional: Number(prem.trocaInversorAnosTradicional),
            custoTrocaInversorTrad: Number(prem.custoTrocaInversorTrad),
          },
          topologia: (dim.topologia as any) ?? 'tradicional',
          ...parametrosGD(premAtualGD, dim),
        })

        await ctx.db.update(afTable).set({
          investimentoTotal: String(precoFinal),
          economiaMensalAno1: String(novoFinanceiro.economiaMensalAno1),
          economiaAnualAno1: String(novoFinanceiro.economiaAnualAno1),
          paybackSimplesMeses: novoFinanceiro.paybackSimplesMeses,
          paybackDescontadoMeses: novoFinanceiro.paybackDescontadoMeses,
          vpl: String(novoFinanceiro.vpl),
          tir: String(novoFinanceiro.tir),
          rendimentoPrimeiroAnoPct: String(novoFinanceiro.rendimentoPrimeiroAnoPct),
          saldo25Anos: String(novoFinanceiro.saldo25Anos),
          fluxoCaixaJson: novoFinanceiro.fluxoCaixa as any,
        }).where(eq(afTable.propostaId, propostaId)).execute()
      }
      // ─────────────────────────────────────────────────────────────────────

      return { ok: true, precoFinal }
    }),

  // ─── EDIÇÃO DAS CONDIÇÕES COMERCIAIS ─────────────────────────────────────
  updateCondicoes: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      condicaoId: z.number().int().positive(),
      descricao: z.string().optional(),
      valorTotal: z.number().optional(),
      parcelas: z.array(z.object({
        id: z.number().int().positive().optional(),
        numeroParcela: z.number().int(),
        descricaoEvento: z.string(),
        valor: z.number(),
        percentualDoTotal: z.number(),
        prazoDias: z.number().default(0),
        tipoPrazo: z.enum(['uteis', 'corridos']).default('corridos'),
      })).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { propostaId, condicaoId } = input

      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const updates: any = {}
      if (input.descricao) updates.descricao = input.descricao
      if (input.valorTotal) updates.valorTotal = String(input.valorTotal)
      if (Object.keys(updates).length > 0) {
        await ctx.db.update(condicaoComercialTable).set(updates)
          .where(eq(condicaoComercialTable.id, condicaoId)).execute()
      }

      if (input.parcelas && input.parcelas.length > 0) {
        const valorBase = input.valorTotal ?? Number(
          (await ctx.db.select().from(condicaoComercialTable)
            .where(eq(condicaoComercialTable.id, condicaoId)).limit(1))[0]?.valorTotal ?? 0
        )

        // Validação autoritativa pela SOMA DOS VALORES (tolerância de centavos por
        // arredondamento). O valor enviado é persistido exatamente como digitado —
        // recalculá-lo a partir do percentual arredondado distorcia valores exatos
        // (ex.: R$ 10.000,00 virava R$ 9.999,68). O percentual acompanha como
        // informação derivada.
        const totalValor = input.parcelas.reduce((s, p) => s + p.valor, 0)
        if (valorBase > 0 && Math.abs(totalValor - valorBase) > 0.05) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `A soma das parcelas (R$ ${totalValor.toFixed(2)}) deve ser igual ao valor total (R$ ${valorBase.toFixed(2)}).`,
          })
        }

        await ctx.db.delete(parcelaCondicaoTable)
          .where(eq(parcelaCondicaoTable.condicaoId, condicaoId)).execute()

        await ctx.db.insert(parcelaCondicaoTable).values(
          input.parcelas.map(p => ({
            condicaoId,
            numeroParcela: p.numeroParcela,
            descricaoEvento: p.descricaoEvento,
            valor: String(p.valor),
            percentualDoTotal: String(p.percentualDoTotal),
            prazoDias: p.prazoDias,
            tipoPrazo: p.tipoPrazo,
            referenciaEvento: `marco_${p.numeroParcela}`,
            meiosPagamento: JSON.stringify(['pix', 'transferencia']),
            dadosBancariosJson: null,
          }))
        ).execute()
      }

      return { ok: true }
    }),

  // Atualiza dados gerais da proposta (datas, título, observações)
  updateDados: protectedProcedure
    .input(z.object({
      id:                   z.number().int().positive(),
      dataEmissao:          z.string().optional(),
      dataValidade:         z.string().optional().nullable(),
      tituloServico:        z.string().optional().nullable(),
      observacoesInternas:  z.string().optional().nullable(),
      responsavelId:        z.number().int().positive().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario
      if (input.responsavelId !== undefined) await validarResponsavel(ctx.db, empresaId, input.responsavelId)
      const [prop] = await ctx.db.select({ id: proposta.id }).from(proposta)
        .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const set: any = {}
      if (input.dataEmissao !== undefined)         set.dataEmissao         = input.dataEmissao
      if (input.dataValidade !== undefined)         set.dataValidade        = input.dataValidade
      if (input.tituloServico !== undefined)        set.tituloServico       = input.tituloServico
      if (input.observacoesInternas !== undefined)  set.observacoesInternas = input.observacoesInternas
      if (input.responsavelId !== undefined)        set.responsavelId       = input.responsavelId

      await ctx.db.update(proposta).set(set)
        .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, empresaId)))
        .execute()

      return { ok: true }
    }),

  // Atualiza status
  updateStatus: protectedProcedure
    .input(z.object({
      id: z.number().int().positive(),
      status: z.enum(['rascunho', 'enviada', 'aceita', 'recusada', 'expirada', 'cancelada']),
      /**
       * Data do aceite (YYYY-MM-DD), enviada pelo cliente. Vem de lá porque o
       * servidor roda em UTC no Railway: um aceite às 21h30 em Brasília (-03)
       * já é "amanhã" em UTC, e como o painel recorta por mês, isso jogaria o
       * fechamento pro mês seguinte na virada. Só é usada quando status='aceita'.
       */
      dataAceite: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const set: Record<string, any> = { status: input.status }

      // Mantém o par status/data coerente: gravada ao virar "aceita", limpa ao
      // sair de "aceita" (ex.: reabrir a proposta), pra nunca sobrar data de
      // aceite em proposta que não está mais aceita.
      set.dataAceite = input.status === 'aceita'
        ? sql`COALESCE(${input.dataAceite ?? null}, CURDATE())`
        : sql`NULL`

      // "Reabrir" (recusada/expirada → rascunho) precisa também empurrar a
      // validade pra frente — senão a checagem lazy de auto-expiração
      // (expirarPropostasVencidas, roda a cada leitura) re-expira a proposta
      // na hora seguinte, e o botão parece não fazer efeito nenhum.
      if (input.status === 'rascunho' || input.status === 'enviada') {
        const [atual] = await ctx.db.select({ dataValidade: proposta.dataValidade }).from(proposta)
          .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, ctx.usuario.empresaId))).limit(1)
        const hoje = new Date().toISOString().split('T')[0]
        if (atual && (!atual.dataValidade || dataParaISO(atual.dataValidade) < hoje)) {
          set.dataValidade = new Date(Date.now() + 5 * 86400000).toISOString().split('T')[0]
        }
      }

      await ctx.db
        .update(proposta)
        .set(set)
        .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .execute()
      return { ok: true }
    }),

  // Formaliza o contrato — pré-requisito para envio ao financeiro
  formalizar: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      // Usa pool mysql2 diretamente — Drizzle tem bugs com boolean/date em .set() e .execute()
      const pool = getRawPool()

      // 1. Verifica proposta
      const [selRows]: any = await pool.execute(
        'SELECT id, status, contrato_formalizado FROM proposta WHERE id = ? AND empresa_id = ? LIMIT 1',
        [input.id, ctx.usuario.empresaId]
      )
      const prop = (selRows as any[])[0]
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: `Proposta ${input.id} não encontrada para empresa ${ctx.usuario.empresaId}` })
      if (prop.status !== 'aceita') throw new TRPCError({ code: 'BAD_REQUEST', message: 'Apenas propostas aceitas podem ser formalizadas.' })

      // Se já formalizado, apenas retorna o estado atual
      if (Number(prop.contrato_formalizado) === 1) {
        const [vRows]: any = await pool.execute(
          'SELECT data_formalizacao FROM proposta WHERE id = ? LIMIT 1', [input.id]
        )
        const vRow = (vRows as any[])[0]
        const df = vRow?.data_formalizacao ? String(vRow.data_formalizacao).slice(0, 10) : null
        return { ok: true, dataFormalizacao: df }
      }

      // 2. Executa UPDATE
      const today = new Date().toISOString().slice(0, 10)
      await pool.execute(
        'UPDATE proposta SET contrato_formalizado = 1, data_formalizacao = ? WHERE id = ? AND empresa_id = ?',
        [today, input.id, ctx.usuario.empresaId]
      )

      // 3. Verifica resultado real no BD
      const [vfRows]: any = await pool.execute(
        'SELECT contrato_formalizado, data_formalizacao FROM proposta WHERE id = ? LIMIT 1',
        [input.id]
      )
      const vfRow = (vfRows as any[])[0]
      if (Number(vfRow?.contrato_formalizado) !== 1) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'BD não confirmou a formalização. Tente novamente.' })
      }
      const dataFormalizacao = vfRow?.data_formalizacao ? String(vfRow.data_formalizacao).slice(0, 10) : today
      return { ok: true, dataFormalizacao }
    }),

  // Atualiza blocos (ativar/desativar/reordenar)
  updateBlocos: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      blocos: z.array(z.object({
        id: z.number().int().positive(),
        ativo: z.boolean(),
        ordem: z.number().int(),
        textoOverride: z.string().optional().nullable(),
      })),
    }))
    .mutation(async ({ ctx, input }) => {
      for (const bloco of input.blocos) {
        await ctx.db
          .update(blocoTable)
          .set({ ativo: bloco.ativo, ordem: bloco.ordem, textoOverride: bloco.textoOverride ?? undefined })
          .where(eq(blocoTable.id, bloco.id))
          .execute()
      }
      return { ok: true }
    }),

  // Duplica uma proposta existente (nova versão)
  duplicate: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { empresaId, id: usuarioId } = ctx.usuario

      const [original] = await ctx.db
        .select().from(proposta)
        .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, empresaId)))
        .limit(1)

      if (!original) throw new TRPCError({ code: 'NOT_FOUND' })

      const numero = await gerarNumeroProposta(ctx.db, empresaId)
      const hoje = new Date().toISOString().split('T')[0]

      const [result] = await ctx.db.insert(proposta).values({
        ...original,
        id: undefined, numero, status: 'rascunho',
        versao: original.versao + 1,
        propostaPaiId: original.id,
        dataEmissao: hoje,
        createdBy: usuarioId,
        createdAt: undefined,
        updatedAt: undefined,
      }).execute()

      const novoId = (result as { insertId: number }).insertId
      return { propostaId: novoId, numero, ok: true }
    }),

  // Recalcula com novas premissas/inputs
  recalculate: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      consumoMensal: z.array(z.number()).optional(),
      topologia: z.enum(['tradicional', 'microinversor', 'otimizador']).optional(),
      potenciaFinalKwpManual: z.number().optional(),
      custoKitFotovoltaico: z.number().optional(),
      margemOverride: z.number().optional(),
      comissao: z.number().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const [snap] = await ctx.db.select().from(premissasSnapshot)
        .where(eq(premissasSnapshot.propostaId, input.propostaId)).limit(1)
      if (!snap) throw new TRPCError({ code: 'NOT_FOUND', message: 'Snapshot de premissas não encontrado' })

      const [dimAtual] = await ctx.db.select().from(dimTable)
        .where(eq(dimTable.propostaId, input.propostaId)).limit(1)

      const [precAtual] = await ctx.db.select().from(precTable)
        .where(eq(precTable.propostaId, input.propostaId)).limit(1)

      const premissas = snap.dadosJson as any
      const consumoMensal = input.consumoMensal
        ?? (dimAtual?.consumoMensalReferencia as number[])
        ?? [500]
      const topologia = input.topologia ?? (dimAtual?.topologia as any) ?? 'microinversor'
      const tarifaMedia = Number(dimAtual?.tarifaUsada) || 1.0684

      // Mesmo motor nos dois modos. O modo kWp manual tinha conta própria
      // (5,6 × 78,5% fixos, geração igual em todos os meses, sem inclinação,
      // orientação nem topologia) — substituída em 2026-11-11.
      const novoSizing = calcularDimensionamento({
        consumoMensalKwh: consumoMensal,
        tarifaMediaKwh: tarifaMedia,
        cip: 0,
        topologia,
        tipoTelhado: (dimAtual?.tipoTelhado as any) ?? 'ceramico',
        desvioAzimutal: dimAtual?.desvioAzimutal ?? 0,
        inclinacaoGraus: dimAtual?.inclinacaoGraus ?? 20,
        potenciaFinalKwpManual: input.potenciaFinalKwpManual,
        potenciaModuloWp: dimAtual?.potenciaModuloWp ?? undefined,
        premissas,
      })

      await ctx.db.update(dimTable).set({
        consumoMedioMensalKwh: String(novoSizing.consumoMedioMensal),
        potenciaFinalKwp: String(novoSizing.potenciaFinalKwp),
        quantidadeModulos: novoSizing.quantidadeModulosAproximada,
        geracaoAnualKwh: String(novoSizing.geracaoAnualKwh),
        geracaoMensalKwh: novoSizing.geracaoMensalKwh,
        economiaMensalEstimada: String(novoSizing.economiaMensalEstimada),
        calculadoAutomaticamente: !input.potenciaFinalKwpManual,
        editadoEm: input.potenciaFinalKwpManual ? new Date() : undefined,
        editadoPor: input.potenciaFinalKwpManual ? ctx.usuario.id : undefined,
      }).where(eq(dimTable.propostaId, input.propostaId)).execute()

      return { ok: true, sizing: novoSizing }
    }),

  // ─── RECALCULA A ANÁLISE FINANCEIRA DOS RASCUNHOS (regras GD 2027) ───────
  // Decisão do usuário (14/12/2026): só rascunhos são recalculados — propostas
  // enviadas mantêm os números que o cliente já viu. "simular" devolve o antes
  // e o depois sem gravar nada.
  recalcularFinanceiroRascunhos: protectedProcedure
    .input(z.object({ simular: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.usuario.role !== 'admin') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Somente administradores.' })
      }
      const [premAtualGD] = await ctx.db.select().from(premissasConfig)
        .where(eq(premissasConfig.empresaId, ctx.usuario.empresaId)).limit(1)
      const props = await ctx.db.select({ id: proposta.id, numero: proposta.numero })
        .from(proposta)
        .where(and(
          eq(proposta.empresaId, ctx.usuario.empresaId),
          eq(proposta.status, 'rascunho'),
          eq(proposta.tipoProposta, 'fotovoltaico'),
          eq(proposta.isTemplate, false),
          eq(proposta.arquivada, false),
        ))
      const resultado: any[] = []
      for (const p of props) {
        const [dim]  = await ctx.db.select().from(dimTable).where(eq(dimTable.propostaId, p.id)).limit(1)
        const [prec] = await ctx.db.select().from(precTable).where(eq(precTable.propostaId, p.id)).limit(1)
        const [af]   = await ctx.db.select().from(afTable).where(eq(afTable.propostaId, p.id)).limit(1)
        const [snap] = await ctx.db.select().from(premissasSnapshot).where(eq(premissasSnapshot.propostaId, p.id)).limit(1)
        if (!dim || !prec || !af || !snap || !Number(dim.geracaoAnualKwh) || !Number(prec.precoFinal)) {
          resultado.push({ numero: p.numero, pulada: 'sem dimensionamento/precificação' })
          continue
        }
        const prem = snap.dadosJson as any
        const novo = calcularFinanceiro({
          investimentoTotal: Number(prec.precoFinal),
          geracaoAnualKwh: Number(dim.geracaoAnualKwh),
          tarifaInicialKwh: Number(dim.tarifaUsada) || 1.0684,
          premissas: {
            inflacaoEnergetica: Number(prem.inflacaoEnergetica),
            taxaDescontoVpl: Number(prem.taxaDescontoVpl),
            perdaEficienciaAnualTradicional: Number(
              dim.topologia === 'microinversor'
                ? (prem.perdaEficienciaAnualMicroinversor ?? prem.perdaEficienciaAnualTradicional)
                : prem.perdaEficienciaAnualTradicional,
            ),
            trocaInversorAnosTradicional: Number(prem.trocaInversorAnosTradicional),
            custoTrocaInversorTrad: Number(prem.custoTrocaInversorTrad),
          },
          topologia: (dim.topologia as any) ?? 'tradicional',
          ...parametrosGD(premAtualGD, dim),
        })
        resultado.push({
          numero: p.numero,
          paybackAntesMeses: af.paybackSimplesMeses,
          paybackDepoisMeses: novo.paybackSimplesMeses,
          economiaMensalAntes: Number(af.economiaMensalAno1),
          economiaMensalDepois: novo.economiaMensalAno1,
        })
        if (!input.simular) {
          await ctx.db.update(afTable).set({
            economiaMensalAno1: String(novo.economiaMensalAno1),
            economiaAnualAno1: String(novo.economiaAnualAno1),
            paybackSimplesMeses: novo.paybackSimplesMeses,
            paybackDescontadoMeses: novo.paybackDescontadoMeses,
            vpl: String(novo.vpl),
            tir: String(novo.tir),
            rendimentoPrimeiroAnoPct: String(novo.rendimentoPrimeiroAnoPct),
            saldo25Anos: String(novo.saldo25Anos),
            comparativoPoupanca25a: String(novo.comparativoPoupanca25a),
            comparativoRendaFixa25a: String(novo.comparativoRendaFixa25a),
            fluxoCaixaJson: novo.fluxoCaixa as any,
          }).where(eq(afTable.propostaId, p.id)).execute()
        }
      }
      return { simulado: input.simular, total: resultado.length, resultado }
    }),

  // ─── MIGRAÇÃO: CORRIGE SNAPSHOTS COM TROCA INVERSOR ZERADA ──────────────
  // Executa UMA vez para retroagir a correção das premissas de troca de inversor
  // em propostas criadas antes do ajuste nas premissas_config.
  fixSnapshotsTrocaInversor: protectedProcedure
    .input(z.object({
      anosTroca: z.number().int().positive().default(12),
      pctCusto: z.number().positive().default(15),
    }))
    .mutation(async ({ ctx, input }) => {
      const [premAtualGD] = await ctx.db.select().from(premissasConfig)
        .where(eq(premissasConfig.empresaId, ctx.usuario.empresaId)).limit(1)
      const snaps = await ctx.db.select().from(premissasSnapshot)

      let corrigidos = 0
      for (const snap of snaps) {
        const dados = snap.dadosJson as any
        if (Number(dados.trocaInversorAnosTradicional) > 0) continue // já ok

        const novosDados = {
          ...dados,
          trocaInversorAnosTradicional: input.anosTroca,
          custoTrocaInversorTrad: input.pctCusto,
        }

        await ctx.db.update(premissasSnapshot)
          .set({ dadosJson: novosDados as any })
          .where(eq(premissasSnapshot.propostaId, snap.propostaId))
          .execute()

        // Recalcula o fluxo de caixa com as premissas corrigidas
        const [dim] = await ctx.db.select().from(dimTable)
          .where(eq(dimTable.propostaId, snap.propostaId)).limit(1)
        const [af] = await ctx.db.select().from(afTable)
          .where(eq(afTable.propostaId, snap.propostaId)).limit(1)

        if (dim && af) {
          const novoFinanceiro = calcularFinanceiro({
            investimentoTotal: Number(af.investimentoTotal),
            geracaoAnualKwh: Number(dim.geracaoAnualKwh),
            tarifaInicialKwh: Number(dim.tarifaUsada) || 1.0684,
            premissas: {
              inflacaoEnergetica: Number(novosDados.inflacaoEnergetica),
              taxaDescontoVpl: Number(novosDados.taxaDescontoVpl),
              perdaEficienciaAnualTradicional: Number(novosDados.perdaEficienciaAnualTradicional),
              trocaInversorAnosTradicional: input.anosTroca,
              custoTrocaInversorTrad: input.pctCusto,
            },
            topologia: (dim.topologia as any) ?? 'tradicional',
            ...parametrosGD(premAtualGD, dim),
          })

          await ctx.db.update(afTable).set({
            paybackSimplesMeses: novoFinanceiro.paybackSimplesMeses,
            paybackDescontadoMeses: novoFinanceiro.paybackDescontadoMeses,
            vpl: String(novoFinanceiro.vpl),
            tir: String(novoFinanceiro.tir),
            saldo25Anos: String(novoFinanceiro.saldo25Anos),
            fluxoCaixaJson: novoFinanceiro.fluxoCaixa as any,
          }).where(eq(afTable.propostaId, snap.propostaId)).execute()
        }

        corrigidos++
      }

      return { ok: true, corrigidos }
    }),

// ─── CRIAR PROPOSTA DE SERVIÇO GERAL ─────────────────────────────────────────
  createServico: protectedProcedure
    .input(
      z.object({
        clienteId: z.number().int().positive(),
        tituloServico: z.string().min(1, 'Informe o título do serviço'),
        responsavelId: z.number().int().positive({ message: 'Informe o responsável pela proposta' }),
        dataEmissao: z.string(),
        dataValidade: z.string().optional(),
        observacoesInternas: z.string().optional(),
        propostaRapida: z.boolean().optional(),
        modeloProposta: z.enum(['classico', 'direto_ao_ponto']).default('classico'),
        itens: z.array(z.object({
          descricao: z.string().min(1),
          unidade: z.string().default('un'),
          quantidade: z.number().positive(),
          valorUnitario: z.number().min(0),
        })).min(1, 'Adicione ao menos um item'),
        descontoAvista: z.number().optional(),
        marcoParcelas: z.array(z.object({
          descricao: z.string(),
          percentual: z.number(),
          prazoDias: z.number(),
          tipoPrazo: z.enum(['uteis', 'corridos']),
        })).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { empresaId, id: usuarioId } = ctx.usuario
      await validarResponsavel(ctx.db, empresaId, input.responsavelId)

      const [cli] = await ctx.db.select().from(cliente)
        .where(and(eq(cliente.id, input.clienteId), eq(cliente.empresaId, empresaId)))
        .limit(1)
      if (!cli) throw new TRPCError({ code: 'NOT_FOUND', message: 'Cliente não encontrado' })

      const valorTotal = input.itens.reduce((sum, i) => sum + i.quantidade * i.valorUnitario, 0)
      const numero = await gerarNumeroProposta(ctx.db, empresaId)

      const [propostaResult] = await ctx.db.insert(proposta).values({
        empresaId, numero,
        tipoProposta: 'servico_geral',
        clienteId: input.clienteId,
        usuarioId, responsavelId: input.responsavelId, status: 'rascunho', versao: 1,
        modeloProposta: input.modeloProposta,
        tituloServico: input.tituloServico,
        dataEmissao: input.dataEmissao,
        dataValidade: input.dataValidade,
        observacoesInternas: input.observacoesInternas,
        createdBy: usuarioId,
      }).execute()

      const propostaId = (propostaResult as { insertId: number }).insertId

      for (let i = 0; i < input.itens.length; i++) {
        const item = input.itens[i]
        const total = item.quantidade * item.valorUnitario
        await ctx.db.insert(itemServicoProposta).values({
          propostaId,
          descricao: item.descricao,
          unidade: item.unidade,
          quantidade: String(item.quantidade),
          valorUnitario: String(item.valorUnitario),
          valorTotal: String(total),
          ordem: i + 1,
        }).execute()
      }

      const [emp] = await ctx.db
        .select({ bancoPixChave: empresa.bancoPixChave, bancoNome: empresa.bancoNome })
        .from(empresa).where(eq(empresa.id, empresaId)).limit(1)

      const dadosBancarios = { banco: emp?.bancoNome ?? undefined, pixChave: emp?.bancoPixChave ?? undefined }

      // Fluxo de serviço geral ainda não expõe a tela de condições manuais
      // (ver create acima) — mantém o comportamento de sempre (financiamento
      // e cartão inclusos por padrão) até ganhar a mesma etapa.
      const condicoes = gerarCondicoesCompletasAtomTech(propostaId, valorTotal, dadosBancarios, {
        descontoAvista: input.descontoAvista,
        marcosCustom: input.marcoParcelas,
      })

      for (const cond of condicoes) {
        const [condResult] = await ctx.db.insert(ccTable).values({
          propostaId, tipo: cond.tipo, descricao: cond.descricao,
          valorTotal: String(cond.valorTotal), ativa: cond.ativa, ordem: cond.ordem,
        }).execute()

        const condId = (condResult as { insertId: number }).insertId

        for (const parcela of cond.parcelas) {
          await ctx.db.insert(ppTable).values({
            condicaoId: condId,
            numeroParcela: parcela.numeroParcela,
            descricaoEvento: parcela.descricaoEvento,
            valor: String(parcela.valor),
            percentualDoTotal: parcela.percentualDoTotal ? String(parcela.percentualDoTotal) : undefined,
            prazoDias: parcela.prazoDias,
            tipoPrazo: parcela.tipoPrazo,
            referenciaEvento: parcela.referenciaEvento,
            meiosPagamento: parcela.meiosPagamento,
            dadosBancariosJson: parcela.dadosBancarios as any,
          }).execute()
        }
      }

      // Proposta rápida: só capa + escopo + condições + aceite/contato,
      // sem os blocos institucionais (reativáveis depois em "Blocos da Proposta").
      // Só se aplica ao modelo clássico — "Direto ao Ponto" já nasce enxuto e
      // reordenado (ver BLOCOS_DIRETO_SERVICO em shared.ts).
      const BLOCOS_RAPIDA = new Set(['capa', 'escopo_servico', 'condicoes_comerciais', 'aceite', 'contato'])
      const blocosServicoParaInserir = input.modeloProposta === 'direto_ao_ponto' ? BLOCOS_DIRETO_SERVICO : BLOCOS_SERVICO_PADRAO
      for (const bloco of blocosServicoParaInserir) {
        const ativo = input.modeloProposta === 'direto_ao_ponto'
          ? (bloco.ativo ?? true)
          : input.propostaRapida ? BLOCOS_RAPIDA.has(bloco.tipo) : (bloco.ativo ?? true)
        await ctx.db.insert(blocoTable).values({
          propostaId, tipoBloco: bloco.tipo, ativo, ordem: bloco.ordem,
        }).execute()
      }

      return { propostaId, numero, ok: true }
    }),

  // ─── EDITAR ITENS DO SERVIÇO ──────────────────────────────────────────────
  updateItensServico: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      itens: z.array(z.object({
        id: z.number().int().positive().optional(),
        descricao: z.string().min(1),
        unidade: z.string().default('un'),
        quantidade: z.number().positive(),
        valorUnitario: z.number().min(0),
        ordem: z.number().int().optional(),
      })).min(1),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      await ctx.db.delete(itemServicoProposta)
        .where(eq(itemServicoProposta.propostaId, input.propostaId)).execute()

      for (let i = 0; i < input.itens.length; i++) {
        const item = input.itens[i]
        const total = item.quantidade * item.valorUnitario
        await ctx.db.insert(itemServicoProposta).values({
          propostaId: input.propostaId,
          descricao: item.descricao,
          unidade: item.unidade,
          quantidade: String(item.quantidade),
          valorUnitario: String(item.valorUnitario),
          valorTotal: String(total),
          ordem: item.ordem ?? i + 1,
        }).execute()
      }

      const novoTotal = input.itens.reduce((s, i) => s + i.quantidade * i.valorUnitario, 0)
      const conds = await ctx.db.select().from(ccTable).where(eq(ccTable.propostaId, input.propostaId))
      for (const cond of conds) {
        const ratio = novoTotal / Number(cond.valorTotal || 1)
        await ctx.db.update(ccTable).set({ valorTotal: String(novoTotal) })
          .where(eq(ccTable.id, cond.id!)).execute()
        const parcelas = await ctx.db.select().from(ppTable).where(eq(ppTable.condicaoId, cond.id!))
        for (const p of parcelas) {
          await ctx.db.update(ppTable).set({ valor: String(Number(p.valor) * ratio) })
            .where(eq(ppTable.id, p.id!)).execute()
        }
      }

      return { ok: true, valorTotal: novoTotal }
    }),

// ─── PRAZO DE EXECUÇÃO ───────────────────────────────────────────────────────
  updatePrazoExecucao: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      prazoExecucao: z.string().max(300),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select({ id: proposta.id }).from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      await ctx.db.update(proposta)
        .set({ prazoExecucao: input.prazoExecucao || null } as any)
        .where(eq(proposta.id, input.propostaId))
        .execute()
      return { ok: true }
    }),

  // ─── ADICIONAR CONDIÇÃO COMERCIAL ─────────────────────────────────────────
  addCondicao: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      tipo: z.enum(['avista', 'parcelado_marcos', 'financiamento', 'cartao']),
      descricao: z.string().optional(),
      valorTotal: z.number().positive(),
      parcelas: z.array(z.object({
        numeroParcela: z.number().int(),
        descricaoEvento: z.string(),
        percentualDoTotal: z.number(),
        prazoDias: z.number().default(0),
        tipoPrazo: z.enum(['uteis', 'corridos']).default('corridos'),
      })).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select({ id: proposta.id }).from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const ordemAtual = await ctx.db.select({ ordem: ccTable.ordem }).from(ccTable)
        .where(eq(ccTable.propostaId, input.propostaId))
      const novaOrdem = ordemAtual.length > 0 ? Math.max(...ordemAtual.map(c => c.ordem ?? 0)) + 1 : 0

      const descricaoDefault: Record<string, string> = {
        avista: 'Pagamento à Vista',
        parcelado_marcos: 'Pagamento Parcelado',
        financiamento: 'Financiamento Bancário',
        cartao: 'Cartão de Crédito',
      }

      const [condResult] = await ctx.db.insert(ccTable).values({
        propostaId: input.propostaId,
        tipo: input.tipo,
        descricao: input.descricao ?? descricaoDefault[input.tipo],
        valorTotal: String(input.valorTotal),
        ativa: true,
        ordem: novaOrdem,
      }).execute()

      const condId = (condResult as { insertId: number }).insertId

      const parcelas = input.parcelas && input.parcelas.length > 0
        ? input.parcelas
        : [{ numeroParcela: 1, descricaoEvento: descricaoDefault[input.tipo], percentualDoTotal: 100, prazoDias: 0, tipoPrazo: 'corridos' as const }]

      for (const p of parcelas) {
        await ctx.db.insert(ppTable).values({
          condicaoId: condId,
          numeroParcela: p.numeroParcela,
          descricaoEvento: p.descricaoEvento,
          valor: String((input.valorTotal * p.percentualDoTotal) / 100),
          percentualDoTotal: String(p.percentualDoTotal),
          prazoDias: p.prazoDias,
          tipoPrazo: p.tipoPrazo,
          referenciaEvento: `marco_${p.numeroParcela}`,
          meiosPagamento: JSON.stringify(['pix', 'transferencia']),
          dadosBancariosJson: null,
        }).execute()
      }

      return { ok: true, condId }
    }),

  // ─── CONDIÇÃO DE FECHAMENTO (pagamento misto) ─────────────────────────────
  // Criada em 2026-09-18. Caso real: cliente fecha pagando parte no cartão (com
  // parcelamento próprio) e parte em PIX. As condições OFERTADAS na proposta
  // continuam intactas — esta é gravada à parte, marcada com deFechamento, e é
  // ela que o contrato e a importação no AGF passam a usar.
  //
  // Cada "parte" vira um grupo de parcelas com forma e parcelamento próprios; a
  // numeração das parcelas é contínua entre as partes, porque o AGF importa a
  // condição inteira como uma sequência de contas a receber.
  salvarCondicaoFechamento: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      desconto: z.number().min(0).default(0),
      mostrarDesconto: z.boolean().default(true),
      partes: z.array(z.object({
        forma: z.string().min(1).max(40),
        valor: z.number().positive(),
        numParcelas: z.number().int().min(1).max(60).default(1),
        prazoDias: z.number().int().min(0).default(0),
        tipoPrazo: z.enum(['uteis', 'corridos']).default('corridos'),
        descricao: z.string().max(200).optional(),
      })).min(1),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select({ id: proposta.id }).from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      // Valor ofertado no momento do fechamento — snapshot, nunca sobrescrito.
      const [prec] = await ctx.db.select({ precoFinal: precTable.precoFinal }).from(precTable)
        .where(eq(precTable.propostaId, input.propostaId)).limit(1)
      const valorOriginal = prec ? Number(prec.precoFinal) : null

      const valorTotal = input.partes.reduce((s, p) => s + p.valor, 0)
      if (valorTotal <= 0) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'O valor total do fechamento precisa ser maior que zero.' })
      }

      // Substitui a anterior: a condição de fechamento é única por proposta —
      // redefinir o combinado sobrescreve, não acumula.
      const anteriores = await ctx.db.select({ id: ccTable.id }).from(ccTable)
        .where(and(eq(ccTable.propostaId, input.propostaId), eq(ccTable.deFechamento, true)))
      for (const a of anteriores) {
        await ctx.db.delete(ppTable).where(eq(ppTable.condicaoId, a.id!)).execute()
        await ctx.db.delete(ccTable).where(eq(ccTable.id, a.id!)).execute()
      }

      const resumo = input.partes
        .map(p => `${rotuloForma(p.forma)} ${fmtBRLServidor(p.valor)}${p.numParcelas > 1 ? ` em ${p.numParcelas}x` : ''}`)
        .join(' + ')

      // Quantas linhas de cobrança cada parte gera de fato. Cartão e
      // financiamento: uma só (a Atom recebe do terceiro de uma vez).
      const linhasDe = (p: { forma: string; numParcelas: number }) =>
        FORMAS_RECEBIMENTO_UNICO.has(p.forma) ? 1 : p.numParcelas

      const [condResult] = await ctx.db.insert(ccTable).values({
        propostaId: input.propostaId,
        // 'misto' só quando há mais de uma forma; com uma só, o tipo real
        // descreve melhor o que foi contratado.
        tipo: input.partes.length > 1 ? 'misto' : 'parcelado_marcos',
        descricao: resumo.slice(0, 200),
        valorTotal: String(valorTotal),
        ativa: true,
        ordem: 99,   // sempre por último entre as condições da proposta
        deFechamento: true,
        valorOriginal: valorOriginal !== null ? String(valorOriginal) : null,
        desconto: String(input.desconto),
        mostrarDesconto: input.mostrarDesconto,
      }).execute()
      const condId = (condResult as { insertId: number }).insertId

      let numero = 0
      for (let g = 0; g < input.partes.length; g++) {
        const parte = input.partes[g]
        const nLinhas = linhasDe(parte)
        const unico = FORMAS_RECEBIMENTO_UNICO.has(parte.forma)
        // Divide em centavos e joga a sobra na última parcela, pra soma das
        // parcelas bater exatamente com o valor da parte (1000/3 não fecha).
        const centavos = Math.round(parte.valor * 100)
        const base = Math.floor(centavos / nLinhas)
        for (let i = 0; i < nLinhas; i++) {
          numero++
          const cent = i === nLinhas - 1
            ? centavos - base * (nLinhas - 1)
            : base
          const valorParcela = cent / 100
          const desc = parte.descricao?.trim()
            || (unico
              ? `${rotuloForma(parte.forma)}${parte.numParcelas > 1 ? ` — em até ${parte.numParcelas}x` : ''}`
              : `${rotuloForma(parte.forma)}${nLinhas > 1 ? ` — parcela ${i + 1}/${nLinhas}` : ''}`)
          await ctx.db.insert(ppTable).values({
            condicaoId: condId,
            numeroParcela: numero,
            descricaoEvento: desc,
            valor: String(valorParcela),
            percentualDoTotal: String(Math.round((valorParcela / valorTotal) * 10000) / 100),
            // Parcelas seguintes de uma mesma parte caem a cada 30 dias a
            // partir do prazo informado — o padrão de cartão e carnê.
            prazoDias: parte.prazoDias + i * 30,
            tipoPrazo: parte.tipoPrazo,
            referenciaEvento: `fechamento_${g + 1}_${i + 1}`,
            // array direto (não JSON.stringify): a coluna é json() tipada como
            // string[], e o drizzle serializa sozinho.
            meiosPagamento: [parte.forma],
            dadosBancariosJson: null,
            formaPagamento: parte.forma,
            grupoForma: g,
            // Só nas formas de recebimento único: quantas vezes o cliente
            // dividiu com o terceiro. Nas demais é null (as parcelas reais
            // já estão nas linhas).
            parcelasForma: unico && parte.numParcelas > 1 ? parte.numParcelas : null,
          }).execute()
        }
      }

      return { ok: true, condId, valorTotal, parcelas: numero }
    }),

  removerCondicaoFechamento: protectedProcedure
    .input(z.object({ propostaId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select({ id: proposta.id }).from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const alvos = await ctx.db.select({ id: ccTable.id }).from(ccTable)
        .where(and(eq(ccTable.propostaId, input.propostaId), eq(ccTable.deFechamento, true)))
      for (const a of alvos) {
        await ctx.db.delete(ppTable).where(eq(ppTable.condicaoId, a.id!)).execute()
        await ctx.db.delete(ccTable).where(eq(ccTable.id, a.id!)).execute()
      }
      return { ok: true, removidas: alvos.length }
    }),

  // ─── EXCLUIR CONDIÇÃO COMERCIAL ───────────────────────────────────────────
  deleteCondicao: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      condicaoId: z.number().int().positive(),
    }))
    .mutation(async ({ ctx, input }) => {
      const [prop] = await ctx.db.select({ id: proposta.id }).from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, ctx.usuario.empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      await ctx.db.delete(ppTable).where(eq(ppTable.condicaoId, input.condicaoId)).execute()
      await ctx.db.delete(ccTable).where(eq(ccTable.id, input.condicaoId)).execute()
      return { ok: true }
    }),

// Exclui proposta e todos os registros relacionados
  // ── Arquivar / desarquivar ────────────────────────────────────────────────
  // Substitui a exclusão definitiva (2026-08-31). O `delete` abaixo apaga a
  // proposta e toda a cascata sem deixar rastro — foi o que produziu os
  // buracos de numeração (AT-2026-06046 entre outros), impossíveis de auditar
  // depois. A tela usa estes dois; o `delete` ficou sem uso no app.
  // ── Assinatura eletrônica do contrato ───────────────────────────────────
  // O envio em si é no endpoint HTTP /contrato/enviar-assinatura (precisa
  // renderizar o PDF). Aqui só se lê o estado e se atualiza contra a ZapSign.
  assinaturaContrato: protectedProcedure
    .input(z.object({ propostaId: z.number().int().positive(), atualizar: z.boolean().default(false) }))
    .query(async ({ ctx, input }) => {
      const pool = getRawPool()
      const [rows]: any = await pool.execute(
        `SELECT id, doc_token AS docToken, open_id AS openId, nome_documento AS nomeDocumento,
                status, signatarios, criado_em AS criadoEm, atualizado_em AS atualizadoEm
           FROM contrato_assinatura
          WHERE proposta_id = ? AND empresa_id = ? AND cancelada = 0
          ORDER BY id DESC LIMIT 1`,
        [input.propostaId, ctx.usuario.empresaId],
      )
      const atual = (rows as any[])[0]
      if (!atual) return null

      // O webhook da ZapSign (/zapsign/webhook) mantém o status em dia; o
      // `atualizar` fica como recurso manual caso algum aviso se perca.
      const finalizado = ['signed', 'refused', 'canceled'].includes(String(atual.status))
      if (input.atualizar && !finalizado) {
        try {
          const { sincronizarAssinatura, zapsignConfigurado } = await import('../services/zapsign')
          if (zapsignConfigurado()) {
            const s = await sincronizarAssinatura(atual.docToken)
            if (s?.cancelada) return null
            if (s) return { ...atual, status: s.status, signatarios: s.signatarios }
          }
        } catch (e) {
          console.error('[zapsign] falha ao atualizar status:', e)
        }
      }
      return {
        ...atual,
        signatarios: typeof atual.signatarios === 'string'
          ? JSON.parse(atual.signatarios) : atual.signatarios,
      }
    }),

  // Link de assinatura ao CONTRATANTE pelo WhatsApp do próprio bot. O envio
  // automático por WhatsApp da ZapSign é cobrado à parte; antes a equipe copiava
  // o link e mandava à mão. Efeito colateral conhecido: mensagem saída deste
  // número pausa o bot por 24h naquele chat (o n8n trata como atendimento
  // humano) — adequado, já que a conversa sobre o contrato é da equipe.
  enviarLinkAssinaturaWhatsapp: protectedProcedure
    .input(z.object({ propostaId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const pool = getRawPool()
      const [rows]: any = await pool.execute(
        `SELECT a.signatarios, p.numero, c.tipo_pessoa, c.telefone, c.responsavel_telefone
           FROM contrato_assinatura a
           JOIN proposta p ON p.id = a.proposta_id
           LEFT JOIN cliente c ON c.id = p.cliente_id
          WHERE a.proposta_id = ? AND a.empresa_id = ? AND a.cancelada = 0
          ORDER BY a.id DESC LIMIT 1`,
        [input.propostaId, ctx.usuario.empresaId],
      )
      const reg = (rows as any[])[0]
      if (!reg) throw new TRPCError({ code: 'NOT_FOUND', message: 'Esta proposta não tem contrato enviado para assinatura.' })

      const sigs = typeof reg.signatarios === 'string' ? JSON.parse(reg.signatarios) : (reg.signatarios ?? [])
      // O contratante é sempre o primeiro signatário (ordem do envio).
      const contratante = sigs[0]
      if (!contratante?.signUrl) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Link de assinatura do contratante indisponível.' })
      if (contratante.status === 'signed') throw new TRPCError({ code: 'BAD_REQUEST', message: `${contratante.nome} já assinou.` })

      // Mesma regra do envio à ZapSign: em PJ quem assina é o representante legal.
      const telefone = (reg.tipo_pessoa === 'juridica' ? reg.responsavel_telefone : reg.telefone) || reg.telefone
      if (!telefone) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cliente sem telefone no cadastro — preencha para enviar pelo WhatsApp, ou copie o link.' })
      }

      const { enviarTexto, resolverChatId, telefoneParaChatId } = await import('../services/whatsapp')
      const montado = telefoneParaChatId(telefone)
      const chatId = montado ? await resolverChatId(montado) : null
      if (!chatId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `O telefone ${telefone} não tem WhatsApp ativo. Copie o link e envie por outro meio.` })
      }

      const nome = String(contratante.nome ?? '').trim().split(/\s+/)[0] ?? ''
      const saudacao = nome ? `Olá, ${nome.charAt(0).toUpperCase()}${nome.slice(1).toLowerCase()}.` : 'Olá.'
      const texto = `${saudacao}\n\n`
        + `Segue o link para a assinatura eletrônica do contrato referente à proposta ${reg.numero}, da Atom Tech:\n`
        + `${contratante.signUrl}\n\n`
        + 'A assinatura é feita pelo próprio navegador, sem necessidade de instalar aplicativos. '
        + 'Em caso de dúvida, nossa equipe está à disposição por este número.'

      const r = await enviarTexto(chatId, texto, { acaoDoUsuario: true })
      if (!r.ok) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `Falha no envio pelo WhatsApp: ${r.erro}` })
      return { ok: true, telefone }
    }),

  // Cancela o envio: exclui o documento na ZapSign (links deixam de valer —
  // irreversível) e marca o registro como cancelado. Usado quando o contrato
  // saiu com erro e precisa ser reenviado, ou num envio de teste.
  cancelarAssinatura: protectedProcedure
    .input(z.object({ propostaId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const pool = getRawPool()
      const [rows]: any = await pool.execute(
        `SELECT id, doc_token AS docToken, status FROM contrato_assinatura
          WHERE proposta_id = ? AND empresa_id = ? AND cancelada = 0
          ORDER BY id DESC LIMIT 1`,
        [input.propostaId, ctx.usuario.empresaId],
      )
      const atual = (rows as any[])[0]
      if (!atual) throw new TRPCError({ code: 'NOT_FOUND', message: 'Nenhum envio ativo para cancelar.' })
      if (atual.status === 'signed') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Contrato já assinado por todos — não pode ser cancelado.' })
      }
      const { excluirDocumento } = await import('../services/zapsign')
      await excluirDocumento(atual.docToken)
      await pool.execute(
        `UPDATE contrato_assinatura SET cancelada = 1, status = 'canceled', atualizado_em = NOW() WHERE id = ?`,
        [atual.id],
      )
      return { ok: true }
    }),

  arquivar: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { empresaId, id: usuarioId } = ctx.usuario
      const pool = getRawPool()
      const [r]: any = await pool.execute(
        `UPDATE proposta SET arquivada = 1, arquivada_em = NOW(), arquivada_por = ?
          WHERE id = ? AND empresa_id = ?`,
        [usuarioId ?? null, input.id, empresaId],
      )
      if (!r?.affectedRows) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })
      return { ok: true }
    }),

  desarquivar: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario
      const pool = getRawPool()
      const [r]: any = await pool.execute(
        `UPDATE proposta SET arquivada = 0, arquivada_em = NULL, arquivada_por = NULL
          WHERE id = ? AND empresa_id = ?`,
        [input.id, empresaId],
      )
      if (!r?.affectedRows) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })
      return { ok: true }
    }),

  // MANTIDO só por compatibilidade — não é mais chamado pela interface.
  // Apaga em definitivo, sem rastro. Preferir `arquivar`.
  delete: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario

      const [prop] = await ctx.db
        .select()
        .from(proposta)
        .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, empresaId)))
        .limit(1)

      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      // Cascata manual: parcelas → condicoes → itens → prec → af → blocos → equips → dim → snapshot → proposta
      const conds = await ctx.db.select({ id: ccTable.id }).from(ccTable).where(eq(ccTable.propostaId, input.id))
      for (const c of conds) {
        await ctx.db.delete(ppTable).where(eq(ppTable.condicaoId, c.id!)).execute()
      }
      await ctx.db.delete(ccTable)             .where(eq(ccTable.propostaId,            input.id)).execute()
      await ctx.db.delete(itemPrecTable)        .where(eq(itemPrecTable.propostaId,       input.id)).execute()
      await ctx.db.delete(precTable)            .where(eq(precTable.propostaId,           input.id)).execute()
      await ctx.db.delete(afTable)              .where(eq(afTable.propostaId,             input.id)).execute()
      await ctx.db.delete(blocoTable)           .where(eq(blocoTable.propostaId,          input.id)).execute()
      await ctx.db.delete(equipamentoProposta)  .where(eq(equipamentoProposta.propostaId, input.id)).execute()
      await ctx.db.delete(itemServicoProposta)  .where(eq(itemServicoProposta.propostaId, input.id)).execute()
      await ctx.db.delete(dimTable)             .where(eq(dimTable.propostaId,            input.id)).execute()
      await ctx.db.delete(premissasSnapshot)    .where(eq(premissasSnapshot.propostaId,   input.id)).execute()
      await ctx.db.delete(proposta)             .where(eq(proposta.id,                    input.id)).execute()

      return { ok: true }
    }),

  // ─── ALTERAR CLIENTE DA PROPOSTA ─────────────────────────────────────────
  updateCliente: protectedProcedure
    .input(z.object({
      id:        z.number().int().positive(),
      clienteId: z.number().int().positive(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { empresaId } = ctx.usuario

      const [prop] = await ctx.db.select({ id: proposta.id })
        .from(proposta)
        .where(and(eq(proposta.id, input.id), eq(proposta.empresaId, empresaId)))
        .limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const [cli] = await ctx.db.select({ id: cliente.id })
        .from(cliente)
        .where(and(eq(cliente.id, input.clienteId), eq(cliente.empresaId, empresaId)))
        .limit(1)
      if (!cli) throw new TRPCError({ code: 'NOT_FOUND', message: 'Cliente não encontrado' })

      await ctx.db.update(proposta)
        .set({ clienteId: input.clienteId })
        .where(eq(proposta.id, input.id))
        .execute()

      return { ok: true }
    }),

  // ─── CLONAR PROPOSTA ─────────────────────────────────────────────────────
  clonar: protectedProcedure
    .input(z.object({
      propostaId: z.number().int().positive(),
      clienteId:  z.number().int().positive().optional(), // se omitido, mantém o mesmo cliente
    }))
    .mutation(async ({ ctx, input }) => {
      const { empresaId, id: usuarioId } = ctx.usuario

      // ── 1. Carrega proposta original ──────────────────────────────
      const [orig] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, empresaId)))
        .limit(1)
      if (!orig) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const novoClienteId = input.clienteId ?? orig.clienteId

      // Valida cliente de destino
      const [cli] = await ctx.db.select({ id: cliente.id }).from(cliente)
        .where(and(eq(cliente.id, novoClienteId), eq(cliente.empresaId, empresaId)))
        .limit(1)
      if (!cli) throw new TRPCError({ code: 'NOT_FOUND', message: 'Cliente não encontrado' })

      // ── 2. Carrega todos os dados relacionados em paralelo ────────
      const [dims, equips, precs, itensPrec, afs, conds, blocos, snapshots, itensServ] = await Promise.all([
        ctx.db.select().from(dimTable).where(eq(dimTable.propostaId, input.propostaId)).limit(1),
        ctx.db.select().from(equipamentoProposta).where(eq(equipamentoProposta.propostaId, input.propostaId)),
        ctx.db.select().from(precTable).where(eq(precTable.propostaId, input.propostaId)).limit(1),
        ctx.db.select().from(itemPrecTable).where(eq(itemPrecTable.propostaId, input.propostaId)),
        ctx.db.select().from(afTable).where(eq(afTable.propostaId, input.propostaId)).limit(1),
        ctx.db.select().from(ccTable).where(eq(ccTable.propostaId, input.propostaId)).orderBy(ccTable.ordem),
        ctx.db.select().from(blocoTable).where(eq(blocoTable.propostaId, input.propostaId)).orderBy(blocoTable.ordem),
        ctx.db.select().from(premissasSnapshot).where(eq(premissasSnapshot.propostaId, input.propostaId)).limit(1),
        ctx.db.select().from(itemServicoProposta).where(eq(itemServicoProposta.propostaId, input.propostaId)).orderBy(itemServicoProposta.ordem),
      ])

      // Carrega parcelas de cada condição
      const parcelasMap: Record<number, any[]> = {}
      for (const c of conds) {
        if (c.id) {
          parcelasMap[c.id] = await ctx.db.select().from(ppTable)
            .where(eq(ppTable.condicaoId, c.id)).orderBy(ppTable.numeroParcela)
        }
      }

      // ── 3. Cria nova proposta ─────────────────────────────────────
      const numero = await gerarNumeroProposta(ctx.db, empresaId)
      const hoje   = new Date().toISOString().split('T')[0]
      // Validade SEMPRE recalculada a partir de hoje (mesmo padrão de +5 dias
      // usado na criação de proposta nova) — nunca copiada do original. Copiar
      // a validade do original fazia o clone de uma proposta expirada NASCER
      // já expirado (achado em 2026-08-10): a checagem lazy de expiração roda
      // a cada leitura e re-expira qualquer rascunho com data_validade no
      // passado, então "Reabrir" parecia não fazer efeito nenhum — voltava
      // pra rascunho e no proximo load virava expirada de novo.
      const validadeClone = new Date(Date.now() + 5 * 86400000).toISOString().split('T')[0]

      const [novaPropResult] = await ctx.db.insert(proposta).values({
        empresaId,
        numero,
        clienteId:         novoClienteId,
        faturaId:          orig.faturaId,
        tipoProposta:      orig.tipoProposta,
        modeloProposta:    orig.modeloProposta,
        tituloServico:     orig.tituloServico,
        usuarioId,
        responsavelId:     usuarioId, // nova negociação: conduz quem clonou
        status:            'rascunho',
        versao:            1,
        dataEmissao:       hoje,
        dataValidade:      validadeClone,
        templateOrigemId:  input.propostaId, // referência à origem
        observacoesInternas: orig.observacoesInternas
          ? `[Clonada de ${orig.numero}] ${orig.observacoesInternas}`
          : `[Clonada de ${orig.numero}]`,
        createdBy: usuarioId,
      }).execute()

      const novaId = (novaPropResult as { insertId: number }).insertId

      // ── 4. Copia dimensionamento ──────────────────────────────────
      if (dims[0]) {
        const { id: _, propostaId: __, createdAt: ___, updatedAt: ____, ...d } = dims[0] as any
        await ctx.db.insert(dimTable).values({ ...d, propostaId: novaId }).execute()
      }

      // ── 5. Copia equipamentos ─────────────────────────────────────
      for (const e of equips) {
        const { id: _, propostaId: __, createdAt: ___, ...eq_ } = e as any
        await ctx.db.insert(equipamentoProposta).values({ ...eq_, propostaId: novaId }).execute()
      }

      // ── 6. Copia precificação e itens ─────────────────────────────
      if (precs[0]) {
        const { id: _, propostaId: __, createdAt: ___, updatedAt: ____, ...p } = precs[0] as any
        await ctx.db.insert(precTable).values({ ...p, propostaId: novaId }).execute()
      }
      for (const item of itensPrec) {
        const { id: _, propostaId: __, ...it } = item as any
        await ctx.db.insert(itemPrecTable).values({ ...it, propostaId: novaId }).execute()
      }

      // ── 7. Copia análise financeira ───────────────────────────────
      if (afs[0]) {
        const { id: _, propostaId: __, createdAt: ___, updatedAt: ____, ...af } = afs[0] as any
        await ctx.db.insert(afTable).values({ ...af, propostaId: novaId }).execute()
      }

      // ── 8. Copia condições comerciais + parcelas ──────────────────
      for (const cond of conds) {
        const { id: condOrigId, propostaId: __, createdAt: ___, updatedAt: ____, ...c } = cond as any
        const [novaCond] = await ctx.db.insert(ccTable)
          .values({ ...c, propostaId: novaId }).execute()
        const novaCondId = (novaCond as { insertId: number }).insertId

        for (const parcela of (parcelasMap[condOrigId] ?? [])) {
          const { id: _, condicaoId: __, ...par } = parcela as any
          await ctx.db.insert(ppTable).values({ ...par, condicaoId: novaCondId }).execute()
        }
      }

      // ── 9. Copia blocos ───────────────────────────────────────────
      // Se a origem tem condições comerciais ativas mas o bloco estava desligado,
      // reativa no clone — evita gerar PDF sem as condições de pagamento sem perceber.
      const temCondsAtivas = conds.some((c: any) => c.ativa !== false)
      for (const bloco of blocos) {
        const { id: _, propostaId: __, createdAt: ___, updatedAt: ____, ...bl } = bloco as any
        if (bl.tipoBloco === 'condicoes_comerciais' && !bl.ativo && temCondsAtivas) bl.ativo = true
        await ctx.db.insert(blocoTable).values({ ...bl, propostaId: novaId }).execute()
      }

      // ── 10. Copia itens de serviço (se proposta de serviço) ───────
      for (const item of itensServ) {
        const { id: _, propostaId: __, ...is_ } = item as any
        await ctx.db.insert(itemServicoProposta).values({ ...is_, propostaId: novaId }).execute()
      }

      // ── 11. Copia snapshot de premissas ───────────────────────────
      if (snapshots[0]) {
        const { id: _, propostaId: __, ...snap } = snapshots[0] as any
        await ctx.db.insert(premissasSnapshot).values({ ...snap, propostaId: novaId }).execute()
      }

      return { propostaId: novaId, numero, ok: true }
    }),
  })
