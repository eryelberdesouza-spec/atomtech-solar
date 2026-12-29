// ═══════════════════════════════════════════════════════════════════
// Router Financeiro — agrupa todos os sub-routers de finanças
// Namespace: trpc.fin.*
// ═══════════════════════════════════════════════════════════════════

import { router, getRawPool as getRawPoolFin } from './trpc'
import { z } from 'zod'
import { eq, and, like, or, asc, desc, sql, isNull, gte, lte, lt, ne, inArray } from 'drizzle-orm'
import { protectedProcedure } from './trpc'
import { TRPCError } from '@trpc/server'
import { createHash, randomUUID } from 'crypto'
import {
  finContaBancaria,
  finPlanoContas,
  finCentroCusto,
  finCategoriaCusto,
  finProjeto,
  finPessoa,
  finTitulo,
  finParcela,
  finTransferencia,
  finAuditoria,
  finDuplicataIgnorada,
  finPeriodoFechado,
  empresa,
  usuario,
  proposta,
  cliente,
  condicaoComercial,
  parcelaPagamento,
  precificacao,
} from '../db/schema'
import { acharOuCriarClienteParaFinPessoa, propagarFinPessoaParaCliente } from '../lib/pessoaSync'
import { hojeISO } from '../lib/datas'
import { fmtDateISO, registrarAuditoria, verificarPeriodoAberto } from '../lib/finHelpers'
import { calcularSaldos } from '../lib/finSaldo'
import { conciliacaoRouter } from './conciliacao.router'

// ─── CONTAS BANCÁRIAS ─────────────────────────────────────────────────────────

const contaRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const contas = await ctx.db
      .select()
      .from(finContaBancaria)
      .where(eq(finContaBancaria.empresaId, ctx.usuario.empresaId))
      .orderBy(asc(finContaBancaria.nome))
    // data_saldo_inicial fica fora do schema Drizzle de propósito: entrou por
    // migração (run-migration-fin-conciliacao) e o select() do Drizzle quebraria
    // em banco ainda sem a coluna. Lida aqui à parte, tolerando a ausência.
    let datas: any[] = []
    try {
      const [rows]: any = await getRawPoolFin().query(
        `SELECT id, DATE_FORMAT(data_saldo_inicial, '%Y-%m-%d') AS dsi FROM fin_conta_bancaria WHERE empresa_id = ?`, [ctx.usuario.empresaId])
      datas = rows as any[]
    } catch { /* coluna ainda não migrada */ }
    return contas.map(c => ({ ...c, dataSaldoInicial: datas.find(d => d.id === c.id)?.dsi ?? null }))
  }),

  create: protectedProcedure
    .input(z.object({
      nome:         z.string().min(1),
      tipo:         z.enum(['CORRENTE', 'POUPANCA', 'CAIXA']),
      banco:        z.string().nullish(),
      agencia:      z.string().nullish(),
      conta:        z.string().nullish(),
      saldoInicial: z.number().default(0),
      ativo:        z.boolean().default(true),
    }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.insert(finContaBancaria).values({
        empresaId:    ctx.usuario.empresaId,
        nome:         input.nome,
        tipo:         input.tipo,
        banco:        input.banco ?? null,
        agencia:      input.agencia ?? null,
        conta:        input.conta ?? null,
        saldoInicial: input.saldoInicial.toFixed(2),
        ativo:        input.ativo,
      })
      return { ok: true }
    }),

  update: protectedProcedure
    .input(z.object({
      id:           z.number(),
      nome:         z.string().min(1),
      tipo:         z.enum(['CORRENTE', 'POUPANCA', 'CAIXA']),
      banco:        z.string().nullish(),
      agencia:      z.string().nullish(),
      conta:        z.string().nullish(),
      saldoInicial: z.number(),
      ativo:        z.boolean(),
      // Data a que o saldo inicial se refere: movimentos anteriores não entram
      // no saldo (senão contam em dobro). null = sem data (soma tudo).
      dataSaldoInicial: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finContaBancaria)
        .set({
          nome: input.nome, tipo: input.tipo,
          banco: input.banco ?? null, agencia: input.agencia ?? null, conta: input.conta ?? null,
          saldoInicial: input.saldoInicial.toFixed(2), ativo: input.ativo,
          updatedAt: new Date(),
        })
        .where(and(
          eq(finContaBancaria.id, input.id),
          eq(finContaBancaria.empresaId, ctx.usuario.empresaId),
        ))
      if (input.dataSaldoInicial !== undefined) {
        await getRawPoolFin().query(`UPDATE fin_conta_bancaria SET data_saldo_inicial = ? WHERE id = ? AND empresa_id = ?`,
          [input.dataSaldoInicial, input.id, ctx.usuario.empresaId])
      }
      return { ok: true }
    }),

  toggle: protectedProcedure
    .input(z.object({ id: z.number(), ativo: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Inativar uma conta a remove dos cálculos de saldo/relatórios (todos filtram ativo=1).
      // Se ela tiver histórico de pagamentos, inativar faria esse dinheiro "sumir" dos relatórios.
      if (!input.ativo) {
        const [conta] = await ctx.db
          .select({ id: finContaBancaria.id })
          .from(finContaBancaria)
          .where(and(eq(finContaBancaria.id, input.id), eq(finContaBancaria.empresaId, empId)))
          .limit(1)
        if (!conta) throw new TRPCError({ code: 'NOT_FOUND' })

        const [paga] = await ctx.db
          .select({ id: finParcela.id })
          .from(finParcela)
          .where(and(eq(finParcela.contaId, input.id), eq(finParcela.status, 'PAGA')))
          .limit(1)
        if (paga) throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Esta conta possui pagamentos registrados. Inativá-la removeria esse histórico dos relatórios e do saldo total. Transfira o saldo para outra conta antes de inativar, se necessário.',
        })
      }

      await ctx.db
        .update(finContaBancaria)
        .set({ ativo: input.ativo, updatedAt: new Date() })
        .where(and(eq(finContaBancaria.id, input.id), eq(finContaBancaria.empresaId, empId)))
      return { ok: true }
    }),
})

// ─── PLANO DE CONTAS — validação de hierarquia ────────────────────────────────
// Impede paiId inexistente/de outra empresa e ciclos (uma conta virar ancestral de si mesma).
async function verificarHierarquiaPlanoContas(
  db: any, empresaId: number, paiId: number | null | undefined, idAtual?: number,
) {
  if (paiId == null) return
  if (paiId === idAtual) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Uma conta não pode ser pai de si mesma' })
  }

  const todos = await db
    .select({ id: finPlanoContas.id, paiId: finPlanoContas.paiId })
    .from(finPlanoContas)
    .where(eq(finPlanoContas.empresaId, empresaId))

  const mapaPai = new Map(todos.map((t: any) => [t.id, t.paiId]))
  if (!mapaPai.has(paiId)) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Conta-pai não encontrada' })
  }

  if (idAtual !== undefined) {
    let atual: number | null = paiId
    const visitados = new Set<number>()
    while (atual != null) {
      if (atual === idAtual) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Essa hierarquia criaria um ciclo — uma conta não pode ficar subordinada a um descendente dela mesma.',
        })
      }
      if (visitados.has(atual)) break
      visitados.add(atual)
      atual = (mapaPai.get(atual) as number | null) ?? null
    }
  }
}

const planoContasRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select()
      .from(finPlanoContas)
      .where(eq(finPlanoContas.empresaId, ctx.usuario.empresaId))
      .orderBy(asc(finPlanoContas.codigo))
  }),

  create: protectedProcedure
    .input(z.object({
      codigo: z.string().min(1),
      nome:   z.string().min(1),
      tipo:   z.enum(['RECEITA', 'DESPESA', 'FINANCEIRO', 'TRANSFERENCIA']),
      paiId:  z.number().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      await verificarHierarquiaPlanoContas(ctx.db, empId, input.paiId)

      await ctx.db.insert(finPlanoContas).values({
        empresaId: empId,
        codigo: input.codigo, nome: input.nome, tipo: input.tipo,
        paiId: input.paiId ?? null, ativo: true,
      })
      return { ok: true }
    }),

  update: protectedProcedure
    .input(z.object({
      id:     z.number(),
      codigo: z.string().min(1),
      nome:   z.string().min(1),
      tipo:   z.enum(['RECEITA', 'DESPESA', 'FINANCEIRO', 'TRANSFERENCIA']),
      paiId:  z.number().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      await verificarHierarquiaPlanoContas(ctx.db, empId, input.paiId, input.id)

      await ctx.db
        .update(finPlanoContas)
        .set({ codigo: input.codigo, nome: input.nome, tipo: input.tipo, paiId: input.paiId ?? null })
        .where(and(eq(finPlanoContas.id, input.id), eq(finPlanoContas.empresaId, empId)))
      return { ok: true }
    }),

  toggle: protectedProcedure
    .input(z.object({ id: z.number(), ativo: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finPlanoContas)
        .set({ ativo: input.ativo })
        .where(and(eq(finPlanoContas.id, input.id), eq(finPlanoContas.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),
})

// ─── CENTRO DE CUSTO ──────────────────────────────────────────────────────────

const centroCustoRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select()
      .from(finCentroCusto)
      .where(eq(finCentroCusto.empresaId, ctx.usuario.empresaId))
      .orderBy(asc(finCentroCusto.codigo))
  }),

  create: protectedProcedure
    .input(z.object({
      codigo:    z.string().min(1),
      nome:      z.string().min(1),
      descricao: z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.insert(finCentroCusto).values({
        empresaId: ctx.usuario.empresaId,
        codigo: input.codigo, nome: input.nome, descricao: input.descricao ?? null, ativo: true,
      })
      return { ok: true }
    }),

  update: protectedProcedure
    .input(z.object({
      id:        z.number(),
      codigo:    z.string().min(1),
      nome:      z.string().min(1),
      descricao: z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finCentroCusto)
        .set({ codigo: input.codigo, nome: input.nome, descricao: input.descricao ?? null })
        .where(and(eq(finCentroCusto.id, input.id), eq(finCentroCusto.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),

  toggle: protectedProcedure
    .input(z.object({ id: z.number(), ativo: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finCentroCusto)
        .set({ ativo: input.ativo })
        .where(and(eq(finCentroCusto.id, input.id), eq(finCentroCusto.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),
})

// ─── CATEGORIA DE CUSTO ───────────────────────────────────────────────────────

const categoriaCustoRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select()
      .from(finCategoriaCusto)
      .where(eq(finCategoriaCusto.empresaId, ctx.usuario.empresaId))
      .orderBy(asc(finCategoriaCusto.nome))
  }),

  create: protectedProcedure
    .input(z.object({ nome: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.insert(finCategoriaCusto).values({
        empresaId: ctx.usuario.empresaId,
        nome: input.nome,
        ativo: true,
      })
      return { ok: true }
    }),

  update: protectedProcedure
    .input(z.object({ id: z.number(), nome: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finCategoriaCusto)
        .set({ nome: input.nome })
        .where(and(eq(finCategoriaCusto.id, input.id), eq(finCategoriaCusto.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),

  toggle: protectedProcedure
    .input(z.object({ id: z.number(), ativo: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finCategoriaCusto)
        .set({ ativo: input.ativo })
        .where(and(eq(finCategoriaCusto.id, input.id), eq(finCategoriaCusto.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),
})

// ─── PROJETO (orçamento de contrato/serviço por Centro de Custo) ──────────────

const projetoRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const empId = ctx.usuario.empresaId

    const projetos = await ctx.db
      .select({
        id:            finProjeto.id,
        nome:          finProjeto.nome,
        valorContrato: finProjeto.valorContrato,
        status:        finProjeto.status,
        propostaId:    finProjeto.propostaId,
        centroCustoId: finProjeto.centroCustoId,
        centroNome:    finCentroCusto.nome,
        centroCodigo:  finCentroCusto.codigo,
        createdAt:     finProjeto.createdAt,
      })
      .from(finProjeto)
      .innerJoin(finCentroCusto, eq(finProjeto.centroCustoId, finCentroCusto.id))
      .where(eq(finProjeto.empresaId, empId))
      .orderBy(desc(finProjeto.createdAt))

    if (projetos.length === 0) return []

    const centroIds = projetos.map(p => p.centroCustoId)
    const custos = await ctx.db
      .select({
        centroCustoId: finTitulo.centroCustoId,
        total: sql<string>`SUM(${finTitulo.valorOriginal})`,
      })
      .from(finTitulo)
      .where(and(
        eq(finTitulo.empresaId, empId),
        eq(finTitulo.tipo, 'PAGAR'),
        eq(finTitulo.ativo, true),
        inArray(finTitulo.centroCustoId, centroIds),
      ))
      .groupBy(finTitulo.centroCustoId)

    const custoMap = new Map(custos.map(c => [c.centroCustoId, Number(c.total ?? 0)]))

    return projetos.map(p => {
      const totalGasto = custoMap.get(p.centroCustoId) ?? 0
      return {
        ...p,
        valorContrato: Number(p.valorContrato),
        totalGasto,
        margem: Number(p.valorContrato) - totalGasto,
      }
    })
  }),

  byId: protectedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [projeto] = await ctx.db
        .select({
          id:            finProjeto.id,
          nome:          finProjeto.nome,
          valorContrato: finProjeto.valorContrato,
          status:        finProjeto.status,
          propostaId:    finProjeto.propostaId,
          centroCustoId: finProjeto.centroCustoId,
          centroNome:    finCentroCusto.nome,
          centroCodigo:  finCentroCusto.codigo,
          observacoes:   finProjeto.observacoes,
        })
        .from(finProjeto)
        .innerJoin(finCentroCusto, eq(finProjeto.centroCustoId, finCentroCusto.id))
        .where(and(eq(finProjeto.id, input.id), eq(finProjeto.empresaId, empId)))
        .limit(1)

      if (!projeto) throw new TRPCError({ code: 'NOT_FOUND' })

      const custosPorCategoria = await ctx.db
        .select({
          categoriaId:   finTitulo.categoriaCustoId,
          categoriaNome: finCategoriaCusto.nome,
          total:         sql<string>`SUM(${finTitulo.valorOriginal})`,
        })
        .from(finTitulo)
        .leftJoin(finCategoriaCusto, eq(finTitulo.categoriaCustoId, finCategoriaCusto.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finTitulo.tipo, 'PAGAR'),
          eq(finTitulo.ativo, true),
          eq(finTitulo.centroCustoId, projeto.centroCustoId),
        ))
        .groupBy(finTitulo.categoriaCustoId, finCategoriaCusto.nome)

      const lancamentos = await ctx.db
        .select({
          tituloId:      finTitulo.id,
          descricao:     finTitulo.descricao,
          valor:         finTitulo.valorOriginal,
          emissao:       finTitulo.emissao,
          categoriaNome: finCategoriaCusto.nome,
          pessoaNome:    finPessoa.nome,
        })
        .from(finTitulo)
        .leftJoin(finCategoriaCusto, eq(finTitulo.categoriaCustoId, finCategoriaCusto.id))
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finTitulo.tipo, 'PAGAR'),
          eq(finTitulo.ativo, true),
          eq(finTitulo.centroCustoId, projeto.centroCustoId),
        ))
        .orderBy(desc(finTitulo.emissao))

      const totalGasto = custosPorCategoria.reduce((s, c) => s + Number(c.total ?? 0), 0)

      return {
        ...projeto,
        valorContrato: Number(projeto.valorContrato),
        totalGasto,
        margem: Number(projeto.valorContrato) - totalGasto,
        categorias: custosPorCategoria.map(c => ({
          categoriaId:   c.categoriaId,
          categoriaNome: c.categoriaNome ?? 'Sem categoria',
          total:         Number(c.total ?? 0),
        })),
        lancamentos: lancamentos.map(l => ({
          ...l,
          valor:   Number(l.valor),
          emissao: fmtDateISO(l.emissao),
        })),
      }
    }),

  create: protectedProcedure
    .input(z.object({
      nome:          z.string().min(1),
      centroCustoId: z.number(),
      valorContrato: z.number().positive(),
      propostaId:    z.number().nullish(),
      observacoes:   z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [centro] = await ctx.db
        .select({ id: finCentroCusto.id })
        .from(finCentroCusto)
        .where(and(eq(finCentroCusto.id, input.centroCustoId), eq(finCentroCusto.empresaId, empId)))
        .limit(1)
      if (!centro) throw new TRPCError({ code: 'NOT_FOUND', message: 'Centro de custo não encontrado' })

      const [res] = await ctx.db.insert(finProjeto).values({
        empresaId:     empId,
        centroCustoId: input.centroCustoId,
        propostaId:    input.propostaId ?? null,
        nome:          input.nome,
        valorContrato: input.valorContrato.toFixed(2),
        observacoes:   input.observacoes ?? null,
        status:        'ABERTO',
      })
      return { ok: true, id: (res as any).insertId as number }
    }),

  update: protectedProcedure
    .input(z.object({
      id:            z.number(),
      nome:          z.string().min(1),
      valorContrato: z.number().positive(),
      observacoes:   z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finProjeto)
        .set({
          nome:          input.nome,
          valorContrato: input.valorContrato.toFixed(2),
          observacoes:   input.observacoes ?? null,
          updatedAt:     new Date(),
        })
        .where(and(eq(finProjeto.id, input.id), eq(finProjeto.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),

  toggleStatus: protectedProcedure
    .input(z.object({ id: z.number(), status: z.enum(['ABERTO', 'ENCERRADO']) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finProjeto)
        .set({ status: input.status, updatedAt: new Date() })
        .where(and(eq(finProjeto.id, input.id), eq(finProjeto.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),
})

// ─── PESSOAS ──────────────────────────────────────────────────────────────────

const pessoaRouter = router({
  list: protectedProcedure
    .input(z.object({ busca: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const where = [eq(finPessoa.empresaId, ctx.usuario.empresaId)]
      if (input?.busca?.trim()) {
        const b = `%${input.busca.trim()}%`
        where.push(or(
          like(finPessoa.nome, b),
          like(finPessoa.fantasia, b),
          like(finPessoa.cpfCnpj, b),
          like(finPessoa.email, b),
        ) as any)
      }
      return ctx.db
        .select()
        .from(finPessoa)
        .where(and(...where))
        .orderBy(asc(finPessoa.nome))
    }),

  // Visão completa da pessoa — cadastro + lançamentos financeiros + propostas/contratos
  // vinculados (cruza por CPF/CNPJ com a base de Propostas, mesmo banco de dados).
  detalhe: protectedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [pessoa] = await ctx.db
        .select()
        .from(finPessoa)
        .where(and(eq(finPessoa.id, input.id), eq(finPessoa.empresaId, empId)))
        .limit(1)
      if (!pessoa) throw new TRPCError({ code: 'NOT_FOUND' })

      const titulos = await ctx.db
        .select({
          id:            finTitulo.id,
          tipo:          finTitulo.tipo,
          descricao:     finTitulo.descricao,
          valorOriginal: finTitulo.valorOriginal,
          emissao:       finTitulo.emissao,
        })
        .from(finTitulo)
        .where(and(
          eq(finTitulo.pessoaId, input.id),
          eq(finTitulo.empresaId, empId),
          eq(finTitulo.ativo, true),
        ))
        .orderBy(desc(finTitulo.emissao))
        .limit(50)

      const parcelasAbertas = titulos.length > 0
        ? await ctx.db
            .select({
              tituloId: finParcela.tituloId,
              valor:    finParcela.valor,
              status:   finParcela.status,
              tipo:     finTitulo.tipo,
            })
            .from(finParcela)
            .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
            .where(and(
              eq(finTitulo.pessoaId, input.id),
              eq(finTitulo.empresaId, empId),
              eq(finParcela.status, 'ABERTA'),
            ))
        : []

      const aReceberAberto = parcelasAbertas.filter(p => p.tipo === 'RECEBER').reduce((s, p) => s + Number(p.valor), 0)
      const aPagarAberto   = parcelasAbertas.filter(p => p.tipo === 'PAGAR').reduce((s, p) => s + Number(p.valor), 0)

      let propostas: any[] = []
      if (pessoa.cpfCnpj) {
        const result = await ctx.db.execute(sql`
          SELECT
            p.id, p.numero, p.tipo_proposta AS tipoProposta, p.titulo_servico AS tituloServico,
            p.status, p.data_emissao AS dataEmissao, p.contrato_formalizado AS contratoFormalizado,
            prec.preco_final AS valorTotal,
            c.distribuidora AS distribuidora, c.endereco AS clienteEndereco,
            c.cidade AS clienteCidade, c.estado AS clienteEstado
          FROM cliente c
          INNER JOIN proposta p ON p.cliente_id = c.id
          LEFT JOIN precificacao prec ON prec.proposta_id = p.id
          WHERE c.empresa_id = ${empId} AND c.cpf_cnpj = ${pessoa.cpfCnpj}
            AND (p.is_template IS NULL OR p.is_template = 0)
          ORDER BY p.data_emissao DESC
        `) as any
        const rows: any[] = Array.isArray(result) && Array.isArray(result[0])
          ? result[0]
          : Array.isArray(result) ? result : []
        propostas = rows.map(r => ({
          id:                  Number(r.id),
          numero:               String(r.numero ?? ''),
          tipoProposta:         String(r.tipoProposta ?? ''),
          tituloServico:        r.tituloServico ? String(r.tituloServico) : null,
          status:               String(r.status ?? ''),
          dataEmissao:          r.dataEmissao ? String(r.dataEmissao).slice(0, 10) : null,
          contratoFormalizado:  Number(r.contratoFormalizado) === 1,
          valorTotal:           r.valorTotal ? Number(r.valorTotal) : null,
          distribuidora:        r.distribuidora ? String(r.distribuidora) : null,
          clienteEndereco:      r.clienteEndereco ? String(r.clienteEndereco) : null,
          clienteCidade:        r.clienteCidade ? String(r.clienteCidade) : null,
          clienteEstado:        r.clienteEstado ? String(r.clienteEstado) : null,
        }))
      }

      return {
        pessoa,
        titulos: titulos.map(t => ({ ...t, valorOriginal: Number(t.valorOriginal), emissao: fmtDateISO(t.emissao) })),
        aReceberAberto,
        aPagarAberto,
        propostas,
      }
    }),

  create: protectedProcedure
    .input(z.object({
      tipoPessoa:    z.enum(['FISICA', 'JURIDICA']),
      nome:          z.string().min(1),
      fantasia:      z.string().nullish(),
      cpfCnpj:       z.string().nullish(),
      email:         z.string().email().nullish().or(z.literal('')),
      telefone:      z.string().nullish(),
      isCliente:     z.boolean(),
      isFornecedor:  z.boolean(),
      cep:           z.string().nullish(),
      logradouro:    z.string().nullish(),
      numero:        z.string().nullish(),
      complemento:   z.string().nullish(),
      bairro:        z.string().nullish(),
      cidade:        z.string().nullish(),
      estado:        z.string().nullish(),
      regime:        z.string().nullish(),
      observacoes:   z.string().nullish(),
      banco:         z.string().nullish(),
      tipoPix:       z.string().nullish(),
      chavePix:      z.string().nullish(),
      tipoPagamento: z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Cadastro único: se marcado como cliente, acha (por CPF/CNPJ) ou cria o
      // cliente correspondente na Plataforma de Propostas e liga os dois.
      let clienteId: number | null = null
      if (input.isCliente) {
        clienteId = await acharOuCriarClienteParaFinPessoa(ctx.db, empId, ctx.usuario.id, {
          nome: input.nome, cpfCnpj: input.cpfCnpj, email: input.email || null,
          telefone: input.telefone, tipoPessoa: input.tipoPessoa,
          cep: input.cep, logradouro: input.logradouro, numero: input.numero,
          complemento: input.complemento, bairro: input.bairro, cidade: input.cidade, estado: input.estado,
        })
      }

      // Nota: NÃO usar spread ...input com Drizzle+MySQL — booleanos devem ser
      // convertidos explicitamente para 0/1, senão o INSERT falha silenciosamente
      const [res] = await ctx.db.insert(finPessoa).values({
        empresaId:    empId,
        tipoPessoa:   input.tipoPessoa,
        nome:         input.nome,
        fantasia:     input.fantasia ?? null,
        cpfCnpj:      input.cpfCnpj ?? null,
        email:        input.email || null,
        telefone:     input.telefone ?? null,
        isCliente:    input.isCliente ? 1 : 0,
        isFornecedor: input.isFornecedor ? 1 : 0,
        clienteId,
        cep:          input.cep ?? null,
        logradouro:   input.logradouro ?? null,
        numero:       input.numero ?? null,
        complemento:  input.complemento ?? null,
        bairro:       input.bairro ?? null,
        cidade:       input.cidade ?? null,
        estado:       input.estado ?? null,
        regime:       input.regime ?? null,
        observacoes:  input.observacoes ?? null,
        banco:        input.banco ?? null,
        tipoPix:      input.tipoPix ?? null,
        chavePix:     input.chavePix ?? null,
        tipoPagamento:input.tipoPagamento ?? null,
      })
      const id = (res as any).insertId as number
      return { ok: true, id }
    }),

  update: protectedProcedure
    .input(z.object({
      id:            z.number(),
      tipoPessoa:    z.enum(['FISICA', 'JURIDICA']),
      nome:          z.string().min(1),
      fantasia:      z.string().nullish(),
      cpfCnpj:       z.string().nullish(),
      email:         z.string().email().nullish().or(z.literal('')),
      telefone:      z.string().nullish(),
      isCliente:     z.boolean(),
      isFornecedor:  z.boolean(),
      cep:           z.string().nullish(),
      logradouro:    z.string().nullish(),
      numero:        z.string().nullish(),
      complemento:   z.string().nullish(),
      bairro:        z.string().nullish(),
      cidade:        z.string().nullish(),
      estado:        z.string().nullish(),
      regime:        z.string().nullish(),
      observacoes:   z.string().nullish(),
      banco:         z.string().nullish(),
      tipoPix:       z.string().nullish(),
      chavePix:      z.string().nullish(),
      tipoPagamento: z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [existente] = await ctx.db
        .select({ clienteId: finPessoa.clienteId })
        .from(finPessoa)
        .where(and(eq(finPessoa.id, input.id), eq(finPessoa.empresaId, empId)))
        .limit(1)
      if (!existente) throw new TRPCError({ code: 'NOT_FOUND' })

      // Cadastro único: se virou cliente agora e ainda não tinha link, acha/cria o cliente
      let clienteId = existente.clienteId
      if (input.isCliente && !clienteId) {
        clienteId = await acharOuCriarClienteParaFinPessoa(ctx.db, empId, ctx.usuario.id, {
          nome: input.nome, cpfCnpj: input.cpfCnpj, email: input.email || null,
          telefone: input.telefone, tipoPessoa: input.tipoPessoa,
          cep: input.cep, logradouro: input.logradouro, numero: input.numero,
          complemento: input.complemento, bairro: input.bairro, cidade: input.cidade, estado: input.estado,
        })
      }

      // Nota: NÃO usar spread com Drizzle+MySQL para booleanos
      await ctx.db
        .update(finPessoa)
        .set({
          tipoPessoa:   input.tipoPessoa,
          nome:         input.nome,
          fantasia:     input.fantasia ?? null,
          cpfCnpj:      input.cpfCnpj ?? null,
          email:        input.email || null,
          telefone:     input.telefone ?? null,
          isCliente:    input.isCliente ? 1 : 0,
          isFornecedor: input.isFornecedor ? 1 : 0,
          clienteId,
          cep:          input.cep ?? null,
          logradouro:   input.logradouro ?? null,
          numero:       input.numero ?? null,
          complemento:  input.complemento ?? null,
          bairro:       input.bairro ?? null,
          cidade:       input.cidade ?? null,
          estado:       input.estado ?? null,
          regime:       input.regime ?? null,
          observacoes:  input.observacoes ?? null,
          banco:        input.banco ?? null,
          tipoPix:      input.tipoPix ?? null,
          chavePix:     input.chavePix ?? null,
          tipoPagamento:input.tipoPagamento ?? null,
          updatedAt:    new Date(),
        })
        .where(and(eq(finPessoa.id, input.id), eq(finPessoa.empresaId, empId)))

      // Propaga a identidade (nome, cpf, contato, endereço) de volta pro cadastro de cliente
      if (clienteId) {
        await propagarFinPessoaParaCliente(ctx.db, empId, clienteId, {
          nome: input.nome, cpfCnpj: input.cpfCnpj ?? null, email: input.email || null,
          telefone: input.telefone ?? null, tipoPessoa: input.tipoPessoa,
          cep: input.cep ?? null, logradouro: input.logradouro ?? null, numero: input.numero ?? null,
          complemento: input.complemento ?? null, bairro: input.bairro ?? null,
          cidade: input.cidade ?? null, estado: input.estado ?? null,
        })
      }

      return { ok: true }
    }),

  toggle: protectedProcedure
    .input(z.object({ id: z.number(), ativo: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(finPessoa)
        .set({ ativo: input.ativo, updatedAt: new Date() })
        .where(and(eq(finPessoa.id, input.id), eq(finPessoa.empresaId, ctx.usuario.empresaId)))
      return { ok: true }
    }),
})

// ─── DASHBOARD ────────────────────────────────────────────────────────────────

// Pares de títulos suspeitos de duplicidade — fonte única do contador do painel
// e da lista da Auditoria (antes cada um tinha uma regra e os números não batiam).
// Mesmo tipo + valor + descrição + pessoa, emissão no mesmo dia ou no seguinte.
// Fica de fora o par em que cada título está ligado a uma linha DIFERENTE do
// extrato bancário: aí o banco comprova duas saídas/entradas reais (duas cotas
// de consórcio, duas ARTs, duas tarifas no mesmo dia). Achado em 28/12/2026:
// dos 42 pares do painel, 39 eram desse tipo.
function sqlParesDuplicata(empId: number) {
  return sql`
    FROM fin_titulo a
    JOIN fin_titulo b
      ON b.empresa_id = a.empresa_id AND b.id > a.id
      AND b.tipo = a.tipo
      AND b.valor_original = a.valor_original
      AND ABS(DATEDIFF(b.emissao, a.emissao)) <= 1
      AND UPPER(TRIM(b.descricao)) = UPPER(TRIM(a.descricao))
      AND (b.pessoa_id <=> a.pessoa_id)
      AND b.ativo = 1
    LEFT JOIN fin_pessoa pa ON pa.id = a.pessoa_id
    LEFT JOIN fin_duplicata_ignorada ig
      ON ig.empresa_id = a.empresa_id AND ig.titulo_id_a = a.id AND ig.titulo_id_b = b.id
    WHERE a.empresa_id = ${empId} AND a.ativo = 1
      AND NOT (
        EXISTS (SELECT 1 FROM fin_conciliacao c1 JOIN fin_parcela p1 ON p1.id = c1.parcela_id WHERE p1.titulo_id = a.id)
        AND EXISTS (SELECT 1 FROM fin_conciliacao c2 JOIN fin_parcela p2 ON p2.id = c2.parcela_id WHERE p2.titulo_id = b.id)
        AND NOT EXISTS (
          SELECT 1 FROM fin_conciliacao c1 JOIN fin_parcela p1 ON p1.id = c1.parcela_id
          JOIN fin_conciliacao c2 ON c2.linha_id = c1.linha_id JOIN fin_parcela p2 ON p2.id = c2.parcela_id
          WHERE p1.titulo_id = a.id AND p2.titulo_id = b.id
        )
      )
  `
}

const dashboardRouter = router({
  resumo: protectedProcedure.query(async ({ ctx }) => {
    const empId = ctx.usuario.empresaId

    // Saldo por conta (saldo_inicial + créditos - débitos de parcelas pagas)
    const contas = await ctx.db
      .select()
      .from(finContaBancaria)
      .where(and(eq(finContaBancaria.empresaId, empId), eq(finContaBancaria.ativo, true)))

    // Parcelas abertas para calcular a receber / a pagar
    const parcelas = await ctx.db
      .select({
        parcelaId:  finParcela.id,
        status:     finParcela.status,
        valor:      finParcela.valor,
        vencimento: finParcela.vencimento,
        tipo:       finTitulo.tipo,
        numero:     finParcela.numero,
        tituloId:   finTitulo.id,
        descricao:  finTitulo.descricao,
        pessoaNome: finPessoa.nome,
      })
      .from(finParcela)
      .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
      .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
      .where(and(
        eq(finTitulo.empresaId, empId),
        eq(finParcela.status, 'ABERTA'),
        eq(finTitulo.ativo, true),
      ))

    const hoje = hojeISO()

    const aReceber = parcelas
      .filter((p: any) => p.tipo === 'RECEBER')
      .reduce((sum: number, p: any) => sum + Number(p.valor), 0)

    const aPagar = parcelas
      .filter((p: any) => p.tipo === 'PAGAR')
      .reduce((sum: number, p: any) => sum + Number(p.valor), 0)

    // Mesma armadilha do titulo.list: vencimento vem como objeto Date, e
    // comparar com string 'YYYY-MM-DD' dá sempre false — os três contadores
    // abaixo viviam zerados no painel.
    const venc = (p: any) => fmtDateISO(p.vencimento)
    const vencendoHoje = parcelas.filter((p: any) => venc(p) === hoje).length
    const vencidos = parcelas.filter((p: any) => venc(p) < hoje).length
    const em7dias = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
    const vencendo7Dias = parcelas.filter((p: any) => venc(p) > hoje && venc(p) <= em7dias).length

    // Lista por trás de cada contador do painel — o número sozinho misturava
    // pagar e receber e não dizia quais eram (queixa do usuário em 29/12/2026).
    const itemAlerta = (p: any) => ({
      parcelaId:  p.parcelaId,
      tituloId:   p.tituloId,
      numero:     p.numero,
      tipo:       p.tipo as 'PAGAR' | 'RECEBER',
      valor:      Number(p.valor),
      vencimento: venc(p),
      descricao:  p.descricao,
      pessoaNome: p.pessoaNome ?? null,
    })
    const porVencimento = (x: { vencimento: string }, y: { vencimento: string }) => x.vencimento.localeCompare(y.vencimento)
    const alertasParcelas = {
      vencidos:      parcelas.filter((p: any) => venc(p) < hoje).map(itemAlerta).sort(porVencimento),
      vencendoHoje:  parcelas.filter((p: any) => venc(p) === hoje).map(itemAlerta),
      vencendo7Dias: parcelas.filter((p: any) => venc(p) > hoje && venc(p) <= em7dias).map(itemAlerta).sort(porVencimento),
    }

    // Duplicatas suspeitas (regra em sqlParesDuplicata). Janela curta de propósito —
    // janelas maiores marcam despesas recorrentes legítimas como suspeitas. Pares já
    // marcados como "não é duplicata" na Auditoria não contam.
    const dupRows = await ctx.db.execute(sql`
      SELECT COUNT(*) AS n ${sqlParesDuplicata(empId)} AND ig.id IS NULL
    `) as any
    const dupArr: any[] = Array.isArray(dupRows) && Array.isArray(dupRows[0]) ? dupRows[0] : (Array.isArray(dupRows) ? dupRows : [])
    const duplicatasSuspeitas = Number(dupArr[0]?.n ?? 0)

    // Propostas formalizadas ainda não importadas para o financeiro — mesmos critérios
    // da tela de Propostas: arquivadas e modelos não contam (antes o painel mostrava
    // "4 aguardando" com a lista vazia: eram as 4 arquivadas).
    const aguardRows = await ctx.db.execute(sql`
      SELECT COUNT(*) AS n FROM proposta p
      WHERE p.empresa_id = ${empId} AND p.status = 'aceita' AND p.contrato_formalizado = 1
        AND COALESCE(p.fin_importacao_arquivada, 0) = 0
        AND (p.is_template IS NULL OR p.is_template = 0)
        AND NOT EXISTS (SELECT 1 FROM fin_titulo t WHERE t.proposta_id = p.id AND t.empresa_id = ${empId})
    `) as any
    const aguardArr: any[] = Array.isArray(aguardRows) && Array.isArray(aguardRows[0]) ? aguardRows[0] : (Array.isArray(aguardRows) ? aguardRows : [])
    const propostasAguardandoImportacao = Number(aguardArr[0]?.n ?? 0)

    // Soma todos os recebimentos e pagamentos já liquidados (acumulado total)
    const movimentos = await ctx.db
      .select({
        tipo:  finTitulo.tipo,
        total: sql<string>`SUM(${finParcela.valorPago})`,
      })
      .from(finParcela)
      .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
      .where(and(
        eq(finTitulo.empresaId, empId),
        eq(finParcela.status, 'PAGA'),
        eq(finTitulo.ativo, true),
      ))
      .groupBy(finTitulo.tipo)

    const totalRecebido = movimentos.find((m: any) => m.tipo === 'RECEBER') ?? { total: '0' }
    const totalPago     = movimentos.find((m: any) => m.tipo === 'PAGAR')   ?? { total: '0' }

    // Saldo por conta: saldo inicial + movimentos a partir da data do saldo
    // inicial + transferências (lib/finSaldo — mesma conta usada na conciliação).
    // Antes somava todo pagamento de qualquer data e ignorava transferências.
    void totalRecebido; void totalPago
    const saldos = await calcularSaldos(empId)
    const saldoTotal = saldos.contas.reduce((s, c) => s + c.saldo, 0) + saldos.semConta

    // Saldo real por conta = saldoInicial + recebimentos nesta conta - pagamentos nesta conta
    const movPorConta = await ctx.db
      .select({
        contaId: finParcela.contaId,
        tipo:    finTitulo.tipo,
        total:   sql<string>`SUM(${finParcela.valorPago})`,
      })
      .from(finParcela)
      .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
      .where(and(eq(finTitulo.empresaId, empId), eq(finParcela.status, 'PAGA'), eq(finTitulo.ativo, true)))
      .groupBy(finParcela.contaId, finTitulo.tipo)

    const contasResume = contas.map((c: any) => {
      const rec  = movPorConta.find((m: any) => m.contaId === c.id && m.tipo === 'RECEBER')
      const pag  = movPorConta.find((m: any) => m.contaId === c.id && m.tipo === 'PAGAR')
      return {
        id:           c.id,
        nome:         c.nome,
        tipo:         c.tipo,
        saldoInicial: Number(c.saldoInicial ?? 0),
        saldo:        saldos.contas.find(x => x.contaId === c.id)?.saldo ?? (Number(c.saldoInicial ?? 0) + Number(rec?.total ?? 0) - Number(pag?.total ?? 0)),
      }
    })

    // Últimos 10 títulos criados (qualquer status)
    const recentes = await ctx.db
      .select({
        tituloId:   finTitulo.id,
        tipo:       finTitulo.tipo,
        descricao:  finTitulo.descricao,
        emissao:    finTitulo.emissao,
        valor:      finTitulo.valorOriginal,
        pessoaNome: finPessoa.nome,
        createdAt:  finTitulo.createdAt,
      })
      .from(finTitulo)
      .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
      .where(and(eq(finTitulo.empresaId, empId), eq(finTitulo.ativo, true)))
      .orderBy(desc(finTitulo.createdAt))
      .limit(10)

    return {
      saldoTotal,
      aReceber,
      aPagar,
      resultado: aReceber - aPagar,
      vencendoHoje,
      vencidos,
      vencendo7Dias,
      alertasParcelas,
      duplicatasSuspeitas,
      propostasAguardandoImportacao,
      contasResume,
      lancamentosRecentes: recentes.map(r => ({
        tituloId:   r.tituloId,
        tipo:       r.tipo,
        descricao:  r.descricao,
        emissao:    fmtDateISO(r.emissao),
        valor:      Number(r.valor),
        pessoaNome: r.pessoaNome ?? null,
      })),
    }
  }),
})

// ─── TÍTULOS (Contas a Pagar / Receber) ──────────────────────────────────────

const tituloRouter = router({
  // Lista parcelas com todos os dados do título agregados
  list: protectedProcedure
    .input(z.object({
      tipo:          z.enum(['PAGAR', 'RECEBER']),
      status:        z.enum(['ABERTA', 'PAGA', 'CANCELADA', 'VENCIDA']).optional(),
      pessoaId:      z.number().nullish(),
      planoContasId: z.number().nullish(),
      centroCustoId: z.number().nullish(),
      dataIni:       z.string().nullish(),  // YYYY-MM-DD
      dataFim:       z.string().nullish(),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const hoje = hojeISO()

      const rows = await ctx.db
        .select({
          parcelaId:     finParcela.id,
          numero:        finParcela.numero,
          valor:         finParcela.valor,
          vencimento:    finParcela.vencimento,
          status:        finParcela.status,
          dataPagamento: finParcela.dataPagamento,
          valorPago:      finParcela.valorPago,
          juros:          finParcela.juros,
          multa:          finParcela.multa,
          desconto:       finParcela.desconto,
          formaPagamento: finParcela.formaPagamento,
          contaId:        finParcela.contaId,
          contaNome:      finContaBancaria.nome,
          tituloId:       finTitulo.id,
          tipo:           finTitulo.tipo,
          descricao:      finTitulo.descricao,
          documento:      finTitulo.documento,
          valorOriginal:  finTitulo.valorOriginal,
          emissao:       finTitulo.emissao,
          observacoes:   finTitulo.observacoes,
          pessoaId:      finTitulo.pessoaId,
          pessoaNome:    finPessoa.nome,
          planoId:       finTitulo.planoContasId,
          planoNome:     finPlanoContas.nome,
          centroId:      finTitulo.centroCustoId,
          centroNome:    finCentroCusto.nome,
          categoriaCustoId:   finTitulo.categoriaCustoId,
          categoriaCustoNome: finCategoriaCusto.nome,
          loteRateioId:  finTitulo.loteRateioId,
          propostaId:    finTitulo.propostaId,
          // Total de parcelas do título — permite exibir "Parcela X/Y" na lista
          // sem depender de alguém ter digitado isso manualmente na descrição.
          totalParcelas: sql<number>`(SELECT COUNT(*) FROM fin_parcela fp2 WHERE fp2.titulo_id = ${finParcela.tituloId})`,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPessoa,        eq(finTitulo.pessoaId,      finPessoa.id))
        .leftJoin(finPlanoContas,   eq(finTitulo.planoContasId, finPlanoContas.id))
        .leftJoin(finCentroCusto,   eq(finTitulo.centroCustoId, finCentroCusto.id))
        .leftJoin(finCategoriaCusto, eq(finTitulo.categoriaCustoId, finCategoriaCusto.id))
        .leftJoin(finContaBancaria, eq(finParcela.contaId,      finContaBancaria.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finTitulo.tipo, input.tipo),
          eq(finTitulo.ativo, true),
          input.pessoaId      ? eq(finTitulo.pessoaId,      input.pessoaId)      : undefined,
          input.planoContasId ? eq(finTitulo.planoContasId, input.planoContasId) : undefined,
          input.centroCustoId ? eq(finTitulo.centroCustoId, input.centroCustoId) : undefined,
          input.dataIni ? gte(finParcela.vencimento, input.dataIni as any) : undefined,
          input.dataFim ? lte(finParcela.vencimento, input.dataFim as any) : undefined,
        ))
        .orderBy(asc(finParcela.vencimento))

      // vencimento chega do mysql2 como objeto Date (coluna DATE sem
      // dateStrings — ver nota no CLAUDE.md). Comparar Date com a string
      // 'YYYY-MM-DD' dá NaN, e NaN em comparação é SEMPRE false: o filtro
      // "Vencidas" nunca achava nada, "Em Aberto" trazia junto as vencidas e
      // o badge nunca exibia "Vencida". Normalizar pra string resolve os três
      // de uma vez — e o cliente passa a receber 'YYYY-MM-DD' em vez de
      // '...T00:00:00.000Z', que em UTC-3 era lido como o dia anterior.
      // Quantos anexos cada título tem (📎 na lista). Consulta à parte e tolerante:
      // se a tabela fin_anexo ainda não existir (migração não rodada), a lista
      // continua funcionando, só sem o contador.
      const qtdAnexos = new Map<number, number>()
      const tituloIds = [...new Set(rows.map((r: any) => r.tituloId))]
      if (tituloIds.length) {
        try {
          const [cnt]: any = await getRawPoolFin().query(
            `SELECT titulo_id AS tituloId, COUNT(*) AS n FROM fin_anexo
              WHERE empresa_id = ? AND titulo_id IN (?) GROUP BY titulo_id`,
            [empId, tituloIds],
          )
          for (const c of cnt) qtdAnexos.set(Number(c.tituloId), Number(c.n))
        } catch { /* sem tabela ainda */ }
      }

      return rows
        .map((r: any) => ({ ...r, vencimento: fmtDateISO(r.vencimento), qtdAnexos: qtdAnexos.get(r.tituloId) ?? 0 }))
        .filter((r: any) => {
          if (!input.status) return true
          const isVencida = r.status === 'ABERTA' && r.vencimento < hoje
          if (input.status === 'VENCIDA') return isVencida
          if (input.status === 'ABERTA')  return r.status === 'ABERTA' && !isVencida
          return r.status === input.status
        })
        .map((r: any) => ({
          ...r,
          statusDisplay: r.status === 'ABERTA' && r.vencimento < hoje ? 'VENCIDA' : r.status,
        }))
    }),

  // Busca título completo com parcelas e pessoa (para comprovante PDF)
  byId: protectedProcedure
    .input(z.object({ tituloId: z.number() }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [titulo] = await ctx.db
        .select({
          id:            finTitulo.id,
          tipo:          finTitulo.tipo,
          descricao:     finTitulo.descricao,
          documento:     finTitulo.documento,
          valorOriginal: finTitulo.valorOriginal,
          emissao:       finTitulo.emissao,
          observacoes:   finTitulo.observacoes,
          propostaId:    finTitulo.propostaId,
          pessoaId:            finTitulo.pessoaId,
          pessoaNome:          finPessoa.nome,
          pessoaFantasia:      finPessoa.fantasia,
          pessoaCpfCnpj:       finPessoa.cpfCnpj,
          pessoaTelefone:      finPessoa.telefone,
          pessoaEmail:         finPessoa.email,
          pessoaLogradouro:    finPessoa.logradouro,
          pessoaNumero:        finPessoa.numero,
          pessoaComplemento:   finPessoa.complemento,
          pessoaBairro:        finPessoa.bairro,
          pessoaCidade:        finPessoa.cidade,
          pessoaEstado:        finPessoa.estado,
          pessoaBanco:         finPessoa.banco,
          pessoaTipoPix:       finPessoa.tipoPix,
          pessoaChavePix:      finPessoa.chavePix,
          pessoaTipoPagamento: finPessoa.tipoPagamento,
          planoContasId: finTitulo.planoContasId,
          planoNome:     finPlanoContas.nome,
          centroCustoId: finTitulo.centroCustoId,
          centroNome:    finCentroCusto.nome,
          categoriaCustoId:   finTitulo.categoriaCustoId,
          categoriaCustoNome: finCategoriaCusto.nome,
        })
        .from(finTitulo)
        .leftJoin(finPessoa,       eq(finTitulo.pessoaId,      finPessoa.id))
        .leftJoin(finPlanoContas,  eq(finTitulo.planoContasId, finPlanoContas.id))
        .leftJoin(finCentroCusto,  eq(finTitulo.centroCustoId, finCentroCusto.id))
        .leftJoin(finCategoriaCusto, eq(finTitulo.categoriaCustoId, finCategoriaCusto.id))
        .where(and(eq(finTitulo.id, input.tituloId), eq(finTitulo.empresaId, empId)))
        .limit(1)

      if (!titulo) throw new TRPCError({ code: 'NOT_FOUND' })

      const parcelas = await ctx.db
        .select()
        .from(finParcela)
        .where(eq(finParcela.tituloId, input.tituloId))
        .orderBy(asc(finParcela.numero))

      return { titulo: { ...titulo, emissao: fmtDateISO(titulo.emissao) }, parcelas }
    }),

  // Cria título + parcelas
  create: protectedProcedure
    .input(z.object({
      tipo:          z.enum(['PAGAR', 'RECEBER']),
      descricao:     z.string().min(1),
      documento:     z.string().nullish(),
      pessoaId:      z.number().nullish(),
      planoContasId: z.number().nullish(),
      centroCustoId: z.number().nullish(),
      categoriaCustoId: z.number().nullish(),
      propostaId:    z.number().nullish(),
      valorOriginal: z.number().positive(),
      emissao:       z.string(),  // YYYY-MM-DD
      observacoes:   z.string().nullish(),
      parcelas: z.array(z.object({
        numero:     z.number(),
        valor:      z.number().positive(),
        vencimento: z.string(),  // YYYY-MM-DD
      })).min(1),
      ignorarDuplicata: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const { parcelas, ...tituloData } = input

      for (const p of parcelas) {
        await verificarPeriodoAberto(ctx.db, empId, p.vencimento)
      }

      // Alerta de possível duplicata: mesmo tipo + valor + descrição (e pessoa,
      // se informada) nos últimos 60 dias. O front confirma e reenvia com
      // ignorarDuplicata=true se for intencional.
      //
      // Achado em 2026-09-20: o alerta compara por EMISSÃO (60 dias pra trás),
      // mas a tela de Lançamentos filtra por VENCIMENTO da parcela (padrão:
      // só os últimos 5 dias) — os dois podem divergir bastante (importação
      // de extrato com vencimento retroativo, edição manual depois, parcela
      // com vencimento em outro mês). Resultado: o alerta acha um título real
      // que o usuário não consegue achar na lista com o filtro padrão, sem
      // pista nenhuma do motivo. Corrigido incluindo vencimento/status/origem
      // da PRIMEIRA parcela na mensagem, e uma dica explícita de onde olhar.
      if (!input.ignorarDuplicata) {
        const desde = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10)
        const [possivel] = await ctx.db
          .select({
            id: finTitulo.id, emissao: finTitulo.emissao, descricao: finTitulo.descricao,
            vencimento: finParcela.vencimento, status: finParcela.status,
            extratoFingerprint: finParcela.extratoFingerprint,
          })
          .from(finTitulo)
          .innerJoin(finParcela, eq(finParcela.tituloId, finTitulo.id))
          .where(and(
            eq(finTitulo.empresaId, empId),
            eq(finTitulo.tipo, tituloData.tipo),
            eq(finTitulo.ativo, true),
            eq(finTitulo.valorOriginal, tituloData.valorOriginal.toFixed(2)),
            sql`UPPER(TRIM(${finTitulo.descricao})) = UPPER(TRIM(${tituloData.descricao}))`,
            tituloData.pessoaId ? eq(finTitulo.pessoaId, tituloData.pessoaId) : undefined,
            gte(finTitulo.emissao, desde as any),
          ))
          .orderBy(asc(finParcela.numero))
          .limit(1)
        if (possivel) {
          const paraBR = (iso: string) => iso.split('-').reverse().join('/')
          const dataEmissao    = paraBR(fmtDateISO(possivel.emissao))
          const dataVencimento = paraBR(fmtDateISO(possivel.vencimento))
          const origemExtrato  = possivel.extratoFingerprint ? ' (veio de uma importação de extrato bancário)' : ''
          throw new TRPCError({
            code: 'CONFLICT',
            message: `POSSIVEL_DUPLICATA|Já existe o título #${possivel.id} "${possivel.descricao}"${origemExtrato} com o mesmo valor, emitido em ${dataEmissao}, vencimento em ${dataVencimento} (status: ${possivel.status}). Se não aparecer na lista, amplie o filtro "Vencimento a partir de" até essa data. Confirme se este lançamento não é repetido.`,
          })
        }
      }

      const [res] = await ctx.db.insert(finTitulo).values({
        empresaId:      empId,
        tipo:           tituloData.tipo,
        descricao:      tituloData.descricao,
        documento:      tituloData.documento ?? null,
        pessoaId:       tituloData.pessoaId ?? null,
        planoContasId:  tituloData.planoContasId ?? null,
        centroCustoId:  tituloData.centroCustoId ?? null,
        categoriaCustoId: tituloData.categoriaCustoId ?? null,
        propostaId:     tituloData.propostaId ?? null,
        valorOriginal:  tituloData.valorOriginal.toFixed(2),
        emissao:        tituloData.emissao as any,
        observacoes:    tituloData.observacoes ?? null,
        ativo:          true,
      })

      const tituloId = (res as any).insertId as number

      await ctx.db.insert(finParcela).values(
        parcelas.map(p => ({
          tituloId,
          numero:     p.numero,
          valor:      p.valor.toFixed(2),
          vencimento: p.vencimento as any,
          status:     'ABERTA' as const,
        }))
      )

      return { tituloId, ok: true }
    }),

  // Lista os demais títulos gerados a partir da mesma nota/compra rateada
  porLote: protectedProcedure
    .input(z.object({ loteRateioId: z.string() }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      return ctx.db
        .select({
          tituloId:   finTitulo.id,
          descricao:  finTitulo.descricao,
          valor:      finTitulo.valorOriginal,
          centroNome: finCentroCusto.nome,
          categoriaNome: finCategoriaCusto.nome,
        })
        .from(finTitulo)
        .leftJoin(finCentroCusto, eq(finTitulo.centroCustoId, finCentroCusto.id))
        .leftJoin(finCategoriaCusto, eq(finTitulo.categoriaCustoId, finCategoriaCusto.id))
        .where(and(eq(finTitulo.loteRateioId, input.loteRateioId), eq(finTitulo.empresaId, empId)))
    }),

  // Divide uma única nota/compra em vários títulos PAGAR, um por projeto/centro de custo,
  // mantendo um vínculo (loteRateioId) entre eles para identificar a origem comum.
  criarRateio: protectedProcedure
    .input(z.object({
      descricao:   z.string().min(1),
      documento:   z.string().nullish(),
      pessoaId:    z.number().nullish(),
      emissao:     z.string(),      // YYYY-MM-DD
      vencimento:  z.string(),      // YYYY-MM-DD — única data para todas as parcelas do rateio
      observacoes: z.string().nullish(),
      itens: z.array(z.object({
        centroCustoId:    z.number(),
        categoriaCustoId: z.number().nullish(),
        planoContasId:    z.number().nullish(),
        valor:            z.number().positive(),
      })).min(2),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const loteId = randomUUID()

      const tituloIds: number[] = []
      for (const item of input.itens) {
        const [res] = await ctx.db.insert(finTitulo).values({
          empresaId:        empId,
          tipo:             'PAGAR',
          descricao:        input.descricao,
          documento:        input.documento ?? null,
          pessoaId:         input.pessoaId ?? null,
          planoContasId:    item.planoContasId ?? null,
          centroCustoId:    item.centroCustoId,
          categoriaCustoId: item.categoriaCustoId ?? null,
          loteRateioId:     loteId,
          valorOriginal:    item.valor.toFixed(2),
          emissao:          input.emissao as any,
          observacoes:      input.observacoes ?? null,
          ativo:            true,
        })
        const tituloId = (res as any).insertId as number
        await ctx.db.insert(finParcela).values({
          tituloId,
          numero:     1,
          valor:      item.valor.toFixed(2),
          vencimento: input.vencimento as any,
          status:     'ABERTA',
        })
        tituloIds.push(tituloId)
      }

      return { ok: true, loteId, tituloIds }
    }),

  // Atualiza título + parcelas ABERTAS
  update: protectedProcedure
    .input(z.object({
      tituloId:      z.number(),
      descricao:     z.string().min(1),
      documento:     z.string().nullish(),
      // undefined = não mexer (preserva valor atual); null = desvincular de propósito
      pessoaId:      z.number().nullable().optional(),
      planoContasId: z.number().nullable().optional(),
      centroCustoId: z.number().nullable().optional(),
      categoriaCustoId: z.number().nullable().optional(),
      observacoes:   z.string().nullish(),
      emissao:       z.string(),
      // parcelaId presente = atualiza existente; ausente = nova parcela
      parcelas: z.array(z.object({
        parcelaId:  z.number().optional(),
        valor:      z.number().positive(),
        vencimento: z.string(),
      })),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [titulo] = await ctx.db
        .select({ id: finTitulo.id })
        .from(finTitulo)
        .where(and(eq(finTitulo.id, input.tituloId), eq(finTitulo.empresaId, empId)))
        .limit(1)

      if (!titulo) throw new TRPCError({ code: 'NOT_FOUND' })

      for (const p of input.parcelas) {
        await verificarPeriodoAberto(ctx.db, empId, p.vencimento)
      }

      const existentes = input.parcelas.filter(p => p.parcelaId !== undefined)
      const novas      = input.parcelas.filter(p => p.parcelaId === undefined)

      // Calcula novo valorOriginal: parcelas existentes editadas + pagas intactas + novas
      const todasParcelas = await ctx.db
        .select({ id: finParcela.id, numero: finParcela.numero, status: finParcela.status, valor: finParcela.valor })
        .from(finParcela)
        .where(eq(finParcela.tituloId, input.tituloId))

      const editMap  = new Map(existentes.map(p => [p.parcelaId!, p]))
      const somaExistentes = todasParcelas.reduce((sum, p) => {
        const edit = editMap.get(p.id)
        return sum + Number(edit ? edit.valor : p.valor)
      }, 0)
      const somaNovas = novas.reduce((sum, p) => sum + p.valor, 0)
      const novoTotal = somaExistentes + somaNovas

      // Atualiza cabeçalho do título
      // pessoaId/planoContasId/centroCustoId/categoriaCustoId: só entram no SET se vierem
      // explicitamente no payload (undefined = preserva vínculo atual, não apaga)
      await ctx.db
        .update(finTitulo)
        .set({
          descricao:     input.descricao,
          documento:     input.documento ?? null,
          ...(input.pessoaId !== undefined ? { pessoaId: input.pessoaId } : {}),
          ...(input.planoContasId !== undefined ? { planoContasId: input.planoContasId } : {}),
          ...(input.centroCustoId !== undefined ? { centroCustoId: input.centroCustoId } : {}),
          ...(input.categoriaCustoId !== undefined ? { categoriaCustoId: input.categoriaCustoId } : {}),
          observacoes:   input.observacoes ?? null,
          emissao:       input.emissao as any,
          valorOriginal: novoTotal.toFixed(2),
          updatedAt:     new Date(),
        })
        .where(eq(finTitulo.id, input.tituloId))

      // Atualiza parcelas ABERTAS existentes
      for (const p of existentes) {
        await ctx.db
          .update(finParcela)
          .set({ valor: p.valor.toFixed(2), vencimento: p.vencimento as any })
          .where(and(
            eq(finParcela.id, p.parcelaId!),
            eq(finParcela.tituloId, input.tituloId),
            eq(finParcela.status, 'ABERTA'),
          ))
      }

      // Insere novas parcelas
      if (novas.length > 0) {
        // Descobre o maior número de parcela existente para continuar a sequência
        const maxNum = todasParcelas.reduce((m, p) => Math.max(m, p.numero ?? 0), 0)
        await ctx.db.insert(finParcela).values(
          novas.map((p, i) => ({
            tituloId:  input.tituloId,
            numero:    maxNum + i + 1,
            valor:     p.valor.toFixed(2),
            vencimento: p.vencimento as any,
            status:    'ABERTA' as const,
          }))
        )
      }

      return { ok: true }
    }),

  // Cancela um título sem excluí-lo — diferente de delete: fica no banco para
  // rastreabilidade (auditoria, histórico), só some das listas e do saldo em
  // aberto (ativo=false, mesmo filtro que dashboard/lançamentos já usam).
  // Bloqueado se já existe parcela paga (nesse caso a movimentação já aconteceu
  // de verdade — estornar a baixa antes de cancelar, não o contrário).
  cancelar: protectedProcedure
    .input(z.object({ tituloId: z.number().int().positive(), motivo: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [titulo] = await ctx.db
        .select()
        .from(finTitulo)
        .where(and(eq(finTitulo.id, input.tituloId), eq(finTitulo.empresaId, empId)))
        .limit(1)
      if (!titulo) throw new TRPCError({ code: 'NOT_FOUND' })
      if (!titulo.ativo) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Título já está cancelado' })

      const [pagaExistente] = await ctx.db
        .select({ id: finParcela.id })
        .from(finParcela)
        .where(and(eq(finParcela.tituloId, input.tituloId), eq(finParcela.status, 'PAGA')))
        .limit(1)
      if (pagaExistente) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Título possui parcela(s) paga(s). Estorne o(s) pagamento(s) antes de cancelar.' })

      await ctx.db.update(finTitulo).set({
        ativo: false,
        observacoes: [titulo.observacoes, input.motivo ? `[Cancelado] ${input.motivo}` : '[Cancelado]'].filter(Boolean).join(' — '),
        updatedAt: new Date(),
      }).where(eq(finTitulo.id, input.tituloId))

      await registrarAuditoria(ctx.db, ctx, {
        acao: 'UPDATE', entidade: 'fin_titulo', entidadeId: input.tituloId,
        dadosAntes: titulo, dadosDepois: { ...titulo, ativo: false, observacoes: input.motivo ?? null },
      })

      return { ok: true }
    }),

  // Exclui título (e cascata parcelas) — requer senha de administrador
  delete: protectedProcedure
    .input(z.object({ tituloId: z.number(), senhaAdmin: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Valida senha do administrador
      const senhaHash = createHash('sha256').update(input.senhaAdmin + 'atomtech_salt').digest('hex')
      const [admin] = await ctx.db
        .select({ id: usuario.id })
        .from(usuario)
        .where(and(
          eq(usuario.empresaId, empId),
          eq(usuario.role, 'admin'),
          eq(usuario.senhaHash, senhaHash),
        ))
        .limit(1)
      if (!admin) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Senha de administrador incorreta' })

      const [titulo] = await ctx.db
        .select()
        .from(finTitulo)
        .where(and(eq(finTitulo.id, input.tituloId), eq(finTitulo.empresaId, empId)))
        .limit(1)

      if (!titulo) throw new TRPCError({ code: 'NOT_FOUND' })

      // Verifica se tem parcelas pagas
      const [paga] = await ctx.db
        .select({ id: finParcela.id })
        .from(finParcela)
        .where(and(eq(finParcela.tituloId, input.tituloId), eq(finParcela.status, 'PAGA')))
        .limit(1)

      if (paga) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Título possui parcelas pagas. Estorne os pagamentos antes de excluir.' })

      // Bloqueia exclusão se qualquer parcela cair num período já fechado
      const parcelasDoTitulo = await ctx.db
        .select({ vencimento: finParcela.vencimento })
        .from(finParcela)
        .where(eq(finParcela.tituloId, input.tituloId))
      for (const p of parcelasDoTitulo) {
        await verificarPeriodoAberto(ctx.db, empId, p.vencimento as any)
      }

      await ctx.db.delete(finTitulo).where(eq(finTitulo.id, input.tituloId))
      await registrarAuditoria(ctx.db, ctx, {
        acao: 'DELETE', entidade: 'fin_titulo', entidadeId: input.tituloId, dadosAntes: titulo,
      })
      return { ok: true }
    }),

  // ── Exclusão em lote (limpeza de duplicatas OFX) ──────────────────────────
  // Valida senha do admin UMA VEZ para o lote inteiro.
  // Permite excluir mesmo parcelas PAGAS (uso exclusivo para limpeza de duplicatas).
  // Retorna preview dos títulos que SERÃO excluídos antes de confirmar.
  previewLote: protectedProcedure
    .input(z.object({ tituloIds: z.array(z.number()) }))
    .query(async ({ ctx, input }) => {
      if (input.tituloIds.length === 0) return { itens: [] }
      const empId = ctx.usuario.empresaId

      const rows = await ctx.db
        .select({
          id:        finTitulo.id,
          tipo:      finTitulo.tipo,
          descricao: finTitulo.descricao,
          valor:     finTitulo.valorOriginal,
          emissao:   finTitulo.emissao,
          pessoaNome: finPessoa.nome,
        })
        .from(finTitulo)
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          inArray(finTitulo.id, input.tituloIds),
        ))

      return { itens: rows }
    }),

  deleteLote: protectedProcedure
    .input(z.object({
      tituloIds:  z.array(z.number()).min(1).max(200),
      senhaAdmin: z.string(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Valida senha do admin UMA VEZ para o lote todo
      const senhaHash = createHash('sha256').update(input.senhaAdmin + 'atomtech_salt').digest('hex')
      const [admin] = await ctx.db
        .select({ id: usuario.id })
        .from(usuario)
        .where(and(
          eq(usuario.empresaId, empId),
          eq(usuario.role, 'admin'),
          eq(usuario.senhaHash, senhaHash),
        ))
        .limit(1)
      if (!admin) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Senha de administrador incorreta' })

      // Verifica que todos os IDs pertencem à empresa
      const titulos = await ctx.db
        .select()
        .from(finTitulo)
        .where(and(
          eq(finTitulo.empresaId, empId),
          inArray(finTitulo.id, input.tituloIds),
        ))

      const idsValidos = titulos.map((t: any) => t.id)
      if (idsValidos.length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'Nenhum título encontrado' })

      // Exclui em lote (cascata remove as parcelas via FK)
      await ctx.db.delete(finTitulo).where(inArray(finTitulo.id, idsValidos))

      for (const t of titulos) {
        await registrarAuditoria(ctx.db, ctx, {
          acao: 'DELETE', entidade: 'fin_titulo', entidadeId: t.id, dadosAntes: t,
        })
      }

      return { ok: true, excluidos: idsValidos.length }
    }),
})

// ─── PARCELAS (Baixa / Estorno) ───────────────────────────────────────────────

const parcelaRouter = router({
  baixar: protectedProcedure
    .input(z.object({
      parcelaId:      z.number(),
      // null só para 'financiamento': a parte que o banco financiador paga
      // direto ao distribuidor não passa por conta da Atom (mesma regra do
      // título do kit criado na importação da proposta).
      contaId:        z.number().nullable(),
      dataPagamento:  z.string(),  // YYYY-MM-DD
      valorPago:      z.number().positive(),
      juros:          z.number().min(0).default(0),
      multa:          z.number().min(0).default(0),
      desconto:       z.number().min(0).default(0),
      formaPagamento: z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Valida que a parcela pertence à empresa
      const [parcela] = await ctx.db
        .select({ id: finParcela.id, status: finParcela.status, tituloId: finParcela.tituloId })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(eq(finParcela.id, input.parcelaId), eq(finTitulo.empresaId, empId)))
        .limit(1)

      if (!parcela) throw new TRPCError({ code: 'NOT_FOUND', message: 'Parcela não encontrada' })
      if (parcela.status === 'PAGA') throw new TRPCError({ code: 'BAD_REQUEST', message: 'Parcela já está paga' })
      if (parcela.status === 'CANCELADA') throw new TRPCError({ code: 'BAD_REQUEST', message: 'Parcela cancelada não pode ser baixada' })
      if (input.contaId === null && input.formaPagamento !== 'financiamento') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Informe a conta bancária da baixa.' })
      }

      await verificarPeriodoAberto(ctx.db, empId, input.dataPagamento)

      const [parcelaAntes] = await ctx.db.select().from(finParcela).where(eq(finParcela.id, input.parcelaId)).limit(1)

      const depois = {
        status:         'PAGA' as const,
        contaId:        input.contaId,
        dataPagamento:  input.dataPagamento,
        valorPago:      input.valorPago.toFixed(2),
        juros:          input.juros.toFixed(2),
        multa:          input.multa.toFixed(2),
        desconto:       input.desconto.toFixed(2),
        formaPagamento: input.formaPagamento ?? null,
      }

      await ctx.db
        .update(finParcela)
        .set({ ...depois, dataPagamento: depois.dataPagamento as any })
        .where(eq(finParcela.id, input.parcelaId))

      await registrarAuditoria(ctx.db, ctx, {
        acao: 'BAIXA', entidade: 'fin_parcela', entidadeId: input.parcelaId,
        dadosAntes: parcelaAntes, dadosDepois: depois,
      })

      return { ok: true }
    }),

  estornar: protectedProcedure
    .input(z.object({ parcelaId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [parcela] = await ctx.db
        .select({ id: finParcela.id, status: finParcela.status })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(eq(finParcela.id, input.parcelaId), eq(finTitulo.empresaId, empId)))
        .limit(1)

      if (!parcela) throw new TRPCError({ code: 'NOT_FOUND', message: 'Parcela não encontrada' })
      if (parcela.status !== 'PAGA') throw new TRPCError({ code: 'BAD_REQUEST', message: 'Somente parcelas pagas podem ser estornadas' })

      const [parcelaAntes] = await ctx.db.select().from(finParcela).where(eq(finParcela.id, input.parcelaId)).limit(1)
      await verificarPeriodoAberto(ctx.db, empId, parcelaAntes.dataPagamento as any)

      await ctx.db
        .update(finParcela)
        .set({
          status:         'ABERTA',
          contaId:        null,
          dataPagamento:  null,
          valorPago:      null,
          juros:          '0',
          multa:          '0',
          desconto:       '0',
          formaPagamento: null,
        })
        .where(eq(finParcela.id, input.parcelaId))

      await registrarAuditoria(ctx.db, ctx, {
        acao: 'ESTORNO', entidade: 'fin_parcela', entidadeId: input.parcelaId, dadosAntes: parcelaAntes,
      })

      return { ok: true }
    }),

  // Corrige a conta bancária vinculada a um lançamento já registrado
  // (ex.: importação de extrato atribuiu o banco errado)
  atualizarConta: protectedProcedure
    .input(z.object({ parcelaId: z.number(), contaId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const [parcela] = await ctx.db
        .select({ id: finParcela.id })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(eq(finParcela.id, input.parcelaId), eq(finTitulo.empresaId, empId)))
        .limit(1)
      if (!parcela) throw new TRPCError({ code: 'NOT_FOUND', message: 'Parcela não encontrada' })

      const [conta] = await ctx.db
        .select({ id: finContaBancaria.id })
        .from(finContaBancaria)
        .where(and(eq(finContaBancaria.id, input.contaId), eq(finContaBancaria.empresaId, empId)))
        .limit(1)
      if (!conta) throw new TRPCError({ code: 'NOT_FOUND', message: 'Conta bancária não encontrada' })

      await ctx.db
        .update(finParcela)
        .set({ contaId: input.contaId })
        .where(eq(finParcela.id, input.parcelaId))

      return { ok: true }
    }),
})

// ─── TRANSFERÊNCIAS ───────────────────────────────────────────────────────────

const transferenciaRouter = router({
  list: protectedProcedure
    .input(z.object({
      dataIni: z.string().nullish(),
      dataFim: z.string().nullish(),
    }).optional())
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const transferencias = await ctx.db
        .select()
        .from(finTransferencia)
        .where(and(
          eq(finTransferencia.empresaId, empId),
          input?.dataIni ? gte(finTransferencia.data, input.dataIni as any) : undefined,
          input?.dataFim ? lte(finTransferencia.data, input.dataFim as any) : undefined,
        ))
        .orderBy(desc(finTransferencia.data))

      // Carrega todas as contas da empresa para resolver nomes
      const contas = await ctx.db
        .select({ id: finContaBancaria.id, nome: finContaBancaria.nome })
        .from(finContaBancaria)
        .where(eq(finContaBancaria.empresaId, empId))

      const contaMap = new Map(contas.map((c: any) => [c.id, c.nome]))

      return transferencias.map((t: any) => ({
        ...t,
        contaOrigemNome:  contaMap.get(t.contaOrigemId)  ?? '—',
        contaDestinoNome: contaMap.get(t.contaDestinoId) ?? '—',
      }))
    }),

  create: protectedProcedure
    .input(z.object({
      contaOrigemId:  z.number(),
      contaDestinoId: z.number(),
      valor:          z.number().positive(),
      data:           z.string(),  // YYYY-MM-DD
      descricao:      z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      if (input.contaOrigemId === input.contaDestinoId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Conta de origem e destino devem ser diferentes' })
      }

      // Valida que ambas as contas pertencem à empresa
      const contas = await ctx.db
        .select({ id: finContaBancaria.id })
        .from(finContaBancaria)
        .where(and(
          eq(finContaBancaria.empresaId, empId),
          eq(finContaBancaria.ativo, true),
        ))

      const contaIds = new Set(contas.map((c: any) => c.id))
      if (!contaIds.has(input.contaOrigemId) || !contaIds.has(input.contaDestinoId)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Conta não encontrada' })
      }

      await ctx.db.insert(finTransferencia).values({
        empresaId:      empId,
        contaOrigemId:  input.contaOrigemId,
        contaDestinoId: input.contaDestinoId,
        valor:          input.valor.toFixed(2),
        data:           input.data as any,
        descricao:      input.descricao ?? null,
      })

      return { ok: true }
    }),

  update: protectedProcedure
    .input(z.object({
      id:             z.number(),
      contaOrigemId:  z.number(),
      contaDestinoId: z.number(),
      valor:          z.number().positive(),
      data:           z.string(),
      descricao:      z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      if (input.contaOrigemId === input.contaDestinoId)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Origem e destino devem ser contas diferentes' })

      const [transf] = await ctx.db
        .select({ id: finTransferencia.id })
        .from(finTransferencia)
        .where(and(eq(finTransferencia.id, input.id), eq(finTransferencia.empresaId, empId)))
        .limit(1)

      if (!transf) throw new TRPCError({ code: 'NOT_FOUND' })

      await ctx.db
        .update(finTransferencia)
        .set({
          contaOrigemId:  input.contaOrigemId,
          contaDestinoId: input.contaDestinoId,
          valor:          input.valor.toFixed(2),
          data:           input.data as any,
          descricao:      input.descricao ?? null,
        })
        .where(eq(finTransferencia.id, input.id))

      return { ok: true }
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.number(), senhaAdmin: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Valida senha do administrador
      const senhaHash = createHash('sha256').update(input.senhaAdmin + 'atomtech_salt').digest('hex')
      const [admin] = await ctx.db
        .select({ id: usuario.id })
        .from(usuario)
        .where(and(
          eq(usuario.empresaId, empId),
          eq(usuario.role, 'admin'),
          eq(usuario.senhaHash, senhaHash),
        ))
        .limit(1)
      if (!admin) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Senha de administrador incorreta' })

      const [transf] = await ctx.db
        .select({ id: finTransferencia.id })
        .from(finTransferencia)
        .where(and(eq(finTransferencia.id, input.id), eq(finTransferencia.empresaId, empId)))
        .limit(1)

      if (!transf) throw new TRPCError({ code: 'NOT_FOUND' })

      await ctx.db.delete(finTransferencia).where(eq(finTransferencia.id, input.id))
      return { ok: true }
    }),
})

// ─── EMPRESA (dados da empresa para cabeçalho dos comprovantes) ───────────────

const empresaFinRouter = router({
  minha: protectedProcedure.query(async ({ ctx }) => {
    const [emp] = await ctx.db
      .select({
        nome:           empresa.nome,
        cnpj:           empresa.cnpj,
        telefone:       empresa.telefone,
        email:          empresa.email,
        logoUrl:        empresa.logoUrl,
        cidade:         empresa.cidade,
        estado:         empresa.estado,
        endereco:       empresa.endereco,
        cep:            empresa.cep,
        bancoNome:      empresa.bancoNome,
        bancoAgencia:   empresa.bancoAgencia,
        bancoConta:     empresa.bancoConta,
        bancoTipo:      empresa.bancoTipo,
        bancoPixTipo:   empresa.bancoPixTipo,
        bancoPixChave:  empresa.bancoPixChave,
        rodapeTexto:    empresa.rodapeTexto,
      })
      .from(empresa)
      .where(eq(empresa.id, ctx.usuario.empresaId))
      .limit(1)
    if (!emp) throw new TRPCError({ code: 'NOT_FOUND' })
    return emp
  }),
})

// ─── FLUXO DE CAIXA ──────────────────────────────────────────────────────────

const fluxoCaixaRouter = router({
  projecao: protectedProcedure
    .input(z.object({
      dataIni: z.string(),  // YYYY-MM-DD
      dataFim: z.string(),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Saldo atual = saldo_inicial das contas + recebimentos realizados - pagamentos realizados
      const contas = await ctx.db
        .select({ saldoInicial: finContaBancaria.saldoInicial })
        .from(finContaBancaria)
        .where(and(eq(finContaBancaria.empresaId, empId), eq(finContaBancaria.ativo, true)))

      const saldoBase = contas.reduce((s, c) => s + Number(c.saldoInicial ?? 0), 0)

      const parcelasPagas = await ctx.db
        .select({ valorPago: finParcela.valorPago, tipo: finTitulo.tipo })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finParcela.status, 'PAGA'),
          eq(finTitulo.ativo, true),
        ))

      const totalRecebido = parcelasPagas
        .filter(p => p.tipo === 'RECEBER')
        .reduce((s, p) => s + Number(p.valorPago ?? 0), 0)
      const totalPago = parcelasPagas
        .filter(p => p.tipo === 'PAGAR')
        .reduce((s, p) => s + Number(p.valorPago ?? 0), 0)

      // Mesma conta do painel (lib/finSaldo): respeita a data do saldo inicial
      // e as transferências. saldoBase/totais acima ficam só por compatibilidade.
      void saldoBase; void totalRecebido; void totalPago
      const saldosAtuais = await calcularSaldos(empId)
      const saldoAtual = saldosAtuais.contas.reduce((s, c) => s + c.saldo, 0) + saldosAtuais.semConta

      // Parcelas abertas no período filtrado
      const abertas = await ctx.db
        .select({
          id:         finParcela.id,
          valor:      finParcela.valor,
          vencimento: finParcela.vencimento,
          numero:     finParcela.numero,
          tipo:       finTitulo.tipo,
          descricao:  finTitulo.descricao,
          pessoaNome: finPessoa.nome,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finParcela.status, 'ABERTA'),
          eq(finTitulo.ativo, true),
          gte(finParcela.vencimento, input.dataIni as any),
          lte(finParcela.vencimento, input.dataFim as any),
        ))
        .orderBy(asc(finParcela.vencimento))

      // Parcelas vencidas (antes de dataIni, ainda abertas) — saldo em atraso
      const vencidas = await ctx.db
        .select({
          id:         finParcela.id,
          valor:      finParcela.valor,
          vencimento: finParcela.vencimento,
          numero:     finParcela.numero,
          tipo:       finTitulo.tipo,
          descricao:  finTitulo.descricao,
          pessoaNome: finPessoa.nome,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finParcela.status, 'ABERTA'),
          eq(finTitulo.ativo, true),
          lte(finParcela.vencimento, input.dataIni as any),
        ))

      const normalize = (arr: typeof abertas) => arr.map(p => ({
        id:         p.id,
        vencimento: String(p.vencimento).slice(0, 10),
        valor:      Number(p.valor),
        numero:     p.numero,
        tipo:       p.tipo as 'PAGAR' | 'RECEBER',
        descricao:  p.descricao,
        pessoaNome: p.pessoaNome ?? null,
      }))

      return {
        saldoAtual,
        parcelas:        normalize(abertas),
        parcelasVencidas: normalize(vencidas),
      }
    }),
})

// ─── INTEGRAÇÃO COM PROPOSTAS ────────────────────────────────────────────────

function addDias(base: string, dias: number, tipo: 'corridos' | 'uteis'): string {
  const d = new Date(base + 'T12:00:00')
  if (tipo === 'corridos' || dias === 0) {
    d.setDate(d.getDate() + dias)
  } else {
    let added = 0
    while (added < dias) {
      d.setDate(d.getDate() + 1)
      const dow = d.getDay()
      if (dow !== 0 && dow !== 6) added++
    }
  }
  return d.toISOString().slice(0, 10)
}

const propostaFinRouter = router({

  // Lista propostas com contrato formalizado — com flag se já foram importadas
  listar: protectedProcedure.query(async ({ ctx }) => {
    const empId = ctx.usuario.empresaId
    const result = await ctx.db.execute(sql`
      SELECT
        p.id, p.numero, p.tipo_proposta AS tipoProposta,
        p.titulo_servico AS tituloServico,
        p.status, p.data_emissao AS dataEmissao,
        p.contrato_formalizado AS contratoFormalizado,
        p.data_formalizacao AS dataFormalizacao,
        c.id AS clienteId, c.nome AS clienteNome, c.cpf_cnpj AS clienteCpfCnpj,
        c.email AS clienteEmail, c.telefone AS clienteTelefone,
        prec.preco_final AS valorTotal,
        p.fin_importacao_arquivada AS arquivada,
        ft.id AS tituloFinId, ft.descricao AS tituloFinDescricao
      FROM proposta p
      INNER JOIN cliente c ON c.id = p.cliente_id
      LEFT JOIN precificacao prec ON prec.proposta_id = p.id
      LEFT JOIN fin_titulo ft ON ft.proposta_id = p.id AND ft.empresa_id = ${empId}
      WHERE p.empresa_id = ${empId}
        AND p.status = 'aceita'
        AND p.contrato_formalizado = 1
        AND (p.is_template IS NULL OR p.is_template = 0)
      ORDER BY p.data_formalizacao DESC, p.data_emissao DESC
    `) as any
    // mysql2 retorna [rows, fields] — extrai só as linhas
    const data: any[] = Array.isArray(result) && Array.isArray(result[0])
      ? result[0]
      : Array.isArray(result) ? result : (result as any).rows ?? []
    return data.map((r: any) => ({
      id:                  Number(r.id),
      numero:              String(r.numero ?? ''),
      tipoProposta:        String(r.tipoProposta ?? ''),
      tituloServico:       r.tituloServico ? String(r.tituloServico) : null,
      status:              String(r.status ?? ''),
      dataEmissao:         r.dataEmissao ? String(r.dataEmissao).slice(0, 10) : null,
      dataFormalizacao:    r.dataFormalizacao ? String(r.dataFormalizacao).slice(0, 10) : null,
      clienteId:           Number(r.clienteId),
      clienteNome:         String(r.clienteNome ?? ''),
      clienteCpfCnpj:      r.clienteCpfCnpj ? String(r.clienteCpfCnpj) : null,
      clienteEmail:        r.clienteEmail ? String(r.clienteEmail) : null,
      clienteTelefone:     r.clienteTelefone ? String(r.clienteTelefone) : null,
      valorTotal:          r.valorTotal ? Number(r.valorTotal) : null,
      importada:           !!r.tituloFinId,
      arquivada:           Number(r.arquivada) === 1,
      tituloFinId:         r.tituloFinId ? Number(r.tituloFinId) : null,
      tituloFinDescricao:  r.tituloFinDescricao ? String(r.tituloFinDescricao) : null,
    }))
  }),

  // Arquiva/restaura uma proposta da lista de importação — para duplicatas de
  // formalização já tratadas no financeiro por outra via. Proposta formalizada
  // não pode ser excluída (histórico comercial), então o caminho é arquivar.
  arquivarImportacao: protectedProcedure
    .input(z.object({ propostaId: z.number().int().positive(), arquivar: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const [prop] = await ctx.db.select({ id: proposta.id }).from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, empId))).limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      await ctx.db.execute(sql`
        UPDATE proposta SET fin_importacao_arquivada = ${input.arquivar ? 1 : 0}
        WHERE id = ${input.propostaId} AND empresa_id = ${empId}
      `)
      return { ok: true }
    }),

  // Retorna condições comerciais + parcelas de uma proposta
  condicoes: protectedProcedure
    .input(z.object({ propostaId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      // verifica que a proposta pertence à empresa
      const [prop] = await ctx.db.select().from(proposta)
        .where(and(eq(proposta.id, input.propostaId), eq(proposta.empresaId, empId))).limit(1)
      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })

      const condicoes = await ctx.db.select().from(condicaoComercial)
        .where(eq(condicaoComercial.propostaId, input.propostaId))
        .orderBy(asc(condicaoComercial.id))

      const result = []
      for (const c of condicoes) {
        const parcelas = await ctx.db.select().from(parcelaPagamento)
          .where(eq(parcelaPagamento.condicaoId, c.id))
          .orderBy(asc(parcelaPagamento.numeroParcela))
        result.push({ ...c, parcelas })
      }
      return result
    }),

  // Importa proposta aceita como título a receber no financeiro
  importar: protectedProcedure
    .input(z.object({
      propostaId:    z.number().int().positive(),
      condicaoId:    z.number().int().positive(),
      planoContasId: z.number().int().positive().optional(),
      centroCustoId: z.number().int().optional(),
      contaId:       z.number().int().optional(),
      observacoes:   z.string().optional(),
      // Financiamento: kit pago diretamente ao distribuidor pelo banco
      isFinanciamento:    z.boolean().optional(),
      valorKit:           z.number().positive().optional(),
      fornecedorId:       z.number().int().positive().nullish(),
      planoContasCustoId: z.number().int().positive().nullish(), // custo do kit no plano de contas
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // 1. Verifica proposta via raw SQL para evitar problema de mapeamento Drizzle com boolean
      const propResult = await ctx.db.execute(sql`
        SELECT id, numero, tipo_proposta AS tipoProposta, titulo_servico AS tituloServico,
               data_emissao AS dataEmissao, status, cliente_id AS clienteId, empresa_id AS empresaId,
               contrato_formalizado AS contratoFormalizado
        FROM proposta
        WHERE id = ${input.propostaId} AND empresa_id = ${empId}
        LIMIT 1
      `) as any
      const propRows: any[] = Array.isArray(propResult) && Array.isArray(propResult[0])
        ? propResult[0]
        : Array.isArray(propResult) ? propResult : []
      const prop = propRows[0]

      if (!prop) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposta não encontrada' })
      if (prop.status !== 'aceita') throw new TRPCError({ code: 'BAD_REQUEST', message: 'Apenas propostas aceitas podem ser importadas' })
      if (Number(prop.contratoFormalizado) !== 1) throw new TRPCError({ code: 'BAD_REQUEST', message: 'O contrato precisa ser formalizado antes de importar para o financeiro' })

      // 2. Verifica duplicata
      const [dup] = await ctx.db.select({ id: finTitulo.id }).from(finTitulo)
        .where(and(eq(finTitulo.propostaId, input.propostaId), eq(finTitulo.empresaId, empId)))
        .limit(1)
      if (dup) throw new TRPCError({ code: 'CONFLICT', message: 'Esta proposta já foi importada para o financeiro' })

      // 3. Busca cliente
      const [cli] = await ctx.db.select().from(cliente)
        .where(eq(cliente.id, prop.clienteId)).limit(1)
      if (!cli) throw new TRPCError({ code: 'NOT_FOUND', message: 'Cliente não encontrado' })

      // 4. Busca ou cria finPessoa vinculada a este cliente (cadastro único)
      let pessoaId: number | null = null

      // 4a. Já existe uma finPessoa linkada a este cliente?
      const [pessoaLinkada] = await ctx.db.select({ id: finPessoa.id }).from(finPessoa)
        .where(and(eq(finPessoa.empresaId, empId), eq(finPessoa.clienteId, cli.id)))
        .limit(1)
      if (pessoaLinkada) pessoaId = pessoaLinkada.id

      // 4b. Legado: existe uma finPessoa com o mesmo CPF/CNPJ ainda não linkada? Liga agora.
      if (!pessoaId && cli.cpfCnpj) {
        const [pessoaOrfa] = await ctx.db.select({ id: finPessoa.id }).from(finPessoa)
          .where(and(eq(finPessoa.empresaId, empId), eq(finPessoa.cpfCnpj, cli.cpfCnpj), isNull(finPessoa.clienteId)))
          .limit(1)
        if (pessoaOrfa) {
          pessoaId = pessoaOrfa.id
          await ctx.db.update(finPessoa).set({ clienteId: cli.id }).where(eq(finPessoa.id, pessoaOrfa.id))
        }
      }

      // 4c. Nenhuma encontrada — cria nova finPessoa já linkada ao cliente
      if (!pessoaId) {
        const ins = await ctx.db.insert(finPessoa).values({
          empresaId:   empId,
          nome:        cli.nome,
          cpfCnpj:     cli.cpfCnpj ?? null,
          email:       cli.email ?? null,
          telefone:    cli.telefone ?? null,
          tipoPessoa:  cli.cpfCnpj && cli.cpfCnpj.replace(/\D/g, '').length <= 11 ? 'FISICA' : 'JURIDICA',
          isCliente:    1,
          isFornecedor: 0,
          clienteId:   cli.id,
        })
        pessoaId = Number((ins as any).insertId ?? (ins[0] as any)?.insertId ?? 0)
      }

      // 5. Busca parcelas da condição escolhida
      const [cond] = await ctx.db.select().from(condicaoComercial)
        .where(eq(condicaoComercial.id, input.condicaoId)).limit(1)
      if (!cond) throw new TRPCError({ code: 'NOT_FOUND', message: 'Condição comercial não encontrada' })

      const parcelas = await ctx.db.select().from(parcelaPagamento)
        .where(eq(parcelaPagamento.condicaoId, input.condicaoId))
        .orderBy(asc(parcelaPagamento.numeroParcela))

      // 6. Cria finTitulo
      const descricao = prop.tipoProposta === 'servico_geral'
        ? `${prop.tituloServico ?? 'Serviço'} — ${cli.nome} (${prop.numero})`
        : `Sistema Fotovoltaico — ${cli.nome} (${prop.numero})`

      const tituloIns = await ctx.db.insert(finTitulo).values({
        empresaId:     empId,
        tipo:          'RECEBER',
        descricao,
        documento:     prop.numero,
        pessoaId:      pessoaId || null,
        planoContasId: input.planoContasId ?? null,
        centroCustoId: input.centroCustoId ?? null,
        propostaId:    prop.id,
        valorOriginal: String(parcelas.reduce((s, p) => s + Number(p.valor), 0)),
        emissao:       prop.dataEmissao ?? hojeISO(),
        observacoes:   input.observacoes ?? null,
        ativo:         true,
      })
      const tituloId = Number((tituloIns as any).insertId ?? (tituloIns[0] as any)?.insertId ?? 0)

      // 7. Cria finParcelas
      const baseDate = prop.dataEmissao
        ? String(prop.dataEmissao).slice(0, 10)
        : hojeISO()

      for (const p of parcelas) {
        const venc = addDias(baseDate, Number(p.prazoDias ?? 0), p.tipoPrazo as 'corridos' | 'uteis')
        await ctx.db.insert(finParcela).values({
          tituloId,
          numero:     Number(p.numeroParcela),
          valor:      String(p.valor),
          vencimento: venc,
          status:     'ABERTA',
          contaId:    input.contaId ?? null,
        })
      }

      // 8. Se for financiamento: cria título PAGAR (kit → distribuidor) já liquidado
      //    O banco paga o distribuidor diretamente — não passa pelo caixa da Atom
      if (input.isFinanciamento && input.valorKit && input.valorKit > 0) {
        const dataBase = prop.dataEmissao
          ? String(prop.dataEmissao).slice(0, 10)
          : hojeISO()

        const kitIns = await ctx.db.insert(finTitulo).values({
          empresaId:     empId,
          tipo:          'PAGAR',
          descricao:     `Kit Fotovoltaico — financiamento direto ao distribuidor (${prop.numero})`,
          documento:     prop.numero,
          pessoaId:      input.fornecedorId ?? null,
          planoContasId: input.planoContasCustoId ?? null,
          centroCustoId: input.centroCustoId ?? null,
          propostaId:    prop.id,
          valorOriginal: input.valorKit.toFixed(2),
          emissao:       dataBase,
          observacoes:   'Pagamento realizado diretamente pelo banco financiador ao distribuidor. Não transita pela conta da Atom.',
          ativo:         true,
        })
        const kitTituloId = Number((kitIns as any).insertId ?? (kitIns[0] as any)?.insertId ?? 0)

        if (kitTituloId) {
          // Cria a parcela do kit já marcada como PAGA — o banco quitou na data do contrato
          await ctx.db.insert(finParcela).values({
            tituloId:       kitTituloId,
            numero:         1,
            valor:          input.valorKit.toFixed(2),
            vencimento:     dataBase,
            status:         'PAGA',
            contaId:        null, // não passou pela conta da Atom
            dataPagamento:  dataBase,
            valorPago:      input.valorKit.toFixed(2),
            formaPagamento: 'financiamento',
            juros:          '0.00',
            multa:          '0.00',
            desconto:       '0.00',
          })
        }
      }

      return { ok: true, tituloId, pessoaId }
    }),
})

// ─── DRE — Demonstrativo de Resultado do Exercício ───────────────────────────

const dreRouter = router({
  get: protectedProcedure
    .input(z.object({
      de:     z.string(),  // 'YYYY-MM-DD'
      ate:    z.string(),  // 'YYYY-MM-DD'
      regime: z.enum(['CAIXA', 'COMPETENCIA']).default('CAIXA'),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // ── Agregação por conta do plano de contas ─────────────────────────────
      // Regime caixa: usa dataPagamento + status=PAGA
      // Regime competência: usa vencimento + status PAGA ou ABERTA
      //
      // IMPORTANTE — lançado em 2026-08-01 após achado de auditoria: uma conta do
      // plano de contas pode ter parcelas tanto PAGAR quanto RECEBER (ex.: uma
      // despesa com estorno/devolução vira um título RECEBER na mesma conta; contas
      // FINANCEIRO como "Investimentos" têm aplicação=PAGAR e resgate=RECEBER). Somar
      // tudo com o mesmo sinal, como o código fazia antes, inflava artificialmente o
      // resultado — um estorno de despesa contava como MAIS despesa em vez de menos,
      // e um lançamento PAGAR dentro de FINANCEIRO (ex.: tarifa bancária, pagamento
      // de empréstimo) somava como se fosse entrada de caixa. Por isso agora
      // separamos RECEBER e PAGAR por conta e líquidamos em código (ver abaixo).
      const rows = await ctx.db.execute(sql`
        SELECT
          pc.tipo          AS tipo,
          pc.id            AS conta_id,
          pc.codigo        AS conta_codigo,
          pc.nome          AS conta_nome,
          t.tipo           AS titulo_tipo,
          SUM(
            CASE WHEN ${sql.raw(`'${input.regime}'`)} = 'CAIXA'
              THEN COALESCE(p.valor_pago, p.valor)
              ELSE p.valor
            END
          )                AS total,
          COUNT(*)         AS qtd
        FROM fin_parcela p
        INNER JOIN fin_titulo t    ON t.id = p.titulo_id
        INNER JOIN fin_plano_contas pc ON pc.id = t.plano_contas_id
        WHERE
          t.empresa_id = ${empId}
          AND t.ativo = 1
          AND pc.ativo = 1
          AND (
            CASE WHEN ${sql.raw(`'${input.regime}'`)} = 'CAIXA'
              THEN p.status = 'PAGA'
                AND p.data_pagamento BETWEEN ${input.de} AND ${input.ate}
              ELSE p.status IN ('PAGA','ABERTA')
                AND p.vencimento BETWEEN ${input.de} AND ${input.ate}
            END
          )
        GROUP BY pc.tipo, pc.id, pc.codigo, pc.nome, t.tipo
        ORDER BY pc.tipo, pc.codigo
      `) as any[]

      // ── Evolução mensal (mesmo período, agrupado por mês) ──────────────────
      // Inclui FINANCEIRO (antes ficava de fora) para o "Resultado" do gráfico
      // bater com o Lucro Líquido/Prejuízo dos cards — mesma lógica de netting.
      const mesesRaw = await ctx.db.execute(sql`
        SELECT
          pc.tipo AS tipo,
          t.tipo  AS titulo_tipo,
          DATE_FORMAT(
            CASE WHEN ${sql.raw(`'${input.regime}'`)} = 'CAIXA'
              THEN p.data_pagamento
              ELSE p.vencimento
            END, '%Y-%m'
          ) AS mes,
          SUM(
            CASE WHEN ${sql.raw(`'${input.regime}'`)} = 'CAIXA'
              THEN COALESCE(p.valor_pago, p.valor)
              ELSE p.valor
            END
          ) AS total
        FROM fin_parcela p
        INNER JOIN fin_titulo t    ON t.id = p.titulo_id
        INNER JOIN fin_plano_contas pc ON pc.id = t.plano_contas_id
        WHERE
          t.empresa_id = ${empId}
          AND t.ativo = 1
          AND pc.ativo = 1
          AND pc.tipo IN ('RECEITA','DESPESA','FINANCEIRO')
          AND (
            CASE WHEN ${sql.raw(`'${input.regime}'`)} = 'CAIXA'
              THEN p.status = 'PAGA'
                AND p.data_pagamento BETWEEN ${input.de} AND ${input.ate}
              ELSE p.status IN ('PAGA','ABERTA')
                AND p.vencimento BETWEEN ${input.de} AND ${input.ate}
            END
          )
        GROUP BY pc.tipo, t.tipo, mes
        ORDER BY mes
      `) as any[]

      // ── Monta estrutura de resposta ────────────────────────────────────────
      // mysql2 retorna [rows, fields] — extrai só as linhas (ver propostaFinRouter.listar)
      const data: any[] = Array.isArray(rows) && Array.isArray(rows[0])
        ? rows[0]
        : Array.isArray(rows) ? rows : (rows as any).rows ?? []
      const meses: any[] = Array.isArray(mesesRaw) && Array.isArray(mesesRaw[0])
        ? mesesRaw[0]
        : Array.isArray(mesesRaw) ? mesesRaw : (mesesRaw as any).rows ?? []

      type Conta = { id: number; codigo: string; nome: string; total: number; qtd: number }

      // Agrupa por conta primeiro (uma conta pode ter linhas PAGAR e RECEBER
      // separadas vindas do GROUP BY), depois líquida conforme a natureza da conta:
      //   RECEITA/DESPESA: líquido na direção esperada (RECEBER−PAGAR / PAGAR−RECEBER),
      //     mantendo magnitude positiva — um estorno reduz a despesa, não vira receita
      //   FINANCEIRO: líquido assinado (RECEBER−PAGAR) — pode dar resultado negativo
      //     (ex.: tarifas e pagamento de empréstimo pesando mais que juros recebidos)
      const porConta = new Map<string, { tipo: string; id: number; codigo: string; nome: string; receber: number; pagar: number; qtd: number }>()
      for (const r of data) {
        const key = `${r.tipo}:${r.conta_id}`
        if (!porConta.has(key)) {
          porConta.set(key, {
            tipo: String(r.tipo), id: Number(r.conta_id),
            codigo: String(r.conta_codigo ?? ''), nome: String(r.conta_nome ?? ''),
            receber: 0, pagar: 0, qtd: 0,
          })
        }
        const acc = porConta.get(key)!
        const valor = Number(r.total ?? 0)
        if (r.titulo_tipo === 'RECEBER') acc.receber += valor
        else acc.pagar += valor
        acc.qtd += Number(r.qtd ?? 0)
      }

      const receitas:   Conta[] = []
      const despesas:   Conta[] = []
      const financeiro: Conta[] = []
      for (const c of porConta.values()) {
        if (c.tipo === 'RECEITA') {
          receitas.push({ id: c.id, codigo: c.codigo, nome: c.nome, qtd: c.qtd, total: c.receber - c.pagar })
        } else if (c.tipo === 'DESPESA') {
          despesas.push({ id: c.id, codigo: c.codigo, nome: c.nome, qtd: c.qtd, total: c.pagar - c.receber })
        } else if (c.tipo === 'FINANCEIRO') {
          financeiro.push({ id: c.id, codigo: c.codigo, nome: c.nome, qtd: c.qtd, total: c.receber - c.pagar })
        }
      }

      const totalReceitas   = receitas.reduce((s, c) => s + c.total, 0)
      const totalDespesas   = despesas.reduce((s, c) => s + c.total, 0)
      const totalFinanceiro = financeiro.reduce((s, c) => s + c.total, 0)
      const resultado       = totalReceitas - totalDespesas + totalFinanceiro
      const margem          = totalReceitas > 0 ? (resultado / totalReceitas) * 100 : 0

      // Consolidar meses: { mes, receitas, despesas, resultado } — mesma lógica de
      // netting, e o "resultado" já inclui FINANCEIRO para bater com os cards acima
      const mesMap: Record<string, { mes: string; receitas: number; despesas: number; financeiro: number }> = {}
      for (const m of meses) {
        const k = String(m.mes)
        if (!mesMap[k]) mesMap[k] = { mes: k, receitas: 0, despesas: 0, financeiro: 0 }
        const valor = Number(m.total ?? 0)
        const sinalReceber = m.titulo_tipo === 'RECEBER' ? 1 : -1
        if (m.tipo === 'RECEITA')    mesMap[k].receitas   += valor * sinalReceber
        else if (m.tipo === 'DESPESA')   mesMap[k].despesas   += valor * -sinalReceber
        else if (m.tipo === 'FINANCEIRO') mesMap[k].financeiro += valor * sinalReceber
      }
      const evolucao = Object.values(mesMap)
        .sort((a, b) => a.mes.localeCompare(b.mes))
        .map(m => ({ mes: m.mes, receitas: m.receitas, despesas: m.despesas, resultado: m.receitas - m.despesas + m.financeiro }))

      return {
        receitas:   { total: totalReceitas,   contas: receitas },
        despesas:   { total: totalDespesas,   contas: despesas },
        financeiro: { total: totalFinanceiro, contas: financeiro },
        resultado,
        margem,
        evolucao,
      }
    }),
})

// ─── GRÁFICOS ────────────────────────────────────────────────────────────────

const graficosRouter = router({
  // G1 + G2 — Evolução mensal (receitas, despesas, resultado, saldo acumulado)
  evolucao: protectedProcedure
    .input(z.object({ meses: z.number().min(3).max(24).default(12) }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const dataIni = new Date()
      dataIni.setMonth(dataIni.getMonth() - input.meses + 1)
      dataIni.setDate(1)
      const iniStr = dataIni.toISOString().slice(0, 10)

      // Parcelas pagas no período: receitas e despesas por mês
      const rows = await ctx.db
        .select({
          mes:       sql<string>`DATE_FORMAT(${finParcela.dataPagamento}, '%Y-%m')`,
          tipo:      finTitulo.tipo,
          total:     sql<string>`SUM(${finParcela.valorPago})`,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finParcela.status, 'PAGA'),
          gte(finParcela.dataPagamento, iniStr as any),
        ))
        .groupBy(sql`DATE_FORMAT(${finParcela.dataPagamento}, '%Y-%m')`, finTitulo.tipo)
        .orderBy(sql`DATE_FORMAT(${finParcela.dataPagamento}, '%Y-%m')`)

      // Monta mapa por mês
      const map: Record<string, { mes: string; receitas: number; despesas: number }> = {}
      for (const r of rows) {
        const k = r.mes
        if (!map[k]) map[k] = { mes: k, receitas: 0, despesas: 0 }
        if (r.tipo === 'RECEBER') map[k].receitas += Number(r.total ?? 0)
        if (r.tipo === 'PAGAR')   map[k].despesas += Number(r.total ?? 0)
      }

      // Saldo inicial das contas
      const contas = await ctx.db
        .select({ saldoInicial: finContaBancaria.saldoInicial })
        .from(finContaBancaria)
        .where(and(eq(finContaBancaria.empresaId, empId), eq(finContaBancaria.ativo, true)))
      const saldoBase = contas.reduce((s, c) => s + Number(c.saldoInicial ?? 0), 0)

      const evolucao = Object.values(map).sort((a, b) => a.mes.localeCompare(b.mes))
      let saldoAcumulado = saldoBase
      // Subtrai os movimentos antes do período para partir do saldo real
      const anterior = await ctx.db
        .select({ tipo: finTitulo.tipo, total: sql<string>`SUM(${finParcela.valorPago})` })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finParcela.status, 'PAGA'),
          lt(finParcela.dataPagamento, iniStr as any),
        ))
        .groupBy(finTitulo.tipo)
      for (const a of anterior) {
        if (a.tipo === 'RECEBER') saldoAcumulado += Number(a.total ?? 0)
        if (a.tipo === 'PAGAR')   saldoAcumulado -= Number(a.total ?? 0)
      }

      return evolucao.map(e => {
        saldoAcumulado += e.receitas - e.despesas
        return { ...e, resultado: e.receitas - e.despesas, saldo: saldoAcumulado }
      })
    }),

  // G3 — Distribuição de despesas por Plano de Contas
  distribuicaoDespesas: protectedProcedure
    .input(z.object({ dataIni: z.string().nullish(), dataFim: z.string().nullish() }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const hoje = hojeISO()
      const ini = input.dataIni ?? new Date(new Date().getFullYear(), 0, 1).toISOString().slice(0, 10)
      const fim = input.dataFim ?? hoje

      const rows = await ctx.db
        .select({
          planoId:   finTitulo.planoContasId,
          planoNome: finPlanoContas.nome,
          total:     sql<string>`SUM(${finParcela.valorPago})`,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPlanoContas, eq(finTitulo.planoContasId, finPlanoContas.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finTitulo.tipo, 'PAGAR'),
          eq(finParcela.status, 'PAGA'),
          gte(finParcela.dataPagamento, ini as any),
          lte(finParcela.dataPagamento, fim as any),
        ))
        .groupBy(finTitulo.planoContasId, finPlanoContas.nome)
        .orderBy(desc(sql`SUM(${finParcela.valorPago})`))
        .limit(10)

      return rows.map(r => ({
        nome:  r.planoNome ?? 'Sem categoria',
        total: Number(r.total ?? 0),
      }))
    }),

  // G4 — Status das contas (pago / em aberto / vencido)
  statusContas: protectedProcedure
    .input(z.object({ tipo: z.enum(['PAGAR', 'RECEBER', 'AMBOS']).default('AMBOS') }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const hoje = hojeISO()

      const conds: any[] = [eq(finTitulo.empresaId, empId), eq(finTitulo.ativo, true), ne(finParcela.status, 'CANCELADA')]
      if (input.tipo !== 'AMBOS') conds.push(eq(finTitulo.tipo, input.tipo))

      const rows = await ctx.db
        .select({ status: finParcela.status, vencimento: finParcela.vencimento, valor: finParcela.valor, valorPago: finParcela.valorPago })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(...conds))

      let pago = 0, aberto = 0, vencido = 0
      for (const r of rows) {
        const v = String(r.vencimento).slice(0, 10)
        if (r.status === 'PAGA')      pago    += Number(r.valorPago ?? r.valor)
        else if (v >= hoje)           aberto  += Number(r.valor)
        else                          vencido += Number(r.valor)
      }
      return [
        { name: 'Pago',     value: pago,    fill: '#10B981' },
        { name: 'Em Aberto',value: aberto,  fill: '#60A5FA' },
        { name: 'Vencido',  value: vencido, fill: '#F87171' },
      ]
    }),
})

// ─── RELATÓRIOS ───────────────────────────────────────────────────────────────

const relatoriosRouter = router({
  // Aging — contas em faixas de vencimento
  aging: protectedProcedure
    .input(z.object({
      tipo:    z.enum(['PAGAR', 'RECEBER', 'AMBOS']).default('AMBOS'),
      dataBase: z.string().optional(),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const hoje = input.dataBase ?? hojeISO()

      const conds: any[] = [eq(finTitulo.empresaId, empId), eq(finTitulo.ativo, true), eq(finParcela.status, 'ABERTA')]
      if (input.tipo !== 'AMBOS') conds.push(eq(finTitulo.tipo, input.tipo))

      const rows = await ctx.db
        .select({
          parcelaId:  finParcela.id,
          vencimento: finParcela.vencimento,
          valor:      finParcela.valor,
          tipo:       finTitulo.tipo,
          descricao:  finTitulo.descricao,
          pessoaNome: finPessoa.nome,
          tituloId:   finTitulo.id,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(...conds))
        .orderBy(asc(finParcela.vencimento))

      const faixas = { a30: 0, a60: 0, a90: 0, acima90: 0, aVencer: 0 }
      const detalhes = rows.map(r => {
        const venc = String(r.vencimento).slice(0, 10)
        const diff = Math.floor((new Date(hoje).getTime() - new Date(venc).getTime()) / 86400000)
        let faixa: string
        if (diff < 0)       { faixa = 'A Vencer';   faixas.aVencer  += Number(r.valor) }
        else if (diff <= 30){ faixa = '0–30 dias';   faixas.a30      += Number(r.valor) }
        else if (diff <= 60){ faixa = '31–60 dias';  faixas.a60      += Number(r.valor) }
        else if (diff <= 90){ faixa = '61–90 dias';  faixas.a90      += Number(r.valor) }
        else                { faixa = '+90 dias';    faixas.acima90  += Number(r.valor) }
        return {
          parcelaId:  r.parcelaId,
          tituloId:   r.tituloId,
          descricao:  r.descricao,
          pessoaNome: r.pessoaNome,
          vencimento: venc,
          valor:      Number(r.valor),
          diasAtraso: diff,
          faixa,
          tipo:       r.tipo,
        }
      })
      return { faixas, detalhes }
    }),

  // Extrato bancário por conta
  extratoBancario: protectedProcedure
    .input(z.object({
      contaId: z.number().optional(),
      dataIni: z.string(),
      dataFim: z.string(),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Contas disponíveis
      const contas = await ctx.db.select().from(finContaBancaria)
        .where(and(eq(finContaBancaria.empresaId, empId), eq(finContaBancaria.ativo, true)))
        .orderBy(asc(finContaBancaria.nome))

      const contaAlvo = input.contaId ?? contas[0]?.id
      if (!contaAlvo) return { conta: null, movimentos: [], saldoInicial: 0, saldoFinal: 0, totalEntradas: 0, totalSaidas: 0 }

      const conta = contas.find(c => c.id === contaAlvo)

      // Movimentos: parcelas pagas nesta conta
      const parcelas = await ctx.db
        .select({
          data:       finParcela.dataPagamento,
          descricao:  finTitulo.descricao,
          tipo:       finTitulo.tipo,
          valor:      finParcela.valorPago,
          forma:      finParcela.formaPagamento,
          pessoaNome: finPessoa.nome,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finParcela.contaId, contaAlvo),
          eq(finParcela.status, 'PAGA'),
          gte(finParcela.dataPagamento, input.dataIni as any),
          lte(finParcela.dataPagamento, input.dataFim as any),
        ))
        .orderBy(asc(finParcela.dataPagamento))

      // Transferências envolvendo esta conta no período
      const transfs = await ctx.db
        .select({
          data:          finTransferencia.data,
          descricao:     finTransferencia.descricao,
          valor:         finTransferencia.valor,
          contaOrigemId: finTransferencia.contaOrigemId,
        })
        .from(finTransferencia)
        .where(and(
          eq(finTransferencia.empresaId, empId),
          or(eq(finTransferencia.contaOrigemId, contaAlvo), eq(finTransferencia.contaDestinoId, contaAlvo)),
          gte(finTransferencia.data, input.dataIni as any),
          lte(finTransferencia.data, input.dataFim as any),
        ))
        .orderBy(asc(finTransferencia.data))

      const movimentos: any[] = [
        ...parcelas.map(p => ({
          data:      String(p.data).slice(0, 10),
          descricao: p.descricao,
          pessoaNome: p.pessoaNome,
          forma:     p.forma,
          entrada:   p.tipo === 'RECEBER' ? Number(p.valor) : 0,
          saida:     p.tipo === 'PAGAR'   ? Number(p.valor) : 0,
          origem:    'lancamento',
        })),
        ...transfs.map(t => ({
          data:      String(t.data).slice(0, 10),
          descricao: t.descricao ?? 'Transferência interna',
          pessoaNome: null,
          forma:     'transferencia',
          entrada:   t.contaOrigemId !== contaAlvo ? Number(t.valor) : 0,
          saida:     t.contaOrigemId === contaAlvo ? Number(t.valor) : 0,
          origem:    'transferencia',
        })),
      ].sort((a, b) => a.data.localeCompare(b.data))

      const totalEntradas = movimentos.reduce((s, m) => s + m.entrada, 0)
      const totalSaidas   = movimentos.reduce((s, m) => s + m.saida,   0)

      return {
        conta:         { id: conta?.id, nome: conta?.nome, tipo: conta?.tipo },
        movimentos,
        saldoInicial:  Number(conta?.saldoInicial ?? 0),
        saldoFinal:    Number(conta?.saldoInicial ?? 0) + totalEntradas - totalSaidas,
        totalEntradas,
        totalSaidas,
        contas: contas.map(c => ({ id: c.id, nome: c.nome })),
      }
    }),

  // Por centro de custo
  porCentroCusto: protectedProcedure
    .input(z.object({ dataIni: z.string(), dataFim: z.string() }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const rows = await ctx.db
        .select({
          centroId:   finTitulo.centroCustoId,
          centroNome: finCentroCusto.nome,
          centroCod:  finCentroCusto.codigo,
          tipo:       finTitulo.tipo,
          total:      sql<string>`SUM(${finParcela.valorPago})`,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finCentroCusto, eq(finTitulo.centroCustoId, finCentroCusto.id))
        .where(and(
          eq(finTitulo.empresaId, empId),
          eq(finParcela.status, 'PAGA'),
          gte(finParcela.dataPagamento, input.dataIni as any),
          lte(finParcela.dataPagamento, input.dataFim as any),
        ))
        .groupBy(finTitulo.centroCustoId, finCentroCusto.nome, finCentroCusto.codigo, finTitulo.tipo)
        .orderBy(asc(finCentroCusto.codigo))

      const map: Record<string, any> = {}
      for (const r of rows) {
        const k = String(r.centroId ?? 'sem')
        if (!map[k]) map[k] = { centroId: r.centroId, nome: r.centroNome ?? 'Sem centro', codigo: r.centroCod ?? '—', receitas: 0, despesas: 0 }
        if (r.tipo === 'RECEBER') map[k].receitas += Number(r.total ?? 0)
        if (r.tipo === 'PAGAR')   map[k].despesas += Number(r.total ?? 0)
      }
      return Object.values(map).map(c => ({ ...c, resultado: c.receitas - c.despesas }))
    }),

  // Por fornecedor / cliente
  porPessoa: protectedProcedure
    .input(z.object({
      tipo:    z.enum(['PAGAR', 'RECEBER', 'AMBOS']).default('AMBOS'),
      dataIni: z.string(),
      dataFim: z.string(),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const conds: any[] = [eq(finTitulo.empresaId, empId), eq(finParcela.status, 'PAGA'),
        gte(finParcela.dataPagamento, input.dataIni as any),
        lte(finParcela.dataPagamento, input.dataFim as any)]
      if (input.tipo !== 'AMBOS') conds.push(eq(finTitulo.tipo, input.tipo))

      const rows = await ctx.db
        .select({
          pessoaId:   finTitulo.pessoaId,
          pessoaNome: finPessoa.nome,
          tipo:       finTitulo.tipo,
          qtd:        sql<string>`COUNT(DISTINCT ${finTitulo.id})`,
          total:      sql<string>`SUM(${finParcela.valorPago})`,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(...conds))
        .groupBy(finTitulo.pessoaId, finPessoa.nome, finTitulo.tipo)
        .orderBy(desc(sql`SUM(${finParcela.valorPago})`))

      const map: Record<string, any> = {}
      for (const r of rows) {
        const k = String(r.pessoaId ?? 'sem')
        if (!map[k]) map[k] = { pessoaId: r.pessoaId, nome: r.pessoaNome ?? 'Sem vínculo', recebido: 0, pago: 0, qtdTitulos: 0 }
        map[k].qtdTitulos += Number(r.qtd ?? 0)
        if (r.tipo === 'RECEBER') map[k].recebido += Number(r.total ?? 0)
        if (r.tipo === 'PAGAR')   map[k].pago     += Number(r.total ?? 0)
      }
      return Object.values(map).sort((a, b) => (b.recebido + b.pago) - (a.recebido + a.pago))
    }),

  // Inadimplência — parcelas vencidas em aberto
  inadimplencia: protectedProcedure
    .input(z.object({
      tipo:      z.enum(['PAGAR', 'RECEBER', 'AMBOS']).default('RECEBER'),
      diasMin:   z.number().min(1).default(1),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const hoje = hojeISO()
      const limiteDias = new Date()
      limiteDias.setDate(limiteDias.getDate() - input.diasMin)
      const limiteStr = limiteDias.toISOString().slice(0, 10)

      const conds: any[] = [
        eq(finTitulo.empresaId, empId),
        eq(finTitulo.ativo, true),
        eq(finParcela.status, 'ABERTA'),
        lte(finParcela.vencimento, limiteStr as any),
      ]
      if (input.tipo !== 'AMBOS') conds.push(eq(finTitulo.tipo, input.tipo))

      const rows = await ctx.db
        .select({
          parcelaId:  finParcela.id,
          tituloId:   finTitulo.id,
          tipo:       finTitulo.tipo,
          descricao:  finTitulo.descricao,
          vencimento: finParcela.vencimento,
          valor:      finParcela.valor,
          pessoaNome: finPessoa.nome,
          pessoaId:   finTitulo.pessoaId,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .leftJoin(finPessoa, eq(finTitulo.pessoaId, finPessoa.id))
        .where(and(...conds))
        .orderBy(asc(finParcela.vencimento))

      const porPessoa: Record<string, any> = {}
      const detalhes = rows.map(r => {
        const venc = String(r.vencimento).slice(0, 10)
        const dias = Math.floor((new Date(hoje).getTime() - new Date(venc).getTime()) / 86400000)
        const k = String(r.pessoaId ?? 'sem')
        if (!porPessoa[k]) porPessoa[k] = { pessoaId: r.pessoaId, nome: r.pessoaNome ?? 'Sem vínculo', total: 0, qtd: 0 }
        porPessoa[k].total += Number(r.valor)
        porPessoa[k].qtd++
        return { parcelaId: r.parcelaId, tituloId: r.tituloId, descricao: r.descricao,
          pessoaNome: r.pessoaNome, vencimento: venc, valor: Number(r.valor), diasAtraso: dias, tipo: r.tipo }
      })

      const totalVencido = detalhes.reduce((s, d) => s + d.valor, 0)
      return {
        totalVencido,
        qtdParcelas: detalhes.length,
        porPessoa: Object.values(porPessoa).sort((a, b) => b.total - a.total),
        detalhes,
      }
    }),
})

// ─── EXTRATO IMPORT (atômico: pessoa + título + parcela + baixa) ──────────────
// Resolve o problema de race condition do frontend: em vez de duas chamadas
// separadas (criar pessoa, depois criar título), tudo ocorre em uma única
// transação no servidor — eliminando dependência de estado React entre chamadas.

const extratoRouter = router({
  // ── Verifica quais fingerprints já foram importados (cross-device) ──────────
  verificarImportados: protectedProcedure
    .input(z.object({ fingerprints: z.array(z.string()) }))
    .query(async ({ ctx, input }) => {
      if (input.fingerprints.length === 0) return { importados: [] }
      // Busca parcelas cujo título pertence à empresa e tem fingerprint na lista
      const rows = await ctx.db
        .select({ fp: finParcela.extratoFingerprint })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(
          and(
            eq(finTitulo.empresaId, ctx.usuario.empresaId),
            inArray(finParcela.extratoFingerprint, input.fingerprints)
          )
        )
      return { importados: rows.map(r => r.fp).filter(Boolean) as string[] }
    }),

  importar: protectedProcedure
    .input(z.object({
      // Transação do extrato
      tipo:       z.enum(['PAGAR', 'RECEBER']),
      descricao:  z.string().min(1),
      valor:      z.number().positive(),
      data:       z.string(),   // YYYY-MM-DD (emissão + vencimento)
      fingerprint: z.string().optional(),  // deduplicação cross-device
      // Pessoa — ou id de existente, ou dados de nova (mutuamente exclusivo)
      pessoaId:       z.number().positive().nullish(),
      pessoaNova: z.object({
        nome:         z.string().min(1),
        tipoPessoa:   z.enum(['FISICA', 'JURIDICA']),
        isCliente:    z.boolean(),
        isFornecedor: z.boolean(),
        cpfCnpj:      z.string().nullish(),
      }).nullish(),
      // Classificação
      planoContasId: z.number().nullish(),
      centroCustoId: z.number().nullish(),
      // Conta + pagamento (obrigatórios se salvarComo = 'PAGA')
      salvarComo:     z.enum(['ABERTA', 'PAGA']),
      contaId:        z.number().nullish(),
      formaPagamento: z.string().nullish(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // 1. Criar pessoa nova se fornecida
      let pessoaIdFinal: number | null = input.pessoaId ?? null

      if (!pessoaIdFinal && input.pessoaNova) {
        const p = input.pessoaNova
        const [resPessoa] = await ctx.db.insert(finPessoa).values({
          empresaId:    empId,
          tipoPessoa:   p.tipoPessoa,
          nome:         p.nome,
          cpfCnpj:      p.cpfCnpj ?? null,
          isCliente:    p.isCliente ? 1 : 0,
          isFornecedor: p.isFornecedor ? 1 : 0,
          fantasia:     null, email: null, telefone: null,
          cep: null, logradouro: null, numero: null, complemento: null,
          bairro: null, cidade: null, estado: null,
          regime: null, observacoes: null,
          banco: null, tipoPix: null, chavePix: null, tipoPagamento: null,
        })
        const novoPessoaId = (resPessoa as any).insertId as number
        if (!novoPessoaId || novoPessoaId <= 0) {
          throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Erro ao criar cadastro da pessoa' })
        }
        pessoaIdFinal = novoPessoaId
      }

      // 2. Criar título
      const [resTitulo] = await ctx.db.insert(finTitulo).values({
        empresaId:     empId,
        tipo:          input.tipo,
        descricao:     input.descricao,
        pessoaId:      pessoaIdFinal,
        planoContasId: input.planoContasId ?? null,
        centroCustoId: input.centroCustoId ?? null,
        valorOriginal: input.valor.toFixed(2),
        emissao:       input.data as any,
        documento:     null,
        propostaId:    null,
        observacoes:   null,
        ativo:         1 as any,
      })
      const tituloId = (resTitulo as any).insertId as number
      if (!tituloId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Erro ao criar lançamento' })

      // 3. Criar parcela (com fingerprint para deduplicação cross-device)
      const [resParcela] = await ctx.db.insert(finParcela).values({
        tituloId,
        numero:             1,
        valor:              input.valor.toFixed(2),
        vencimento:         input.data as any,
        status:             'ABERTA',
        extratoFingerprint: input.fingerprint ?? null,
      })
      const parcelaId = (resParcela as any).insertId as number

      // 4. Baixar se já liquidado
      if (input.salvarComo === 'PAGA' && input.contaId && parcelaId) {
        await ctx.db.update(finParcela).set({
          status:         'PAGA',
          contaId:        input.contaId,
          dataPagamento:  input.data as any,
          valorPago:      input.valor.toFixed(2),
          formaPagamento: input.formaPagamento ?? null,
          juros:          '0.00',
          multa:          '0.00',
          desconto:       '0.00',
        }).where(eq(finParcela.id, parcelaId))
      }

      await registrarAuditoria(ctx.db, ctx, {
        acao: 'CREATE', entidade: 'fin_titulo', entidadeId: tituloId,
        dadosDepois: {
          origem: 'extrato_importacao_manual', tipo: input.tipo, descricao: input.descricao,
          valor: input.valor, data: input.data, fingerprint: input.fingerprint ?? null,
          salvarComo: input.salvarComo,
        },
      })

      return { ok: true, tituloId, pessoaId: pessoaIdFinal }
    }),

  // ── Importação em lote (OFX conciliação automática) ─────────────────────────
  // Cria múltiplos lançamentos de uma vez, ignorando FITIDs já importados.
  importarLote: protectedProcedure
    .input(z.object({
      contaId:  z.number().optional(),
      itens: z.array(z.object({
        tipo:          z.enum(['PAGAR', 'RECEBER']),
        descricao:     z.string().min(1),
        valor:         z.number().positive(),
        data:          z.string(),
        fingerprint:   z.string(),        // FITID do OFX — deduplicação 100%
        planoContasId: z.number().nullish(),
        salvarComo:    z.enum(['ABERTA', 'PAGA']).default('PAGA'),
        formaPagamento: z.string().optional(),
      })),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // 1. Descobre quais fingerprints já existem (evita duplicar)
      const fps = input.itens.map(i => i.fingerprint)
      const existentes = await ctx.db
        .select({ fp: finParcela.extratoFingerprint })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(
          and(
            eq(finTitulo.empresaId, empId),
            inArray(finParcela.extratoFingerprint, fps)
          )
        )
      const fpExistentes = new Set(existentes.map(r => r.fp).filter(Boolean))

      let criados = 0
      let ignorados = 0

      // 2. Cria cada item que não existe ainda
      for (const item of input.itens) {
        if (fpExistentes.has(item.fingerprint)) { ignorados++; continue }

        // Criar título
        const [resTitulo] = await ctx.db.insert(finTitulo).values({
          empresaId:     empId,
          tipo:          item.tipo,
          descricao:     item.descricao,
          pessoaId:      null,
          planoContasId: item.planoContasId ?? null,
          centroCustoId: null,
          valorOriginal: item.valor.toFixed(2),
          emissao:       item.data as any,
          documento:     null,
          propostaId:    null,
          observacoes:   'Importado via OFX',
          ativo:         1 as any,
        })
        const tituloId = (resTitulo as any).insertId as number
        if (!tituloId) continue

        // Criar parcela
        const [resParcela] = await ctx.db.insert(finParcela).values({
          tituloId,
          numero:             1,
          valor:              item.valor.toFixed(2),
          vencimento:         item.data as any,
          status:             'ABERTA',
          extratoFingerprint: item.fingerprint,
        })
        const parcelaId = (resParcela as any).insertId as number

        // Baixar se já liquidado
        if (item.salvarComo === 'PAGA' && input.contaId && parcelaId) {
          await ctx.db.update(finParcela).set({
            status:         'PAGA',
            contaId:        input.contaId,
            dataPagamento:  item.data as any,
            valorPago:      item.valor.toFixed(2),
            formaPagamento: item.formaPagamento ?? 'pix',
            juros:          '0.00',
            multa:          '0.00',
            desconto:       '0.00',
          }).where(eq(finParcela.id, parcelaId))
        }

        await registrarAuditoria(ctx.db, ctx, {
          acao: 'CREATE', entidade: 'fin_titulo', entidadeId: tituloId,
          dadosDepois: {
            origem: 'extrato_importacao_lote_ofx', tipo: item.tipo, descricao: item.descricao,
            valor: item.valor, data: item.data, fingerprint: item.fingerprint,
            salvarComo: item.salvarComo,
          },
        })

        criados++
      }

      return { ok: true, criados, ignorados, total: input.itens.length }
    }),

  // ── Verifica potenciais duplicatas contra lançamentos manuais já existentes ──
  // Busca por valor+data em AMBOS os tipos (PAGAR e RECEBER) — não exige mais que o
  // tipo bata exatamente. Extratos nem sempre trazem informação clara de entrada/saída,
  // e exigir tipo exato fazia o sistema "não achar" o lançamento manual correspondente
  // sempre que a classificação C/D do extrato divergia da do lançamento já cadastrado,
  // resultando em duplicidade. O front sinaliza quando o tipo encontrado diverge do
  // sugerido pelo extrato, para o usuário confirmar visualmente qual está certo.
  // Retorna: { fingerprint -> [{ parcelaId, tituloId, descricao, valor, vencimento, status, tipo }] }
  verificarPotenciais: protectedProcedure
    .input(z.object({
      itens: z.array(z.object({
        fingerprint: z.string(),
        valor:       z.number(),
        data:        z.string(), // YYYY-MM-DD
        tipo:        z.enum(['PAGAR', 'RECEBER']),
      })),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const resultado: Record<string, any[]> = {}

      for (const item of input.itens) {
        // Janela ampla: a data do extrato é a data do PAGAMENTO real, que pode
        // divergir bastante do vencimento cadastrado (pagamento antecipado, em
        // atraso, ou parcela com vencimento em outro mês). Comparar só contra o
        // vencimento com ±3 dias (janela antiga) deixava passar duplicatas reais
        // — o sistema simplesmente não achava o lançamento manual correspondente
        // e importava como novo. Agora casa por vencimento OU emissão, ±20 dias.
        const base  = new Date(item.data + 'T12:00:00Z')
        const dFrom = new Date(base); dFrom.setDate(dFrom.getDate() - 20)
        const dTo   = new Date(base); dTo.setDate(dTo.getDate() + 20)
        const dFromStr = dFrom.toISOString().slice(0, 10)
        const dToStr   = dTo.toISOString().slice(0, 10)

        const matches = await ctx.db
          .select({
            parcelaId:  finParcela.id,
            tituloId:   finTitulo.id,
            descricao:  finTitulo.descricao,
            valor:      finParcela.valor,
            vencimento: finParcela.vencimento,
            emissao:    finTitulo.emissao,
            status:     finParcela.status,
            tipo:       finTitulo.tipo,
          })
          .from(finParcela)
          .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
          .where(
            and(
              eq(finTitulo.empresaId, empId),
              isNull(finParcela.extratoFingerprint),           // apenas lançamentos manuais
              sql`ABS(CAST(${finParcela.valor} AS DECIMAL(10,2)) - ${item.valor}) < 0.02`,
              sql`(
                (${finParcela.vencimento} BETWEEN ${dFromStr} AND ${dToStr})
                OR (${finTitulo.emissao} BETWEEN ${dFromStr} AND ${dToStr})
              )`,
            )
          )
          .orderBy(sql`
            (${finTitulo.tipo} = ${item.tipo}) DESC,
            LEAST(ABS(DATEDIFF(${finParcela.vencimento}, ${item.data})), ABS(DATEDIFF(${finTitulo.emissao}, ${item.data})))
          `) // mesmo tipo primeiro, depois o mais próximo da data do extrato
          .limit(5)

        if (matches.length > 0) resultado[item.fingerprint] = matches
      }

      return resultado
    }),

  // ── Concilia transação do extrato com lançamento manual existente ─────────────
  // Marca a parcela manual como PAGA e vincula o fingerprint (deduplicação futura)
  conciliar: protectedProcedure
    .input(z.object({
      parcelaId:      z.number().int().positive(),
      fingerprint:    z.string(),
      contaId:        z.number().nullish(),
      dataPagamento:  z.string(),
      formaPagamento: z.string().nullish(),
      // Extrato e lançamento manual tinham tipos diferentes (PAGAR/RECEBER) e o
      // usuário confirmou explicitamente mesmo assim — registrado na auditoria
      // pra ficar rastreável depois, já que a busca de candidatos ignora tipo
      // de propósito (ver comentário em verificarPotenciais).
      tipoExtratoSugerido:      z.enum(['PAGAR', 'RECEBER']).nullish(),
      tipoDivergenteConfirmado: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      // Valida propriedade
      const [parcela] = await ctx.db
        .select({
          id: finParcela.id, valor: finParcela.valor, status: finParcela.status,
          extratoFingerprint: finParcela.extratoFingerprint, tituloId: finTitulo.id,
          tipo: finTitulo.tipo, descricao: finTitulo.descricao,
        })
        .from(finParcela)
        .innerJoin(finTitulo, eq(finParcela.tituloId, finTitulo.id))
        .where(and(eq(finParcela.id, input.parcelaId), eq(finTitulo.empresaId, empId)))
        .limit(1)

      if (!parcela) throw new TRPCError({ code: 'NOT_FOUND', message: 'Parcela não encontrada' })

      await ctx.db.update(finParcela).set({
        status:             'PAGA',
        extratoFingerprint: input.fingerprint,
        contaId:            input.contaId ?? null,
        dataPagamento:      input.dataPagamento as any,
        valorPago:          parcela.valor,
        formaPagamento:     input.formaPagamento ?? 'pix',
        juros:              '0.00',
        multa:              '0.00',
        desconto:           '0.00',
      }).where(eq(finParcela.id, input.parcelaId))

      await registrarAuditoria(ctx.db, ctx, {
        acao: 'BAIXA', entidade: 'fin_parcela', entidadeId: input.parcelaId,
        dadosAntes: { status: parcela.status, extratoFingerprint: parcela.extratoFingerprint },
        dadosDepois: {
          origem: 'extrato_conciliacao', status: 'PAGA', fingerprint: input.fingerprint,
          tituloId: parcela.tituloId, tituloTipo: parcela.tipo, tituloDescricao: parcela.descricao,
          tipoExtratoSugerido: input.tipoExtratoSugerido ?? null,
          tipoDivergenteConfirmado: Boolean(input.tipoDivergenteConfirmado),
        },
      })

      return { ok: true }
    }),
})

// ─── ALERTAS (OS concluída → recebimentos pendentes) ─────────────────────────

const alertaRouter = router({

  // Conta alertas não lidos (para badge na sidebar)
  count: protectedProcedure.query(async ({ ctx }) => {
    const empId = ctx.usuario.empresaId
    const rows = await ctx.db.execute(
      sql`SELECT COUNT(*) AS total FROM fin_alerta WHERE empresa_id = ${empId} AND lido = 0`
    ) as any
    // mysql2 retorna [rows, fields] — extrai só as linhas (ver propostaFinRouter.listar)
    const data: any[] = Array.isArray(rows) && Array.isArray(rows[0])
      ? rows[0]
      : Array.isArray(rows) ? rows : (rows as any).rows ?? []
    return { total: Number(data[0]?.total ?? 0) }
  }),

  // Lista alertas (não lidos primeiro, depois lidos)
  list: protectedProcedure
    .input(z.object({ apenasNaoLidos: z.boolean().default(false) }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const rows = input.apenasNaoLidos
        ? await ctx.db.execute(
            sql`SELECT id, tipo, titulo, descricao, proposta_id AS propostaId,
                       os_id AS osId, os_numero AS osNumero, cliente_nome AS clienteNome,
                       valor_pendente AS valorPendente, lido, created_at AS createdAt
                FROM fin_alerta
                WHERE empresa_id = ${empId} AND lido = 0
                ORDER BY created_at DESC LIMIT 50`
          )
        : await ctx.db.execute(
            sql`SELECT id, tipo, titulo, descricao, proposta_id AS propostaId,
                       os_id AS osId, os_numero AS osNumero, cliente_nome AS clienteNome,
                       valor_pendente AS valorPendente, lido, created_at AS createdAt
                FROM fin_alerta
                WHERE empresa_id = ${empId}
                ORDER BY lido ASC, created_at DESC LIMIT 50`
          )
      // mysql2 retorna [rows, fields] — extrai só as linhas (ver propostaFinRouter.listar)
      const data: any[] = Array.isArray(rows) && Array.isArray((rows as any)[0])
        ? (rows as any)[0]
        : Array.isArray(rows) ? rows : (rows as any).rows ?? []
      return data
    }),

  // Marca alerta como lido/resolvido
  marcarLido: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      await ctx.db.execute(
        sql`UPDATE fin_alerta SET lido = 1 WHERE id = ${input.id} AND empresa_id = ${empId}`
      )
      return { ok: true }
    }),

  // Marca todos como lidos
  marcarTodosLidos: protectedProcedure.mutation(async ({ ctx }) => {
    const empId = ctx.usuario.empresaId
    await ctx.db.execute(
      sql`UPDATE fin_alerta SET lido = 1 WHERE empresa_id = ${empId} AND lido = 0`
    )
    return { ok: true }
  }),
})

// ─── FECHAMENTO DE PERÍODO ─────────────────────────────────────────────────────

const periodoRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const empId = ctx.usuario.empresaId
    return ctx.db
      .select()
      .from(finPeriodoFechado)
      .where(eq(finPeriodoFechado.empresaId, empId))
      .orderBy(desc(finPeriodoFechado.ano), desc(finPeriodoFechado.mes))
  }),

  fechar: protectedProcedure
    .input(z.object({ ano: z.number().int(), mes: z.number().int().min(1).max(12) }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const [jaFechado] = await ctx.db
        .select({ id: finPeriodoFechado.id })
        .from(finPeriodoFechado)
        .where(and(
          eq(finPeriodoFechado.empresaId, empId),
          eq(finPeriodoFechado.ano, input.ano),
          eq(finPeriodoFechado.mes, input.mes),
        ))
        .limit(1)
      if (jaFechado) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Este período já está fechado' })

      await ctx.db.insert(finPeriodoFechado).values({
        empresaId:      empId,
        ano:            input.ano,
        mes:            input.mes,
        fechadoPor:     ctx.usuario.id,
        fechadoPorNome: ctx.usuario.nome,
      })
      await registrarAuditoria(ctx.db, ctx, {
        acao: 'CREATE', entidade: 'fin_periodo_fechado', entidadeId: 0,
        dadosDepois: { ano: input.ano, mes: input.mes },
      })
      return { ok: true }
    }),

  // Reabrir um período exige senha de admin — reativa a possibilidade de editar o histórico
  reabrir: protectedProcedure
    .input(z.object({ ano: z.number().int(), mes: z.number().int().min(1).max(12), senhaAdmin: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId

      const senhaHash = createHash('sha256').update(input.senhaAdmin + 'atomtech_salt').digest('hex')
      const [admin] = await ctx.db
        .select({ id: usuario.id })
        .from(usuario)
        .where(and(
          eq(usuario.empresaId, empId),
          eq(usuario.role, 'admin'),
          eq(usuario.senhaHash, senhaHash),
        ))
        .limit(1)
      if (!admin) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Senha de administrador incorreta' })

      await ctx.db.delete(finPeriodoFechado).where(and(
        eq(finPeriodoFechado.empresaId, empId),
        eq(finPeriodoFechado.ano, input.ano),
        eq(finPeriodoFechado.mes, input.mes),
      ))
      await registrarAuditoria(ctx.db, ctx, {
        acao: 'DELETE', entidade: 'fin_periodo_fechado', entidadeId: 0,
        dadosAntes: { ano: input.ano, mes: input.mes },
      })
      return { ok: true }
    }),
})

// ─── AUDITORIA (consulta do log) ──────────────────────────────────────────────

const auditoriaRouter = router({
  list: protectedProcedure
    .input(z.object({
      entidade:   z.string().nullish(),
      acao:       z.enum(['CREATE', 'UPDATE', 'DELETE', 'BAIXA', 'ESTORNO']).nullish(),
      dataIni:    z.string().nullish(),
      dataFim:    z.string().nullish(),
      pagina:     z.number().int().min(1).default(1),
      porPagina:  z.number().int().min(1).max(100).default(30),
    }))
    .query(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const filtros = [eq(finAuditoria.empresaId, empId)]
      if (input.entidade) filtros.push(eq(finAuditoria.entidade, input.entidade))
      if (input.acao) filtros.push(eq(finAuditoria.acao, input.acao))
      if (input.dataIni) filtros.push(gte(finAuditoria.createdAt, new Date(input.dataIni) as any))
      if (input.dataFim) filtros.push(lte(finAuditoria.createdAt, new Date(input.dataFim + 'T23:59:59') as any))

      const offset = (input.pagina - 1) * input.porPagina

      const itens = await ctx.db
        .select()
        .from(finAuditoria)
        .where(and(...filtros))
        .orderBy(desc(finAuditoria.createdAt))
        .limit(input.porPagina)
        .offset(offset)

      const [{ total }] = await ctx.db
        .select({ total: sql<number>`COUNT(*)` })
        .from(finAuditoria)
        .where(and(...filtros))

      return { itens, total: Number(total), pagina: input.pagina, porPagina: input.porPagina }
    }),

  // Possíveis duplicatas: mesmo tipo + pessoa + valor + descrição (normalizada) +
  // data de emissão, entre títulos ativos. Sinal forte de lançamento duplicado —
  // usado como checagem de rotina (não substitui o alerta em tempo real do
  // titulo.create, que cobre o momento da digitação).
  duplicatas: protectedProcedure.query(async ({ ctx }) => {
    const empId = ctx.usuario.empresaId

    // Mesma regra do contador do painel (sqlParesDuplicata).
    const rows = await ctx.db.execute(sql`
      SELECT
        a.id AS idA, b.id AS idB,
        a.tipo AS tipo, a.descricao AS descricaoA, b.descricao AS descricaoB,
        a.valor_original AS valor, a.emissao AS emissaoA, b.emissao AS emissaoB,
        pa.nome AS pessoaNome,
        ig.id AS ignoradoId
      ${sqlParesDuplicata(empId)}
      ORDER BY a.emissao DESC
    `) as any
    const arr: any[] = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0] : (Array.isArray(rows) ? rows : [])

    return arr.map(r => ({
      idA: r.idA, idB: r.idB, tipo: r.tipo,
      descricao: r.descricaoA, valor: r.valor,
      data: fmtDateISO(r.emissaoA),
      pessoaNome: r.pessoaNome ?? null,
      ignorado: r.ignoradoId != null,
    }))
  }),

  // Marca um par como revisado — não é duplicata. Não deleta nada, só some da lista.
  ignorarDuplicata: protectedProcedure
    .input(z.object({ tituloIdA: z.number().int().positive(), tituloIdB: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const empId = ctx.usuario.empresaId
      const a = Math.min(input.tituloIdA, input.tituloIdB)
      const b = Math.max(input.tituloIdA, input.tituloIdB)
      await ctx.db.insert(finDuplicataIgnorada).values({
        empresaId: empId, tituloIdA: a, tituloIdB: b,
        usuarioId: ctx.usuario.id, usuarioNome: ctx.usuario.nome ?? null,
      })
      return { ok: true }
    }),
})

// ─── ANEXOS DE LANÇAMENTO ─────────────────────────────────────────────────────
// Upload e download são rotas cruas em index.ts (/fin/titulo/:id/anexo e
// /fin-anexo/:id) por causa do binário; aqui só listar e remover.
const anexoRouter = router({
  list: protectedProcedure
    .input(z.object({ tituloId: z.number() }))
    .query(async ({ ctx, input }) => {
      const pool = getRawPoolFin()
      const [rows]: any = await pool.query(
        `SELECT a.id, a.parcela_id AS parcelaId, p.numero AS parcelaNumero, a.categoria, a.nome,
                a.tipo_mime AS tipoMime, a.tamanho, a.usuario_nome AS usuarioNome, a.created_at AS createdAt
           FROM fin_anexo a
           LEFT JOIN fin_parcela p ON p.id = a.parcela_id
          WHERE a.titulo_id = ? AND a.empresa_id = ?
          ORDER BY a.created_at ASC, a.id ASC`,
        [input.tituloId, ctx.usuario.empresaId],
      )
      return rows as any[]
    }),

  remover: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const pool = getRawPoolFin()
      const [rows]: any = await pool.query(
        `SELECT id, titulo_id AS tituloId, parcela_id AS parcelaId, categoria, nome, tamanho
           FROM fin_anexo WHERE id = ? AND empresa_id = ? LIMIT 1`,
        [input.id, ctx.usuario.empresaId],
      )
      const anexo = rows[0]
      if (!anexo) throw new TRPCError({ code: 'NOT_FOUND', message: 'Anexo não encontrado' })
      await pool.query(`DELETE FROM fin_anexo WHERE id = ?`, [input.id])
      await registrarAuditoria(ctx.db, ctx, { acao: 'DELETE', entidade: 'fin_anexo', entidadeId: input.id, dadosAntes: anexo })
      return { ok: true }
    }),
})

// ─── ROUTER PRINCIPAL ─────────────────────────────────────────────────────────

export const finRouter = router({
  empresa:       empresaFinRouter,
  conta:         contaRouter,
  planoContas:   planoContasRouter,
  centroCusto:   centroCustoRouter,
  categoriaCusto: categoriaCustoRouter,
  projeto:       projetoRouter,
  pessoa:        pessoaRouter,
  dashboard:     dashboardRouter,
  titulo:        tituloRouter,
  parcela:       parcelaRouter,
  transferencia: transferenciaRouter,
  fluxoCaixa:    fluxoCaixaRouter,
  dre:           dreRouter,
  proposta:      propostaFinRouter,
  extrato:       extratoRouter,
  graficos:      graficosRouter,
  relatorios:    relatoriosRouter,
  alerta:        alertaRouter,
  auditoria:     auditoriaRouter,
  periodo:       periodoRouter,
  conciliacao:   conciliacaoRouter,
  anexo:         anexoRouter,
})
