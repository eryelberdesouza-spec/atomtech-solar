import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import multer from 'multer'
import pdfParse from 'pdf-parse'
import { createExpressMiddleware } from '@trpc/server/adapters/express'
import { appRouter } from './routers'
import { createContext, testConnection } from './routers/trpc'
import { parseInter, parseSicoob } from './lib/extratoParser'
import { parseOFX } from './lib/ofxParser'
import { renderPdf, renderPdfComCapaSeparada, renderPdfContratoComAnexo, acharChromium } from './lib/pdfRenderer'
import { previsualizarArquivo, gerarRelatoriosPorCliente } from './services/moove/processarArquivo'
import { notificarOsAgrupado } from './services/osNotificacao'
import { hojeISO, agoraBR } from './lib/datas'
import { iniciarMonitorWhatsapp } from './services/monitorWhatsapp'
import { iniciarAlertaValidadeProposta } from './services/propostaAlertaValidade'

const app = express()
const PORT = parseInt(process.env.PORT ?? '3001', 10)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } })

const ALLOWED_ORIGINS = [
  'https://atomtech-solar-web.vercel.app',
  'https://atomtech-financeiro.vercel.app',
  'https://financeiro-two-mu.vercel.app',
  'https://web-seven-pi-60.vercel.app',
  process.env.FRONTEND_URL,
  process.env.FRONTEND_FIN_URL,
].filter(Boolean) as string[]

app.use(cors({
  origin: (origin, callback) => {
    // Permite qualquer porta localhost em desenvolvimento
    const isVercelPreview = origin ? /^https:\/\/[\w-]+-eryelberdesouza-specs-projects\.vercel\.app$/.test(origin) : false
    if (!origin || /^http:\/\/localhost:\d+$/.test(origin) || ALLOWED_ORIGINS.includes(origin) || isVercelPreview) {
      callback(null, true)
    } else {
      callback(new Error('Not allowed by CORS'))
    }
  },
  credentials: true,
}))
app.use(express.json({ limit: '10mb' }))
app.use('/uploads', express.static('uploads'))

app.use('/trpc', createExpressMiddleware({
  router: appRouter,
  createContext,
  onError({ path, error }) {
    if (error.code !== 'NOT_FOUND' && error.code !== 'BAD_REQUEST') {
      console.error(`tRPC error em "${path}":`, error)
    }
  },
}))

app.get('/health', (_, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }))

// ── Geração de PDF vetorial (Chrome headless) ────────────────────────────────
// O cliente monta o HTML da proposta e envia aqui; devolvemos o PDF pronto.
// Assim o arquivo nunca depende do destino escolhido no diálogo de impressão
// (o "Microsoft Print to PDF" rasterizava tudo em JPEG e degradava o texto).
app.get('/pdf/health', (_, res) => {
  const caminho = acharChromium()
  res.json({ chromium: caminho ?? null, ok: Boolean(caminho) })
})

app.post('/pdf/render', async (req, res) => {
  // Mesma checagem de token usada no createContext do tRPC
  const authHeader = req.headers.authorization
  let autenticado = false
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const payload = JSON.parse(
        Buffer.from(authHeader.slice(7).split('.')[1], 'base64').toString('utf-8'),
      )
      autenticado = Boolean(payload.userId && payload.empresaId)
    } catch { /* token inválido */ }
  }
  if (!autenticado) return res.status(401).json({ error: 'Não autenticado' })

  const { html, filename, headerTemplate, footerTemplate, capaHtml } = req.body ?? {}
  if (typeof html !== 'string' || !html.includes('<html')) {
    return res.status(400).json({ error: 'Campo "html" ausente ou inválido' })
  }

  // Só a origem do próprio front e a da API podem ser buscadas pelo Chrome
  // (imagem de capa e logo). Qualquer outra URL no HTML é bloqueada.
  const origensPermitidas = [
    ...ALLOWED_ORIGINS,
    ...(req.headers.origin ? [req.headers.origin] : []),
    `${req.protocol}://${req.get('host')}`,
  ]

  try {
    // headerTemplate/footerTemplate presentes = usa cabeçalho/rodapé NATIVO
    // do Puppeteer por página (rodada 7), em vez do truque de tabela — só o
    // PDF de serviço manda isso por enquanto.
    const temHeaderFooter = typeof headerTemplate === 'string' && typeof footerTemplate === 'string'
    const pdf = typeof capaHtml === 'string' && capaHtml.includes('<html') && temHeaderFooter
      ? await renderPdfComCapaSeparada(capaHtml, html, { origensPermitidas, headerTemplate, footerTemplate })
      : await renderPdf(html, {
          origensPermitidas,
          ...(temHeaderFooter ? { headerTemplate, footerTemplate } : {}),
        })
    const nome = String(filename ?? 'proposta.pdf').replace(/[^\w.\-]/g, '_')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Length', String(pdf.length))
    res.setHeader('Content-Disposition', `attachment; filename="${nome}"`)
    res.send(pdf)
  } catch (e: any) {
    console.error('Erro ao gerar PDF:', e)
    res.status(500).json({ error: e?.message ?? 'Falha ao gerar PDF' })
  }
})

// Contrato + proposta aceita anexada em um único PDF (página "ANEXO" divisória
// entre os dois). O contrato ainda usa o truque de thead/tfoot (não migrou pro
// header/footer nativo); a proposta anexada é renderizada como recebida do
// front — mesmo formato de gerarHTML/gerarHtmlServico com serverSide:true.
app.post('/pdf/render-contrato', async (req, res) => {
  const authHeader = req.headers.authorization
  let autenticado = false
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const payload = JSON.parse(
        Buffer.from(authHeader.slice(7).split('.')[1], 'base64').toString('utf-8'),
      )
      autenticado = Boolean(payload.userId && payload.empresaId)
    } catch { /* token inválido */ }
  }
  if (!autenticado) return res.status(401).json({ error: 'Não autenticado' })

  const { contratoHtml, anexo, filename } = req.body ?? {}
  if (typeof contratoHtml !== 'string' || !contratoHtml.includes('<html')) {
    return res.status(400).json({ error: 'Campo "contratoHtml" ausente ou inválido' })
  }
  const anexoValido = anexo && typeof anexo.bodyHtml === 'string' && anexo.bodyHtml.includes('<html')
    ? anexo
    : null

  const origensPermitidas = [
    ...ALLOWED_ORIGINS,
    ...(req.headers.origin ? [req.headers.origin] : []),
    `${req.protocol}://${req.get('host')}`,
  ]

  try {
    const pdf = await renderPdfContratoComAnexo(contratoHtml, anexoValido, { origensPermitidas })
    const nome = String(filename ?? 'contrato.pdf').replace(/[^\w.\-]/g, '_')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Length', String(pdf.length))
    res.setHeader('Content-Disposition', `attachment; filename="${nome}"`)
    res.send(pdf)
  } catch (e: any) {
    console.error('Erro ao gerar contrato:', e)
    res.status(500).json({ error: e?.message ?? 'Falha ao gerar contrato' })
  }
})

// ── Migração: alertas de saúde do sistema (infra) ────────────────────────────
// Separada de fin_alerta, que é de negócio (cobrança pendente) e aparece no
// AGF. Estes são de infraestrutura e precisam aparecer no AGO, onde a equipe
// trabalha o dia todo.
app.get('/run-migration-sistema-alerta', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS sistema_alerta (
        id           INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id   INT NOT NULL,
        tipo         VARCHAR(60) NOT NULL,
        severidade   ENUM('aviso','critico') NOT NULL DEFAULT 'critico',
        titulo       VARCHAR(200) NOT NULL,
        descricao    TEXT,
        resolvido    TINYINT(1) NOT NULL DEFAULT 0,
        criado_em    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        resolvido_em TIMESTAMP NULL,
        INDEX idx_sis_alerta_aberto (empresa_id, tipo, resolvido)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
    await conn.end()
    res.json({ ok: true, criadas: ['tabela sistema_alerta (ou já existia)'] })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// Diagnóstico de fuso: mostra como o servidor enxerga a hora. Existe porque o
// container rodou meses em UTC carimbando documento 3h no futuro, e não havia
// como conferir isso sem gerar um relatório de verdade.
app.get('/diagnostico/hora', (_req, res) => {
  const agora = new Date()
  res.json({
    tzDoProcesso: Intl.DateTimeFormat().resolvedOptions().timeZone,
    tzEnv: process.env.TZ ?? '(não definida)',
    agoraLocal: agora.toLocaleString('pt-BR'),
    agoraBrasil: agoraBR(),
    hojeISO: hojeISO(),
    hojeUTC: agora.toISOString().slice(0, 10),
    utcCompleto: agora.toISOString(),
  })
})

// Checagem do token da ZapSign — só leitura, não cria documento nem notifica
// ninguém. Exige autenticação para não virar sonda pública.
app.get('/zapsign/diagnostico', async (req, res) => {
  const authHeader = req.headers.authorization
  let autenticado = false
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const payload = JSON.parse(Buffer.from(authHeader.slice(7).split('.')[1], 'base64').toString('utf-8'))
      autenticado = Boolean(payload.userId && payload.empresaId)
    } catch { /* token inválido */ }
  }
  if (!autenticado) return res.status(401).json({ error: 'Não autenticado' })
  const { diagnosticar } = await import('./services/zapsign')
  res.json(await diagnosticar())
})

// ── Contrato → assinatura eletrônica (ZapSign) ───────────────────────────────
// Reaproveita exatamente o mesmo pipeline do contrato já validado: o front
// manda o HTML, aqui vira PDF vetorial e segue para a ZapSign em base64.
// Assim o documento assinado é idêntico ao que o usuário baixa hoje.
app.post('/contrato/enviar-assinatura', async (req, res) => {
  const authHeader = req.headers.authorization
  let empresaId = 0
  let usuarioId = 0
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const payload = JSON.parse(
        Buffer.from(authHeader.slice(7).split('.')[1], 'base64').toString('utf-8'),
      )
      empresaId = payload.empresaId ?? 0
      usuarioId = payload.userId ?? 0
    } catch { /* token inválido */ }
  }
  if (!empresaId) return res.status(401).json({ error: 'Não autenticado' })

  const { contratoHtml, anexo, propostaId, nomeDocumento } = req.body ?? {}
  if (typeof contratoHtml !== 'string' || !contratoHtml.includes('<html')) {
    return res.status(400).json({ error: 'Campo "contratoHtml" ausente ou inválido' })
  }
  if (!propostaId) return res.status(400).json({ error: 'Campo "propostaId" ausente' })

  try {
    const { zapsignConfigurado, criarDocumento, cpfValido } = await import('./services/zapsign')
    if (!zapsignConfigurado()) {
      return res.status(503).json({
        error: 'ZAPSIGN_API_TOKEN não configurado na API. Adicione a variável no Railway e tente de novo.',
      })
    }

    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    // Cliente da proposta + representantes da Atom = signatários.
    const [propRows]: any = await conn.execute(
      `SELECT p.id, p.numero,
              c.nome AS cliente_nome, c.email AS cliente_email, c.telefone AS cliente_telefone,
              c.cpf_cnpj AS cliente_doc, c.tipo_pessoa AS cliente_tipo,
              c.nome_responsavel, c.responsavel_email, c.responsavel_telefone, c.responsavel_cpf
         FROM proposta p
         LEFT JOIN cliente c ON c.id = p.cliente_id
        WHERE p.id = ? AND p.empresa_id = ? LIMIT 1`,
      [propostaId, empresaId],
    )
    const prop = (propRows as any[])[0]
    if (!prop) { await conn.end(); return res.status(404).json({ error: 'Proposta não encontrada' }) }

    const [empRows]: any = await conn.execute(
      `SELECT rep1_nome, rep1_cpf, rep1_email, rep2_nome, rep2_cpf, rep2_email
         FROM empresa WHERE id = ? LIMIT 1`,
      [empresaId],
    )
    const emp = (empRows as any[])[0] ?? {}

    // Em PJ quem assina pela empresa é o representante legal — mesma regra do
    // preâmbulo e do bloco de assinatura do contrato.
    const ehPj = prop.cliente_tipo === 'juridica'
    const signatarios: any[] = [{
      nome: (ehPj ? prop.nome_responsavel : prop.cliente_nome) || prop.cliente_nome || 'Contratante',
      email: (ehPj ? prop.responsavel_email : prop.cliente_email) || prop.cliente_email || null,
      telefone: (ehPj ? prop.responsavel_telefone : prop.cliente_telefone) || prop.cliente_telefone || null,
      cpf: ehPj ? prop.responsavel_cpf : prop.cliente_doc,
    }]
    if (emp.rep1_nome) signatarios.push({ nome: emp.rep1_nome, email: emp.rep1_email, cpf: emp.rep1_cpf })
    if (emp.rep2_nome) signatarios.push({ nome: emp.rep2_nome, email: emp.rep2_email, cpf: emp.rep2_cpf })

    // CPF inválido não impede a assinatura, mas precisa ser dito em voz alta:
    // é dado do cadastro saindo errado também no contrato impresso.
    const cpfRuim = signatarios
      .filter(s => s.cpf && !cpfValido(s.cpf))
      .map(s => `${s.nome} (${s.cpf})`)
    const semEmail = signatarios.filter(s => !s.email).map(s => s.nome)
    if (!signatarios[0].email) {
      await conn.end()
      return res.status(400).json({
        error: `Sem e-mail do contratante (${signatarios[0].nome}). Preencha no cadastro do cliente antes de enviar para assinatura.`,
      })
    }

    const origensPermitidas = [
      ...ALLOWED_ORIGINS,
      ...(req.headers.origin ? [req.headers.origin] : []),
      `${req.protocol}://${req.get('host')}`,
    ]
    const anexoValido = anexo && typeof anexo.bodyHtml === 'string' && anexo.bodyHtml.includes('<html')
      ? anexo : null
    const pdf = await renderPdfContratoComAnexo(contratoHtml, anexoValido, { origensPermitidas })

    const nome = String(nomeDocumento ?? `Contrato ${prop.numero}`).slice(0, 255)
    const doc = await criarDocumento({
      nome,
      base64Pdf: Buffer.from(pdf).toString('base64'),
      signatarios,
      externalId: `proposta-${prop.id}`,
    })

    await conn.execute(
      `INSERT INTO contrato_assinatura
         (proposta_id, empresa_id, doc_token, open_id, nome_documento, status, signatarios, criado_por)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [prop.id, empresaId, doc.token, doc.openId, nome, doc.status,
       JSON.stringify(doc.signatarios), usuarioId || null],
    )
    await conn.end()

    res.json({
      ok: true,
      ...doc,
      avisos: [
        ...(semEmail.length ? [`Sem e-mail cadastrado: ${semEmail.join(', ')} — envie o link manualmente.`] : []),
        ...(cpfRuim.length ? [`CPF inválido no cadastro, enviado sem CPF: ${cpfRuim.join(', ')}. Confira — esse número também sai no contrato.`] : []),
      ],
    })
  } catch (e: any) {
    console.error('Erro ao enviar contrato para assinatura:', e)
    res.status(500).json({ error: e?.message ?? 'Falha ao enviar para assinatura' })
  }
})

// ── Webhook da ZapSign — mantém o status da assinatura em dia sozinho ────────
// Configurado na conta ZapSign (todos os eventos) com o cabeçalho
// X-Webhook-Secret = ZAPSIGN_WEBHOOK_SECRET. O corpo NÃO é confiado: só se usa
// o `token` do documento para reler o estado direto na API da ZapSign. Responde
// 200 na hora (a ZapSign reenvia se demorar) e sincroniza em background.
app.post('/zapsign/webhook', (req, res) => {
  const segredo = process.env.ZAPSIGN_WEBHOOK_SECRET
  if (!segredo || req.headers['x-webhook-secret'] !== segredo) {
    return res.status(401).json({ error: 'não autorizado' })
  }
  const token = typeof req.body?.token === 'string' ? req.body.token : null
  res.json({ ok: true })
  if (!token) return
  import('./services/zapsign')
    .then(({ sincronizarAssinatura }) => sincronizarAssinatura(token))
    .catch(e => console.error('[zapsign webhook] falha ao sincronizar', token, e))
})

// ── Relatório de Energia — proxy para o serviço Python (apps/relatorio-energia) ──
// apps/api nunca fala com a Anthropic nem manipula o .pptx: só autentica o usuário
// do AGO, busca o cadastro do cliente no banco, repassa pro serviço interno
// (X-Internal-Secret) e arquiva o resultado em relatorio_energia_gerado.
function payloadBearer(req: express.Request): { userId?: number; empresaId?: number } | null {
  const authHeader = req.headers.authorization
  if (!authHeader?.startsWith('Bearer ')) return null
  try {
    const payload = JSON.parse(
      Buffer.from(authHeader.slice(7).split('.')[1], 'base64').toString('utf-8'),
    )
    return payload?.empresaId ? payload : null
  } catch {
    return null
  }
}

const MESES_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']

// "Julho/2026" -> "2026-07-01" (referencia_mes é sempre o primeiro dia do mês)
function mesAnoParaData(mesAno: string): string | null {
  const [mesNome, ano] = mesAno.split('/')
  const idx = MESES_PT.findIndex(m => m.toLowerCase() === mesNome?.trim().toLowerCase())
  if (idx === -1 || !ano) return null
  return `${ano}-${String(idx + 1).padStart(2, '0')}-01`
}

// Leitura automática da fatura para o "Lançar Fatura" (2026-12-16): mesmo
// serviço Python, rota /extrair-fatura. Aceita PDF (com senha = 5 dígitos do
// CPF/CNPJ do cadastro) ou foto. Só devolve os campos — o usuário confere e salva.
app.post('/fatura/extrair', upload.single('fatura'), async (req, res) => {
  const payload = payloadBearer(req)
  if (!payload?.empresaId) return res.status(401).json({ error: 'Não autenticado' })

  const baseUrl = process.env.RELATORIO_ENERGIA_URL
  const segredo = process.env.INTERNAL_SHARED_SECRET
  if (!baseUrl || !segredo) return res.status(500).json({ error: 'Serviço de leitura de fatura não configurado' })

  const arquivo = req.file
  if (!arquivo) return res.status(400).json({ error: 'Envie o arquivo da fatura' })

  try {
    let cpfCnpj = ''
    const clienteId = parseInt((req.body as any)?.clienteId)
    if (clienteId) {
      const mysql2 = await import('mysql2/promise')
      const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
      const [rows]: any = await conn.execute(
        `SELECT cpf_cnpj FROM cliente WHERE id = ? AND empresa_id = ? LIMIT 1`,
        [clienteId, payload.empresaId],
      )
      await conn.end()
      cpfCnpj = (rows as any[])[0]?.cpf_cnpj || ''
    }

    const form = new FormData()
    form.append('cpf_cnpj', cpfCnpj)
    form.append('fatura', new Blob([new Uint8Array(arquivo.buffer)], { type: arquivo.mimetype }), arquivo.originalname)

    const resp = await fetch(`${baseUrl}/extrair-fatura`, {
      method: 'POST',
      headers: { 'X-Internal-Secret': segredo },
      body: form,
    })
    let corpo: any = null
    try { corpo = await resp.json() } catch { /* corpo não-JSON */ }
    if (!resp.ok) return res.status(resp.status).json({ error: corpo?.detail ?? `HTTP ${resp.status}` })
    res.json(corpo)
  } catch (e: any) {
    console.error('Erro ao ler fatura:', e)
    res.status(500).json({ error: e?.message ?? 'Falha ao ler a fatura' })
  }
})

app.post(
  '/relatorio-energia/gerar',
  upload.fields([{ name: 'fatura', maxCount: 1 }, { name: 'gdash', maxCount: 1 }]),
  async (req, res) => {
    const payload = payloadBearer(req)
    if (!payload?.empresaId) return res.status(401).json({ error: 'Não autenticado' })
    const { empresaId, userId } = payload

    const baseUrl = process.env.RELATORIO_ENERGIA_URL
    const segredo = process.env.INTERNAL_SHARED_SECRET
    const responsavelTecnico = process.env.RELATORIO_ENERGIA_RESPONSAVEL_TECNICO
    const localEmissao = process.env.RELATORIO_ENERGIA_LOCAL_EMISSAO
    if (!baseUrl || !segredo || !responsavelTecnico || !localEmissao) {
      return res.status(500).json({ error: 'Serviço de relatório de energia não configurado' })
    }

    const arquivos = req.files as { [campo: string]: Express.Multer.File[] } | undefined
    const clienteId = parseInt((req.body as any)?.clienteId)
    const fatura = arquivos?.fatura?.[0]
    const gdash = arquivos?.gdash?.[0]
    if (!clienteId || !fatura || !gdash) {
      return res.status(400).json({ error: 'Envie "clienteId", "fatura" e "gdash"' })
    }

    try {
      const mysql2 = await import('mysql2/promise')
      const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

      const [clienteRows]: any = await conn.execute(
        `SELECT nome, distribuidora, cpf_cnpj FROM cliente WHERE id = ? AND empresa_id = ? LIMIT 1`,
        [clienteId, empresaId],
      )
      const clienteRow = (clienteRows as any[])[0]
      if (!clienteRow) {
        await conn.end()
        return res.status(404).json({ error: 'Cliente não encontrado' })
      }

      const [configRows]: any = await conn.execute(
        `SELECT potencia_kwp, nome_l1, nome_l2, nome_l3, nome_l4
         FROM cliente_energia_solar WHERE cliente_id = ? AND empresa_id = ? LIMIT 1`,
        [clienteId, empresaId],
      )
      const config = (configRows as any[])[0]
      if (!config) {
        await conn.end()
        return res.status(400).json({ error: 'Configure os dados técnicos deste cliente antes de gerar o relatório' })
      }

      const clienteDados = {
        CLIENTE_NOME: clienteRow.nome,
        CLIENTE_NOME_L1: config.nome_l1 || clienteRow.nome,
        CLIENTE_NOME_L2: config.nome_l2 || '',
        CLIENTE_NOME_L3: config.nome_l3 || '',
        CLIENTE_NOME_L4: config.nome_l4 || '',
        POTENCIA_KWP: config.potencia_kwp,
        DISTRIBUIDORA: clienteRow.distribuidora || '',
        RESPONSAVEL_TECNICO: responsavelTecnico,
        LOCAL_EMISSAO: localEmissao,
        // A fatura digital da Neoenergia vem com senha = 5 primeiros dígitos
        // do CPF/CNPJ do titular. O serviço usa só para abrir o PDF.
        CPF_CNPJ: clienteRow.cpf_cnpj || '',
      }

      const form = new FormData()
      form.append('cliente_dados', JSON.stringify(clienteDados))
      form.append('fatura', new Blob([new Uint8Array(fatura.buffer)]), fatura.originalname)
      form.append('gdash', new Blob([new Uint8Array(gdash.buffer)]), gdash.originalname)

      const resp = await fetch(`${baseUrl}/gerar`, {
        method: 'POST',
        headers: { 'X-Internal-Secret': segredo },
        body: form,
      })

      if (!resp.ok) {
        await conn.end()
        let detalhe = `HTTP ${resp.status}`
        try { detalhe = (await resp.json())?.detail ?? detalhe } catch { /* corpo não-JSON */ }
        return res.status(resp.status).json({ error: detalhe })
      }

      const pptx = Buffer.from(await resp.arrayBuffer())
      const contentDisposition = resp.headers.get('content-disposition')
      const nome = contentDisposition?.match(/filename="(.+)"/)?.[1] ?? 'relatorio.pptx'
      const mesAno = resp.headers.get('x-relatorio-mes-ano')
      const referenciaMes = mesAno ? mesAnoParaData(mesAno) : null

      if (referenciaMes) {
        await conn.execute(
          `INSERT INTO relatorio_energia_gerado
             (cliente_id, empresa_id, referencia_mes, arquivo_nome, arquivo_tamanho, arquivo_dados, gerado_por)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             arquivo_nome = VALUES(arquivo_nome), arquivo_tamanho = VALUES(arquivo_tamanho),
             arquivo_dados = VALUES(arquivo_dados), gerado_por = VALUES(gerado_por), created_at = CURRENT_TIMESTAMP`,
          [clienteId, empresaId, referenciaMes, nome, pptx.length, pptx, userId ?? null],
        )
      } else {
        console.error('Relatório de energia gerado sem X-Relatorio-Mes-Ano — não arquivado no histórico')
      }
      await conn.end()

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
      res.setHeader('Content-Length', String(pptx.length))
      res.setHeader('Content-Disposition', `attachment; filename="${nome}"`)
      res.send(pptx)
    } catch (e: any) {
      console.error('Erro ao gerar relatório de energia:', e)
      res.status(500).json({ error: e?.message ?? 'Falha ao gerar relatório' })
    }
  },
)

// ── Baixar um relatório de energia já gerado (histórico) ─────────────────────
app.get('/relatorio-energia/historico/:id/download', async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const rawToken = (req.headers.authorization ?? '').replace('Bearer ', '').trim()
                  || (req.query.token as string ?? '')

    let empresaId: number | undefined
    try {
      const payload = JSON.parse(Buffer.from(rawToken.split('.')[1], 'base64').toString('utf-8'))
      empresaId = payload.empresaId
    } catch { /* token inválido */ }
    if (!empresaId) { res.status(401).send('Não autorizado'); return }

    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [rows]: any = await conn.execute(
      `SELECT arquivo_nome, arquivo_dados FROM relatorio_energia_gerado
       WHERE id = ? AND empresa_id = ? LIMIT 1`,
      [id, empresaId],
    )
    await conn.end()

    const arquivo = (rows as any[])[0]
    if (!arquivo) { res.status(404).send('Relatório não encontrado'); return }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(arquivo.arquivo_nome)}"`)
    res.send(arquivo.arquivo_dados)
  } catch (e: any) {
    res.status(500).send('Erro: ' + e.message)
  }
})

// ── Relatório de Recargas (Moove) ─────────────────────────────────────────────
// Upload multipart do Excel exportado da Moove: /preview lê e lista as estações
// encontradas (cruzando com o cadastro moove_estacao já existente); /gerar
// recebe o mesmo arquivo + o mapeamento estação→cliente preenchido na tela
// (novo ou já cadastrado, tanto faz — sempre faz upsert), gera um .xlsx
// por cliente (marca Atom Tech, resumo + gráfico de horários + transações
// detalhadas) e arquiva cada um em moove_relatorio_gerado.
app.post('/moove/preview', upload.single('arquivo'), async (req, res) => {
  const payload = payloadBearer(req)
  if (!payload?.empresaId) return res.status(401).json({ error: 'Não autenticado' })

  const arquivo = req.file
  if (!arquivo) return res.status(400).json({ error: 'Envie o arquivo Excel da Moove' })

  try {
    const { estacoes } = await previsualizarArquivo(arquivo.buffer)

    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [rows]: any = await conn.execute(
      `SELECT me.nome_estacao, me.cliente_id, me.local, me.comissao_atom_percentual, c.nome AS cliente_nome
       FROM moove_estacao me JOIN cliente c ON c.id = me.cliente_id
       WHERE me.empresa_id = ?`,
      [payload.empresaId],
    )
    await conn.end()

    const cadastro = new Map((rows as any[]).map((r) => [r.nome_estacao, r]))

    const resultado = estacoes.map((e) => {
      const c = cadastro.get(e.nome)
      return {
        nome: e.nome,
        numeroRecargas: e.numeroRecargas,
        cadastrada: !!c,
        clienteId: c?.cliente_id ?? null,
        clienteNome: c?.cliente_nome ?? null,
        local: c?.local ?? null,
        comissaoAtomPercentual: c ? Number(c.comissao_atom_percentual) : 10,
      }
    })

    res.json({ estacoes: resultado })
  } catch (e: any) {
    console.error('Erro ao pré-visualizar arquivo Moove:', e)
    res.status(500).json({ error: e?.message ?? 'Falha ao ler o arquivo' })
  }
})

app.post('/moove/gerar', upload.single('arquivo'), async (req, res) => {
  const payload = payloadBearer(req)
  if (!payload?.empresaId) return res.status(401).json({ error: 'Não autenticado' })
  const { empresaId, userId } = payload

  const arquivo = req.file
  if (!arquivo) return res.status(400).json({ error: 'Envie o arquivo Excel da Moove' })

  let mapeamentosRecebidos: { nomeEstacao: string; clienteId: number; local?: string; comissaoAtomPercentual: number }[]
  try {
    mapeamentosRecebidos = JSON.parse((req.body as any)?.mapeamentos ?? '[]')
  } catch {
    return res.status(400).json({ error: '"mapeamentos" inválido' })
  }
  if (!Array.isArray(mapeamentosRecebidos) || mapeamentosRecebidos.length === 0) {
    return res.status(400).json({ error: 'Nenhum mapeamento estação→cliente informado' })
  }

  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    const mapeamentosResolvidos: { nomeEstacao: string; clienteId: number; clienteNome: string; comissaoAtomPercentual: number }[] = []

    for (const m of mapeamentosRecebidos) {
      const [clienteRows]: any = await conn.execute(
        `SELECT nome FROM cliente WHERE id = ? AND empresa_id = ? LIMIT 1`,
        [m.clienteId, empresaId],
      )
      const clienteRow = (clienteRows as any[])[0]
      if (!clienteRow) {
        await conn.end()
        return res.status(404).json({ error: `Cliente id ${m.clienteId} não encontrado (estação "${m.nomeEstacao}")` })
      }

      await conn.execute(
        `INSERT INTO moove_estacao (nome_estacao, cliente_id, empresa_id, local, comissao_atom_percentual)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           cliente_id = VALUES(cliente_id), local = VALUES(local),
           comissao_atom_percentual = VALUES(comissao_atom_percentual), updated_at = CURRENT_TIMESTAMP`,
        [m.nomeEstacao, m.clienteId, empresaId, m.local ?? null, m.comissaoAtomPercentual],
      )

      mapeamentosResolvidos.push({
        nomeEstacao: m.nomeEstacao,
        clienteId: m.clienteId,
        clienteNome: clienteRow.nome,
        comissaoAtomPercentual: m.comissaoAtomPercentual,
      })
    }

    const relatorios = await gerarRelatoriosPorCliente(arquivo.buffer, mapeamentosResolvidos)

    const resultado: {
      clienteId: number
      clienteNome: string
      cliente: { relatorioId: number; arquivoNome: string }
      interno: { relatorioId: number; arquivoNome: string }
    }[] = []

    for (const r of relatorios) {
      const periodoInicioSql = r.periodoInicio ? r.periodoInicio.toISOString().slice(0, 10) : null
      const periodoFimSql = r.periodoFim ? r.periodoFim.toISOString().slice(0, 10) : null

      const inserir = async (tipo: 'cliente_pdf' | 'interno_xlsx', arquivoNome: string, buffer: Buffer) => {
        const [insertResult]: any = await conn.execute(
          `INSERT INTO moove_relatorio_gerado
             (cliente_id, empresa_id, tipo, periodo_inicio, periodo_fim, arquivo_nome, arquivo_tamanho, arquivo_dados, gerado_por)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [r.clienteId, empresaId, tipo, periodoInicioSql, periodoFimSql, arquivoNome, buffer.length, buffer, userId ?? null],
        )
        return insertResult.insertId as number
      }

      const relatorioIdCliente = await inserir('cliente_pdf', r.arquivoNomeCliente, r.bufferCliente)
      const relatorioIdInterno = await inserir('interno_xlsx', r.arquivoNomeInterno, r.bufferInterno)

      resultado.push({
        clienteId: r.clienteId,
        clienteNome: r.clienteNome,
        cliente: { relatorioId: relatorioIdCliente, arquivoNome: r.arquivoNomeCliente },
        interno: { relatorioId: relatorioIdInterno, arquivoNome: r.arquivoNomeInterno },
      })
    }

    await conn.end()
    res.json({ relatorios: resultado })
  } catch (e: any) {
    console.error('Erro ao gerar relatório de recargas:', e)
    res.status(500).json({ error: e?.message ?? 'Falha ao gerar relatório' })
  }
})

app.get('/moove/historico/:id/download', async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const rawToken = (req.headers.authorization ?? '').replace('Bearer ', '').trim()
                  || (req.query.token as string ?? '')

    let empresaId: number | undefined
    try {
      const payload = JSON.parse(Buffer.from(rawToken.split('.')[1], 'base64').toString('utf-8'))
      empresaId = payload.empresaId
    } catch { /* token inválido */ }
    if (!empresaId) { res.status(401).send('Não autorizado'); return }

    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [rows]: any = await conn.execute(
      `SELECT arquivo_nome, arquivo_dados FROM moove_relatorio_gerado
       WHERE id = ? AND empresa_id = ? LIMIT 1`,
      [id, empresaId],
    )
    await conn.end()

    const arquivo = (rows as any[])[0]
    if (!arquivo) { res.status(404).send('Relatório não encontrado'); return }

    const contentType = arquivo.arquivo_nome.endsWith('.pdf')
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    res.setHeader('Content-Type', contentType)
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(arquivo.arquivo_nome)}"`)
    res.send(arquivo.arquivo_dados)
  } catch (e: any) {
    res.status(500).send('Erro: ' + e.message)
  }
})

app.get('/run-migration-modelo-bloco', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS modelo_bloco (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id  INT NOT NULL,
        tipo_bloco  VARCHAR(60) NOT NULL,
        titulo      VARCHAR(200) NOT NULL,
        conteudo    TEXT NOT NULL,
        ativo       TINYINT(1) NOT NULL DEFAULT 1,
        ordem       INT NOT NULL DEFAULT 0,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_mb_empresa_tipo (empresa_id, tipo_bloco)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'tabela modelo_bloco pronta' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração Financeiro ────────────────────────────────────────────────────────
app.get('/run-migration-financeiro', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    const tables = [
      `CREATE TABLE IF NOT EXISTS fin_conta_bancaria (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id    INT NOT NULL,
        nome          VARCHAR(100) NOT NULL,
        tipo          ENUM('CORRENTE','POUPANCA','CAIXA') NOT NULL DEFAULT 'CORRENTE',
        banco         VARCHAR(100),
        agencia       VARCHAR(20),
        conta         VARCHAR(30),
        saldo_inicial DECIMAL(12,2) NOT NULL DEFAULT 0,
        ativo         TINYINT(1) NOT NULL DEFAULT 1,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at    TIMESTAMP NULL,
        INDEX idx_fin_conta_empresa (empresa_id)
      )`,
      `CREATE TABLE IF NOT EXISTS fin_plano_contas (
        id         INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id INT NOT NULL,
        codigo     VARCHAR(20) NOT NULL,
        nome       VARCHAR(200) NOT NULL,
        tipo       ENUM('RECEITA','DESPESA','FINANCEIRO') NOT NULL,
        pai_id     INT,
        ativo      TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_plano_empresa (empresa_id),
        INDEX idx_fin_plano_codigo (empresa_id, codigo)
      )`,
      `CREATE TABLE IF NOT EXISTS fin_centro_custo (
        id         INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id INT NOT NULL,
        codigo     VARCHAR(30) NOT NULL,
        nome       VARCHAR(150) NOT NULL,
        descricao  TEXT,
        ativo      TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_cc_empresa (empresa_id)
      )`,
      `CREATE TABLE IF NOT EXISTS fin_pessoa (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id    INT NOT NULL,
        tipo_pessoa   ENUM('FISICA','JURIDICA') NOT NULL DEFAULT 'JURIDICA',
        nome          VARCHAR(200) NOT NULL,
        fantasia      VARCHAR(200),
        cpf_cnpj      VARCHAR(18),
        email         VARCHAR(150),
        telefone      VARCHAR(20),
        is_cliente    TINYINT(1) NOT NULL DEFAULT 0,
        is_fornecedor TINYINT(1) NOT NULL DEFAULT 0,
        cep           VARCHAR(9),
        logradouro    VARCHAR(300),
        numero        VARCHAR(10),
        complemento   VARCHAR(100),
        bairro        VARCHAR(100),
        cidade        VARCHAR(100),
        estado        VARCHAR(2),
        regime        VARCHAR(30),
        observacoes   TEXT,
        ativo         TINYINT(1) NOT NULL DEFAULT 1,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at    TIMESTAMP NULL,
        INDEX idx_fin_pessoa_empresa (empresa_id),
        INDEX idx_fin_pessoa_cpf (cpf_cnpj),
        INDEX idx_fin_pessoa_nome (nome)
      )`,
      `CREATE TABLE IF NOT EXISTS fin_titulo (
        id               INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id       INT NOT NULL,
        tipo             ENUM('PAGAR','RECEBER') NOT NULL,
        descricao        VARCHAR(300) NOT NULL,
        documento        VARCHAR(100),
        pessoa_id        INT,
        plano_contas_id  INT,
        centro_custo_id  INT,
        proposta_id      INT,
        valor_original   DECIMAL(12,2) NOT NULL,
        emissao          DATE NOT NULL,
        observacoes      TEXT,
        ativo            TINYINT(1) NOT NULL DEFAULT 1,
        created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at       TIMESTAMP NULL,
        INDEX idx_fin_titulo_empresa (empresa_id),
        INDEX idx_fin_titulo_tipo (tipo),
        INDEX idx_fin_titulo_pessoa (pessoa_id)
      )`,
      `CREATE TABLE IF NOT EXISTS fin_parcela (
        id              INT AUTO_INCREMENT PRIMARY KEY,
        titulo_id       INT NOT NULL,
        numero          INT NOT NULL,
        valor           DECIMAL(12,2) NOT NULL,
        vencimento      DATE NOT NULL,
        status          ENUM('ABERTA','PAGA','CANCELADA') NOT NULL DEFAULT 'ABERTA',
        data_pagamento  DATE,
        conta_id        INT,
        valor_pago      DECIMAL(12,2),
        juros           DECIMAL(12,2) DEFAULT 0,
        multa           DECIMAL(12,2) DEFAULT 0,
        desconto        DECIMAL(12,2) DEFAULT 0,
        created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_parcela_titulo (titulo_id),
        INDEX idx_fin_parcela_venc (vencimento),
        INDEX idx_fin_parcela_status (status)
      )`,
      `CREATE TABLE IF NOT EXISTS fin_transferencia (
        id               INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id       INT NOT NULL,
        conta_origem_id  INT NOT NULL,
        conta_destino_id INT NOT NULL,
        valor            DECIMAL(12,2) NOT NULL,
        data             DATE NOT NULL,
        descricao        VARCHAR(300),
        created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_transf_empresa (empresa_id),
        INDEX idx_fin_transf_data (data)
      )`,
    ]

    for (const sql of tables) {
      await conn.execute(sql)
    }

    // Seed: Plano de Contas padrão para empresa_id=1
    const [existing]: any = await conn.execute(
      'SELECT COUNT(*) as cnt FROM fin_plano_contas WHERE empresa_id = 1'
    )
    if (existing[0].cnt === 0) {
      const plano = [
        // RECEITAS
        [1, '1',     'RECEITAS',                      'RECEITA',    null],
        [1, '1.1',   'Vendas de Equipamentos',         'RECEITA',    null],
        [1, '1.2',   'Receita de Serviços',            'RECEITA',    null],
        [1, '1.3',   'Receita de Projetos',            'RECEITA',    null],
        [1, '1.4',   'Outras Receitas',                'RECEITA',    null],
        // DESPESAS
        [1, '2',     'DESPESAS',                       'DESPESA',    null],
        [1, '2.1',   'Pessoal / RH',                   'DESPESA',    null],
        [1, '2.1.1', 'Salários',                       'DESPESA',    null],
        [1, '2.1.2', 'Encargos (FGTS, INSS)',          'DESPESA',    null],
        [1, '2.1.3', 'Benefícios (VR, VT, Saúde)',     'DESPESA',    null],
        [1, '2.2',   'Fornecedores / Materiais',       'DESPESA',    null],
        [1, '2.2.1', 'Compra de Equipamentos',         'DESPESA',    null],
        [1, '2.2.2', 'Materiais de Instalação',        'DESPESA',    null],
        [1, '2.3',   'Serviços de Terceiros',          'DESPESA',    null],
        [1, '2.3.1', 'Subcontratados / MO terceirizada','DESPESA',   null],
        [1, '2.3.2', 'Contabilidade / Jurídico',       'DESPESA',    null],
        [1, '2.3.3', 'TI / Software',                  'DESPESA',    null],
        [1, '2.4',   'Despesas Administrativas',       'DESPESA',    null],
        [1, '2.4.1', 'Aluguel / Comodato',             'DESPESA',    null],
        [1, '2.4.2', 'Energia / Água / Internet',      'DESPESA',    null],
        [1, '2.4.3', 'Material de Escritório',         'DESPESA',    null],
        [1, '2.5',   'Despesas Comerciais',            'DESPESA',    null],
        [1, '2.5.1', 'Marketing / Publicidade',        'DESPESA',    null],
        [1, '2.5.2', 'Comissões de Vendas',            'DESPESA',    null],
        [1, '2.5.3', 'Visitas / Deslocamento',         'DESPESA',    null],
        [1, '2.6',   'Impostos e Tributos',            'DESPESA',    null],
        [1, '2.6.1', 'ISS',                            'DESPESA',    null],
        [1, '2.6.2', 'Simples Nacional / DAS',         'DESPESA',    null],
        [1, '2.6.3', 'Outros Impostos',                'DESPESA',    null],
        // FINANCEIRO
        [1, '3',     'FINANCEIRO',                     'FINANCEIRO', null],
        [1, '3.1',   'Juros Recebidos',                'FINANCEIRO', null],
        [1, '3.2',   'Juros Pagos',                    'FINANCEIRO', null],
        [1, '3.3',   'Tarifas Bancárias',              'FINANCEIRO', null],
        [1, '3.4',   'Empréstimos / Financiamentos',   'FINANCEIRO', null],
      ]

      // Inserir e mapear IDs dos pais pelo código
      const idMap: Record<string, number> = {}
      for (const [empId, codigo, nome, tipo] of plano) {
        const parentCodigo = String(codigo).split('.').slice(0, -1).join('.')
        const paiId = parentCodigo ? (idMap[String(parentCodigo)] ?? null) : null
        const [result]: any = await conn.execute(
          'INSERT INTO fin_plano_contas (empresa_id, codigo, nome, tipo, pai_id) VALUES (?, ?, ?, ?, ?)',
          [empId, codigo, nome, tipo, paiId]
        )
        idMap[String(codigo)] = result.insertId
      }
    }

    // Seed: Centros de Custo padrão
    const [existingCC]: any = await conn.execute(
      'SELECT COUNT(*) as cnt FROM fin_centro_custo WHERE empresa_id = 1'
    )
    if (existingCC[0].cnt === 0) {
      const centros = [
        [1, 'ADM', 'Administrativo',  'Despesas gerais de administração da empresa'],
        [1, 'COM', 'Comercial',       'Marketing, comissões e prospecção comercial'],
        [1, 'OPS', 'Operações',       'Custos de execução, instalação e pós-venda'],
      ]
      for (const [empId, codigo, nome, descricao] of centros) {
        await conn.execute(
          'INSERT INTO fin_centro_custo (empresa_id, codigo, nome, descricao) VALUES (?, ?, ?, ?)',
          [empId, codigo, nome, descricao]
        )
      }
    }

    await conn.end()
    res.json({ ok: true, message: 'Tabelas financeiras criadas e seed aplicado com sucesso' })
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: campos bancários em fin_pessoa ──────────────────────────────────
app.get('/run-migration-fin-pessoa-banco', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    // Verifica se a coluna banco já existe
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fin_pessoa' AND COLUMN_NAME = 'banco'`
    )

    if (cols.length === 0) {
      await conn.execute(`
        ALTER TABLE fin_pessoa
          ADD COLUMN banco          VARCHAR(100) NULL AFTER observacoes,
          ADD COLUMN tipo_pix       VARCHAR(30)  NULL AFTER banco,
          ADD COLUMN chave_pix      VARCHAR(150) NULL AFTER tipo_pix,
          ADD COLUMN tipo_pagamento VARCHAR(50)  NULL AFTER chave_pix
      `)
      await conn.end()
      res.json({ ok: true, message: 'Colunas banco/tipo_pix/chave_pix/tipo_pagamento adicionadas a fin_pessoa' })
    } else {
      await conn.end()
      res.json({ ok: true, message: 'Colunas já existiam — nenhuma alteração necessária' })
    }
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: Módulo Operacional (Ordens de Serviço) ─────────────────────────
// ── Migração: adiciona status 'pendencia' ao ENUM de ordem_servico ────────────
// Registra QUANDO a proposta foi aceita. Sem essa coluna o Dashboard só podia
// medir "fechamos no mês" pela data de emissão. Fica NULL no histórico já
// aceito — de propósito: essa informação nunca foi gravada e inventá-la
// (ex.: copiar a data de emissão) daria um número errado com cara de certo.
// Pagamento misto na formalização: condição "de fechamento" que divide o valor
// entre formas diferentes (ex.: parte no cartão em 12x, parte em PIX à vista).
app.get('/run-migration-condicao-fechamento', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const criadas: string[] = []

    const existe = async (tabela: string, coluna: string) => {
      const [r]: any = await conn.execute(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [tabela, coluna],
      )
      return r.length > 0
    }

    // 'misto' é o tipo da condição de fechamento com mais de uma forma.
    await conn.execute(
      `ALTER TABLE condicao_comercial
         MODIFY COLUMN tipo ENUM('avista','parcelado_marcos','financiamento','cartao','misto') NOT NULL`,
    )
    criadas.push("enum tipo +'misto'")

    if (!(await existe('condicao_comercial', 'de_fechamento'))) {
      await conn.execute(
        `ALTER TABLE condicao_comercial ADD COLUMN de_fechamento TINYINT(1) NOT NULL DEFAULT 0 AFTER ordem`,
      )
      criadas.push('condicao_comercial.de_fechamento')
    }
    if (!(await existe('parcela_pagamento', 'forma_pagamento'))) {
      await conn.execute(
        `ALTER TABLE parcela_pagamento ADD COLUMN forma_pagamento VARCHAR(40) NULL AFTER meios_pagamento`,
      )
      criadas.push('parcela_pagamento.forma_pagamento')
    }
    if (!(await existe('parcela_pagamento', 'grupo_forma'))) {
      await conn.execute(
        `ALTER TABLE parcela_pagamento ADD COLUMN grupo_forma INT NULL AFTER forma_pagamento`,
      )
      criadas.push('parcela_pagamento.grupo_forma')
    }
    // Em cartão e financiamento a Atom recebe de UMA vez (operadora/banco
    // creditam o valor cheio); o parcelamento é do cliente com o terceiro.
    // Então grava-se uma parcela só e guarda-se aqui em quantas vezes o
    // cliente dividiu — informação pro contrato, não cronograma de cobrança.
    if (!(await existe('parcela_pagamento', 'parcelas_forma'))) {
      await conn.execute(
        `ALTER TABLE parcela_pagamento ADD COLUMN parcelas_forma INT NULL AFTER grupo_forma`,
      )
      criadas.push('parcela_pagamento.parcelas_forma')
    }

    await conn.end()
    res.json({
      ok: true,
      criadas: criadas.length ? criadas : 'nada — já estava aplicada',
      observacao: 'Condições existentes ficam como ofertadas (de_fechamento = 0); nada muda no que já está no ar.',
    })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// Sistemas híbridos/off-grid: baterias, wallbox e demais itens do kit.
// Regras da GD 2027 (Fio B 75%, ECR, consumo simultâneo) — ver lib/regrasGD.ts.
// Cria as colunas e preenche as premissas vazias com os valores da Neoenergia
// Brasília (REH 3.614/2026). Não mexe em valor já preenchido. Idempotente.
app.get('/run-migration-regras-gd-2027', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const criadas: string[] = []
    const colunas: [string, string, string][] = [
      ['premissas_config', 'tarifa_sem_impostos_kwh', 'DECIMAL(10,6) NULL'],
      ['premissas_config', 'tarifa_scee_kwh',         'DECIMAL(10,6) NULL'],
      ['premissas_config', 'fator_ecr',               'DECIMAL(5,2) NULL'],
      ['premissas_config', 'ano_inicio_ecr',          'INT NULL'],
      ['dimensionamento',  'pct_simultaneidade',      'DECIMAL(5,2) NULL'],
    ]
    for (const [tabela, coluna, tipo] of colunas) {
      const [cols]: any = await conn.execute(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`, [tabela, coluna])
      if (!cols.length) {
        await conn.execute(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${tipo}`)
        criadas.push(`${tabela}.${coluna}`)
      }
    }
    const { REGRAS_GD_PADRAO: R } = await import('./lib/regrasGD')
    const [upd]: any = await conn.execute(
      `UPDATE premissas_config SET
         tusd_fio_b_bt           = COALESCE(tusd_fio_b_bt, ?),
         tarifa_sem_impostos_kwh = COALESCE(tarifa_sem_impostos_kwh, ?),
         tarifa_scee_kwh         = COALESCE(tarifa_scee_kwh, ?),
         fator_ecr               = COALESCE(fator_ecr, ?),
         ano_inicio_ecr          = COALESCE(ano_inicio_ecr, ?)`,
      [R.tusdFioBKwh, R.tarifaSemImpostosKwh, R.tarifaSceeKwh, R.fatorEcrPct, R.anoInicioEcr])
    await conn.end()
    res.json({ ok: true, criadas, premissasAtualizadas: upd.affectedRows })
  } catch (e: any) {
    res.status(500).json({ ok: false, erro: e.message })
  }
})

app.get('/run-migration-equipamento-bateria', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const criadas: string[] = []

    await conn.execute(
      `ALTER TABLE equipamento_proposta
         MODIFY COLUMN tipo ENUM('modulo','inversor','microinversor','otimizador',
                                 'estrutura','cabo','bateria','wallbox','outros') NOT NULL`,
    )
    criadas.push("enum tipo +'bateria' +'wallbox'")

    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'equipamento_proposta'
          AND COLUMN_NAME = 'capacidade_kwh'`,
    )
    if (!cols.length) {
      await conn.execute(
        `ALTER TABLE equipamento_proposta ADD COLUMN capacidade_kwh DECIMAL(8,2) NULL AFTER potencia_wp`,
      )
      criadas.push('equipamento_proposta.capacidade_kwh')
    }
    await conn.end()
    res.json({
      ok: true,
      criadas,
      observacao: 'tipo_sistema (on_grid/off_grid/hibrido) já existia em dimensionamento; nada a migrar lá.',
    })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// Qualificação do representante legal do cliente (essencial em contrato de PJ).
app.get('/run-migration-cliente-responsavel', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cliente'
          AND COLUMN_NAME IN ('responsavel_cargo','responsavel_cpf','responsavel_email','responsavel_telefone')`,
    )
    const existentes = cols.map((c: any) => c.COLUMN_NAME)
    const criadas: string[] = []
    const add = async (nome: string, ddl: string) => {
      if (existentes.includes(nome)) return
      await conn.execute(`ALTER TABLE cliente ADD COLUMN ${ddl}`)
      criadas.push(`cliente.${nome}`)
    }
    await add('responsavel_cargo',    `responsavel_cargo VARCHAR(100) NULL AFTER nome_responsavel`)
    await add('responsavel_cpf',      `responsavel_cpf VARCHAR(18) NULL AFTER responsavel_cargo`)
    await add('responsavel_email',    `responsavel_email VARCHAR(150) NULL AFTER responsavel_cpf`)
    await add('responsavel_telefone', `responsavel_telefone VARCHAR(20) NULL AFTER responsavel_email`)
    await conn.end()
    res.json({
      ok: true,
      criadas: criadas.length ? criadas : 'nada — já estava aplicada',
      observacao: 'Campos opcionais; nenhum cliente existente é alterado. email/telefone continuam sendo os da empresa.',
    })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// Arquivamento de propostas, no lugar da exclusão definitiva.
app.get('/run-migration-proposta-arquivamento', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposta'
          AND COLUMN_NAME IN ('arquivada','arquivada_em','arquivada_por')`,
    )
    const existentes = cols.map((c: any) => c.COLUMN_NAME)
    const criadas: string[] = []
    if (!existentes.includes('arquivada')) {
      await conn.execute(`ALTER TABLE proposta ADD COLUMN arquivada TINYINT(1) NOT NULL DEFAULT 0 AFTER data_aceite`)
      criadas.push('arquivada')
    }
    if (!existentes.includes('arquivada_em')) {
      await conn.execute(`ALTER TABLE proposta ADD COLUMN arquivada_em TIMESTAMP NULL AFTER arquivada`)
      criadas.push('arquivada_em')
    }
    if (!existentes.includes('arquivada_por')) {
      await conn.execute(`ALTER TABLE proposta ADD COLUMN arquivada_por INT NULL AFTER arquivada_em`)
      criadas.push('arquivada_por')
    }
    // Índice: toda listagem passa a filtrar arquivada = 0.
    try {
      await conn.execute(`CREATE INDEX idx_arquivada ON proposta (empresa_id, arquivada)`)
      criadas.push('idx_arquivada')
    } catch { /* índice já existe */ }
    await conn.end()
    res.json({
      ok: true,
      criadas: criadas.length ? criadas : 'nada — já estava aplicada',
      observacao: 'Propostas existentes ficam como não arquivadas (arquivada = 0).',
    })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.get('/run-migration-proposta-data-aceite', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposta' AND COLUMN_NAME = 'data_aceite'`,
    )
    if (cols.length > 0) {
      await conn.end()
      return res.json({ ok: true, message: 'Coluna data_aceite já existe — nada a fazer' })
    }
    await conn.execute(`ALTER TABLE proposta ADD COLUMN data_aceite DATE NULL AFTER data_formalizacao`)
    const [pend]: any = await conn.execute(
      `SELECT COUNT(*) AS n FROM proposta WHERE status = 'aceita' AND data_aceite IS NULL`,
    )
    await conn.end()
    res.json({
      ok: true,
      message: 'Coluna data_aceite criada',
      aceitasSemDataAceite: Number(pend?.[0]?.n ?? 0),
      observacao: 'Histórico fica sem data de aceite por design; passa a ser gravada a partir de agora.',
    })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.get('/run-migration-os-pendencia', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      ALTER TABLE ordem_servico
      MODIFY COLUMN status ENUM('aberta','em_execucao','pendencia','concluida','cancelada')
        NOT NULL DEFAULT 'aberta'
    `)
    await conn.end()
    res.json({ ok: true, message: "Status 'pendencia' adicionado ao ENUM de ordem_servico" })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.get('/run-migration-os', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS \`ordem_servico\` (
        \`id\`                   INT          NOT NULL AUTO_INCREMENT,
        \`empresa_id\`           INT          NOT NULL,
        \`proposta_id\`          INT          NOT NULL,
        \`numero\`               VARCHAR(20)  NOT NULL UNIQUE,
        \`status\`               ENUM('aberta','em_execucao','concluida','cancelada') NOT NULL DEFAULT 'aberta',
        \`titulo\`               VARCHAR(200) NULL,
        \`descricao\`            TEXT         NULL,
        \`tecnico_responsavel\`  VARCHAR(100) NULL,
        \`data_prevista_inicio\` DATE         NULL,
        \`data_prevista_fim\`    DATE         NULL,
        \`data_inicio\`          DATE         NULL,
        \`data_conclusao\`       DATE         NULL,
        \`tem_agendamento\`      TINYINT(1)   NOT NULL DEFAULT 1,
        \`observacoes\`          TEXT         NULL,
        \`created_at\`           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\`           TIMESTAMP    NULL,
        PRIMARY KEY (\`id\`),
        INDEX \`idx_os_empresa\` (\`empresa_id\`),
        INDEX \`idx_os_proposta\` (\`proposta_id\`),
        INDEX \`idx_os_status\` (\`status\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `)

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS \`os_agendamento\` (
        \`id\`               INT         NOT NULL AUTO_INCREMENT,
        \`ordem_servico_id\` INT         NOT NULL,
        \`empresa_id\`       INT         NOT NULL,
        \`data_agendada\`    DATE        NOT NULL,
        \`hora_inicio\`      VARCHAR(5)  NULL,
        \`hora_fim\`         VARCHAR(5)  NULL,
        \`tipo\`             ENUM('vistoria','instalacao','manutencao','revisao','entrega') NOT NULL DEFAULT 'instalacao',
        \`tecnico\`          VARCHAR(100) NULL,
        \`endereco\`         TEXT        NULL,
        \`observacoes\`      TEXT        NULL,
        \`status\`           ENUM('agendado','confirmado','realizado','cancelado') NOT NULL DEFAULT 'agendado',
        \`created_at\`       TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`idx_agendamento_os\` (\`ordem_servico_id\`),
        INDEX \`idx_agendamento_empresa\` (\`empresa_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `)

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS \`os_marco\` (
        \`id\`               INT          NOT NULL AUTO_INCREMENT,
        \`ordem_servico_id\` INT          NOT NULL,
        \`titulo\`           VARCHAR(200) NOT NULL,
        \`descricao\`        TEXT         NULL,
        \`ordem\`            INT          NOT NULL DEFAULT 0,
        \`data_prevista\`    DATE         NULL,
        \`data_realizada\`   DATE         NULL,
        \`concluido\`        TINYINT(1)   NOT NULL DEFAULT 0,
        \`responsavel\`      VARCHAR(100) NULL,
        \`observacoes\`      TEXT         NULL,
        \`created_at\`       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`idx_marco_os\` (\`ordem_servico_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `)

    await conn.end()
    res.json({ ok: true, message: 'Tabelas OS criadas com sucesso: ordem_servico, os_agendamento, os_marco' })
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: forma_pagamento em fin_parcela ─────────────────────────────────
app.get('/run-migration-fin-forma-pagamento', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    // Verifica se a coluna já existe (compatível com MySQL 5.7+)
    const [rows]: any = await conn.execute(`
      SELECT COUNT(*) as cnt
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'fin_parcela'
        AND COLUMN_NAME = 'forma_pagamento'
    `)
    const existe = rows[0]?.cnt > 0
    if (!existe) {
      await conn.execute(`
        ALTER TABLE fin_parcela
        ADD COLUMN forma_pagamento VARCHAR(50) NULL AFTER desconto
      `)
    }
    await conn.end()
    res.json({
      ok: true,
      message: existe
        ? 'Coluna forma_pagamento ja existia — nada alterado'
        : 'Coluna forma_pagamento adicionada com sucesso a fin_parcela',
    })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Diagnóstico proposta Denise ──────────────────────────────────────────────
app.get('/diag-denise', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [props]: any = await conn.execute(`
      SELECT p.id, p.numero, p.status, p.contrato_formalizado, p.data_formalizacao,
             c.nome AS cliente,
             ft.id AS fin_titulo_id, ft.descricao AS fin_descricao
      FROM proposta p
      INNER JOIN cliente c ON c.id = p.cliente_id
      LEFT JOIN fin_titulo ft ON ft.proposta_id = p.id
      WHERE c.nome LIKE '%Denise%'
      ORDER BY p.id DESC LIMIT 20
    `)
    const result: any[] = []
    for (const p of props) {
      const row: any = { ...p }
      if (p.fin_titulo_id) {
        const [parcelas]: any = await conn.execute(
          'SELECT id, numero, valor, vencimento, status, data_pagamento FROM fin_parcela WHERE titulo_id = ? ORDER BY numero',
          [p.fin_titulo_id]
        )
        row.parcelas = parcelas
      }
      result.push(row)
    }
    await conn.end()
    res.json({ ok: true, data: result })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Diagnóstico condições comerciais de uma proposta ────────────────────────
app.get('/diag-proposta-condicoes/:id', async (req, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const id = parseInt(req.params.id)
    const [conds]: any = await conn.execute(
      'SELECT id, descricao, tipo, valor_total FROM condicao_comercial WHERE proposta_id = ? ORDER BY id',
      [id]
    )
    const result: any[] = []
    for (const c of conds) {
      const [parcelas]: any = await conn.execute(
        'SELECT id, numero_parcela, valor, prazo_dias, tipo_prazo FROM parcela_pagamento WHERE condicao_id = ? ORDER BY numero_parcela',
        [c.id]
      )
      result.push({ ...c, parcelas })
    }
    // Verifica fin_titulo
    const [fin]: any = await conn.execute(
      'SELECT id, descricao, valor_original FROM fin_titulo WHERE proposta_id = ?', [id]
    )
    for (const f of fin) {
      const [fp]: any = await conn.execute(
        'SELECT id, numero, valor, vencimento, status FROM fin_parcela WHERE titulo_id = ?', [f.id]
      )
      f.fin_parcelas = fp
    }
    await conn.end()
    res.json({ ok: true, condicoes: result, fin_titulos: fin })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Limpar fin_titulo vazio (sem parcelas) para reimportação ─────────────────
app.get('/limpar-fin-titulo-vazio/:tituloId', async (req, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const id = parseInt(req.params.tituloId)
    if (!id) { res.status(400).json({ ok: false, error: 'id inválido' }); return }
    const [parcelas]: any = await conn.execute('SELECT COUNT(*) as cnt FROM fin_parcela WHERE titulo_id = ?', [id])
    if (parcelas[0].cnt > 0) {
      await conn.end()
      res.status(400).json({ ok: false, error: `Este título tem ${parcelas[0].cnt} parcelas — não é seguro remover automaticamente. Estorne os pagamentos antes.` })
      return
    }
    await conn.execute('DELETE FROM fin_titulo WHERE id = ?', [id])
    await conn.end()
    res.json({ ok: true, message: `fin_titulo ${id} removido (estava sem parcelas). A proposta agora pode ser reimportada.` })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Reverter proposta para status 'aceita' sem formalização ─────────────────
app.get('/reverter-proposta/:id', async (req, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const id = parseInt(req.params.id)
    if (!id) { res.status(400).json({ ok: false, error: 'id inválido' }); return }
    // Verifica se NÃO há fin_titulo vinculado
    const [check]: any = await conn.execute('SELECT id FROM fin_titulo WHERE proposta_id = ?', [id])
    if (check.length > 0) {
      await conn.end()
      res.status(400).json({ ok: false, error: 'Proposta já foi importada para o financeiro (fin_titulo existe). Não é seguro reverter.' })
      return
    }
    await conn.execute(
      'UPDATE proposta SET contrato_formalizado = 0, data_formalizacao = NULL WHERE id = ?',
      [id]
    )
    await conn.end()
    res.json({ ok: true, message: `Proposta ${id} revertida: contrato_formalizado=0` })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: cria tabela os_nota (Diário de Campo) ──────────────────────────
// ── Corrige contratos históricos: adiciona parcela_pagamento + formaliza ────
app.get('/fix-historicos', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    // Encontra propostas históricas sem fin_titulo
    const [props]: any = await conn.execute(
      `SELECT p.id AS propostaId, p.numero, p.empresa_id AS empresaId,
              p.data_emissao AS dataEmissao, c.nome AS clienteNome, c.id AS clienteId,
              cc.id AS condicaoId, cc.valor_total AS valorTotal,
              os.status AS osStatus, os.data_conclusao AS dataConclusao
       FROM proposta p
       JOIN cliente c ON c.id = p.cliente_id
       JOIN condicao_comercial cc ON cc.proposta_id = p.id
       JOIN ordem_servico os ON os.proposta_id = p.id
       LEFT JOIN fin_titulo ft ON ft.proposta_id = p.id
       LEFT JOIN parcela_pagamento pp ON pp.condicao_id = cc.id
       WHERE p.origem = 'historico' AND ft.id IS NULL`
    )
    let corrigidos = 0
    for (const row of (props as any[])) {
      const empId = row.empresaId
      // 1. parcela_pagamento se não existir
      const [ppCheck]: any = await conn.execute(`SELECT id FROM parcela_pagamento WHERE condicao_id = ? LIMIT 1`, [row.condicaoId])
      if (!(ppCheck as any[]).length) {
        await conn.execute(
          `INSERT INTO parcela_pagamento (condicao_id, numero_parcela, descricao_evento, valor, percentual_do_total, prazo_dias, tipo_prazo, referencia_evento, meios_pagamento)
           VALUES (?, 1, 'Pagamento do contrato', ?, 100, 0, 'corridos', 'contrato', '[]')`,
          [row.condicaoId, row.valorTotal]
        )
      }
      // 2. Formaliza proposta
      await conn.execute(
        `UPDATE proposta SET contrato_formalizado = 1, data_formalizacao = COALESCE(data_emissao, CURDATE()) WHERE id = ?`,
        [row.propostaId]
      )
      // 3. fin_pessoa
      const [fpRows]: any = await conn.execute(`SELECT id FROM fin_pessoa WHERE empresa_id = ? AND nome = ? LIMIT 1`, [empId, row.clienteNome])
      let fpId: number
      if ((fpRows as any[]).length) { fpId = (fpRows as any[])[0].id }
      else {
        const [fpIns]: any = await conn.execute(`INSERT INTO fin_pessoa (empresa_id, nome, tipo_pessoa, is_cliente, is_fornecedor) VALUES (?, ?, 'FISICA', 1, 0)`, [empId, row.clienteNome])
        fpId = (fpIns as any).insertId
      }
      // 4. fin_titulo
      const descTit = `Contrato histórico — ${row.clienteNome} (${row.numero})`
      const [tIns]: any = await conn.execute(
        `INSERT INTO fin_titulo (empresa_id, tipo, descricao, documento, pessoa_id, proposta_id, valor_original, emissao, ativo) VALUES (?, 'RECEBER', ?, ?, ?, ?, ?, ?, 1)`,
        [empId, descTit, row.numero, fpId, row.propostaId, String(row.valorTotal), row.dataEmissao ?? hojeISO()]
      )
      const tituloId = (tIns as any).insertId
      // 5. fin_parcela
      const stParcela = row.osStatus === 'concluida' ? 'PAGA' : 'ABERTA'
      const venc = row.dataConclusao ?? row.dataEmissao ?? hojeISO()
      await conn.execute(
        `INSERT INTO fin_parcela (titulo_id, numero, valor, vencimento, status, data_pagamento) VALUES (?, 1, ?, ?, ?, ?)`,
        [tituloId, String(row.valorTotal), venc, stParcela, stParcela === 'PAGA' ? venc : null]
      )
      corrigidos++
    }
    await conn.end()
    res.json({ ok: true, corrigidos, message: `${corrigidos} contrato(s) histórico(s) corrigido(s)` })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Remove fin_parcela duplicadas de títulos históricos (evita duplicidade c/ extrato) ──
app.get('/fix-historicos-parcelas', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    // Remove fin_parcela geradas por contratos históricos
    // (o fluxo de caixa real vem do extrato bancário importado)
    const [rows]: any = await conn.execute(
      `SELECT fp.id AS parcelaId
       FROM fin_parcela fp
       JOIN fin_titulo ft ON ft.id = fp.titulo_id
       JOIN proposta p ON p.id = ft.proposta_id
       WHERE p.origem = 'historico'`
    )
    let removidos = 0
    for (const row of (rows as any[])) {
      await conn.execute(`DELETE FROM fin_parcela WHERE id = ?`, [row.parcelaId])
      removidos++
    }
    await conn.end()
    res.json({ ok: true, removidos, message: `${removidos} parcela(s) histórica(s) removida(s) — sem duplicidade com extrato` })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: colunas origem + numero_contrato_externo (histórico) ───────────
app.get('/run-migration-historico', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    // MySQL não suporta ADD COLUMN IF NOT EXISTS — verificamos INFORMATION_SCHEMA antes
    const addIfMissing = async (table: string, column: string, definition: string) => {
      const [rows]: any = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [table, column]
      )
      if (Number((rows as any[])[0].cnt) === 0) {
        await conn.execute(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`)
      }
    }
    await addIfMissing('proposta',      'origem',                   `ENUM('plataforma','historico') NOT NULL DEFAULT 'plataforma'`)
    await addIfMissing('ordem_servico', 'origem',                   `ENUM('plataforma','historico') NOT NULL DEFAULT 'plataforma'`)
    await addIfMissing('ordem_servico', 'numero_contrato_externo',  `VARCHAR(50) NULL`)
    await conn.end()
    res.json({ ok: true, message: 'Colunas de histórico criadas com sucesso' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.get('/run-migration-os-nota', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_nota (
        id                INT AUTO_INCREMENT PRIMARY KEY,
        ordem_servico_id  INT NOT NULL,
        empresa_id        INT NOT NULL,
        texto             TEXT NOT NULL,
        autor             VARCHAR(100),
        created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_os_nota_os (ordem_servico_id),
        INDEX idx_os_nota_emp (empresa_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela os_nota criada com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: cria tabela fin_alerta (alertas OS→Financeiro) ─────────────────
app.get('/run-migration-fin-alerta', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_alerta (
        id              INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id      INT NOT NULL,
        tipo            VARCHAR(60) NOT NULL DEFAULT 'os_concluida_receber',
        titulo          VARCHAR(200) NOT NULL,
        descricao       TEXT,
        proposta_id     INT,
        os_id           INT,
        os_numero       VARCHAR(30),
        cliente_nome    VARCHAR(200),
        valor_pendente  DECIMAL(12,2),
        lido            TINYINT(1) NOT NULL DEFAULT 0,
        created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_alerta_emp  (empresa_id),
        INDEX idx_fin_alerta_lido (empresa_id, lido),
        UNIQUE KEY uk_alerta_os (empresa_id, os_id, tipo)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela fin_alerta criada com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: tabela de duplicatas ignoradas (auditoria semanal) ──────────────
app.get('/run-migration-fin-duplicata-ignorada', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_duplicata_ignorada (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id    INT NOT NULL,
        titulo_id_a   INT NOT NULL,
        titulo_id_b   INT NOT NULL,
        usuario_id    INT,
        usuario_nome  VARCHAR(150),
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_dupign_par (titulo_id_a, titulo_id_b),
        INDEX idx_fin_dupign_emp (empresa_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela fin_duplicata_ignorada criada com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: liga fin_pessoa ao cadastro de cliente da Plataforma de Propostas ──
// Cadastro único (Onda 2 / pedido do usuário 2026-07-02) — evita cadastrar o mesmo
// cliente duas vezes. Faz backfill: liga fin_pessoa já existentes ao cliente
// correspondente por CPF/CNPJ, quando encontrar.
app.get('/run-migration-fin-pessoa-cliente-id', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fin_pessoa' AND COLUMN_NAME = 'cliente_id'`
    )

    if (cols.length === 0) {
      await conn.execute(`
        ALTER TABLE fin_pessoa
          ADD COLUMN cliente_id INT NULL AFTER is_fornecedor,
          ADD INDEX idx_fin_pessoa_cliente (cliente_id)
      `)
    }

    // Backfill: liga fin_pessoa órfãs ao cliente correspondente por CPF/CNPJ
    const [backfill]: any = await conn.execute(`
      UPDATE fin_pessoa p
      INNER JOIN cliente c
        ON c.empresa_id = p.empresa_id
        AND c.cpf_cnpj = p.cpf_cnpj
      SET p.cliente_id = c.id
      WHERE p.cliente_id IS NULL
        AND p.cpf_cnpj IS NOT NULL AND p.cpf_cnpj != ''
        AND c.cpf_cnpj IS NOT NULL AND c.cpf_cnpj != ''
    `)

    await conn.end()
    res.json({
      ok: true,
      message: 'Coluna cliente_id pronta',
      pessoasVinculadasNoBackfill: backfill.affectedRows ?? 0,
    })
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.get('/run-migration-fin-periodo-fechado', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_periodo_fechado (
        id               INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id       INT NOT NULL,
        ano              INT NOT NULL,
        mes              INT NOT NULL,
        fechado_por      INT,
        fechado_por_nome VARCHAR(150),
        created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_periodo_empresa (empresa_id),
        UNIQUE KEY uq_fin_periodo (empresa_id, ano, mes)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela fin_periodo_fechado criada com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

app.get('/run-migration-fin-auditoria', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_auditoria (
        id             INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id     INT NOT NULL,
        usuario_id     INT,
        usuario_nome   VARCHAR(150),
        acao           ENUM('CREATE','UPDATE','DELETE','BAIXA','ESTORNO') NOT NULL,
        entidade       VARCHAR(60) NOT NULL,
        entidade_id    INT NOT NULL,
        dados_antes    TEXT,
        dados_depois   TEXT,
        created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_audit_empresa  (empresa_id),
        INDEX idx_fin_audit_entidade (entidade, entidade_id),
        INDEX idx_fin_audit_created  (created_at)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela fin_auditoria criada com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: garante que proposta.status aceite 'expirada' e 'cancelada' ────
app.get('/run-migration-proposta-status', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      ALTER TABLE proposta
      MODIFY COLUMN status ENUM('rascunho','enviada','aceita','recusada','expirada','cancelada')
      NOT NULL DEFAULT 'rascunho'
    `)
    await conn.end()
    res.json({ ok: true, message: 'proposta.status agora aceita expirada/cancelada' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: cria fin_categoria_custo + fin_projeto + fin_titulo.categoria_custo_id ──
app.get('/run-migration-projeto', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_categoria_custo (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id  INT NOT NULL,
        nome        VARCHAR(100) NOT NULL,
        ativo       TINYINT(1) NOT NULL DEFAULT 1,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_catcusto_empresa (empresa_id)
      )
    `)

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_projeto (
        id               INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id       INT NOT NULL,
        centro_custo_id  INT NOT NULL,
        proposta_id      INT NULL,
        nome             VARCHAR(200) NOT NULL,
        valor_contrato   DECIMAL(12,2) NOT NULL,
        status           ENUM('ABERTO','ENCERRADO') NOT NULL DEFAULT 'ABERTO',
        observacoes      TEXT NULL,
        created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at       TIMESTAMP NULL,
        INDEX idx_fin_projeto_empresa (empresa_id),
        INDEX idx_fin_projeto_centro (centro_custo_id)
      )
    `)

    const [cols]: any = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fin_titulo' AND COLUMN_NAME = 'categoria_custo_id'`
    )
    if (Number((cols as any[])[0].cnt) === 0) {
      await conn.execute(`ALTER TABLE fin_titulo ADD COLUMN categoria_custo_id INT NULL`)
    }

    await conn.end()
    res.json({ ok: true, message: 'fin_categoria_custo, fin_projeto e fin_titulo.categoria_custo_id criados com sucesso' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: adiciona coluna lote_rateio_id na fin_titulo (rateio de NF entre projetos) ──
app.get('/run-migration-rateio', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    const [cols]: any = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fin_titulo' AND COLUMN_NAME = 'lote_rateio_id'`
    )
    if (Number((cols as any[])[0].cnt) === 0) {
      await conn.execute(`ALTER TABLE fin_titulo ADD COLUMN lote_rateio_id VARCHAR(40) NULL`)
      await conn.execute(`CREATE INDEX idx_fin_titulo_lote_rateio ON fin_titulo(lote_rateio_id)`)
    }

    await conn.end()
    res.json({ ok: true, message: 'fin_titulo.lote_rateio_id criado com sucesso' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: adiciona coluna extrato_fingerprint na fin_parcela ─────────────
app.get('/run-migration-extrato-fingerprint', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    try {
      await conn.execute('ALTER TABLE fin_parcela ADD COLUMN extrato_fingerprint VARCHAR(220) NULL')
      await conn.execute('CREATE INDEX idx_fin_parcela_fingerprint ON fin_parcela(extrato_fingerprint)')
      await conn.end()
      res.json({ ok: true, message: 'Coluna extrato_fingerprint e índice criados com sucesso' })
    } catch (e: any) {
      await conn.end()
      if (e.code === 'ER_DUP_FIELDNAME' || e.message?.includes('Duplicate column')) {
        res.json({ ok: true, message: 'Coluna já existia — nada alterado' })
      } else if (e.code === 'ER_DUP_KEYNAME') {
        res.json({ ok: true, message: 'Índice já existia — nada alterado' })
      } else {
        res.status(500).json({ ok: false, error: e.message })
      }
    }
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: cancelado + cancelado_em na tabela cliente ─────────────────────
app.get('/run-migration-cliente-cancelado', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const addIfMissing = async (col: string, def: string) => {
      const [rows]: any = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cliente' AND COLUMN_NAME = ?`,
        [col]
      )
      if (Number((rows as any[])[0].cnt) === 0) {
        await conn.execute(`ALTER TABLE \`cliente\` ADD COLUMN \`${col}\` ${def}`)
      }
    }
    await addIfMissing('cancelado',    'TINYINT(1) NOT NULL DEFAULT 0')
    await addIfMissing('cancelado_em', 'TIMESTAMP NULL')
    await conn.end()
    res.json({ ok: true, message: 'Colunas cancelado e cancelado_em adicionadas ao cliente' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Parse de Extrato Bancário (PDF) ─────────────────────────────────────────
app.post('/extrato/parse', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) { res.status(400).json({ ok: false, error: 'Nenhum arquivo enviado' }); return }
    const banco = ((req.body as any).banco || '').toString().toUpperCase() as 'INTER' | 'SICOOB'
    if (!['INTER', 'SICOOB'].includes(banco)) {
      res.status(400).json({ ok: false, error: 'Banco inválido. Use INTER ou SICOOB' }); return
    }
    const parsed = await pdfParse(req.file.buffer)
    const text: string = parsed.text

    const transacoes = banco === 'INTER' ? parseInter(text) : parseSicoob(text)
    const totalEntradas = transacoes.filter(t => t.tipo === 'C').reduce((s, t) => s + t.valor, 0)
    const totalSaidas   = transacoes.filter(t => t.tipo === 'D').reduce((s, t) => s + t.valor, 0)

    res.json({ ok: true, transacoes, total: transacoes.length, totalEntradas, totalSaidas })
  } catch (e: any) {
    console.error('Erro parsing extrato:', e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Parse de Extrato OFX/QFX (Conciliação Automática) ───────────────────────
// Aceita arquivos .ofx/.qfx (texto) exportados diretamente pelo banco.
// Retorna transações com FITID único + sugestão de categoria automática.
app.post('/extrato/parse-ofx', upload.single('ofx'), async (req, res) => {
  try {
    if (!req.file) { res.status(400).json({ ok: false, error: 'Nenhum arquivo enviado' }); return }
    // OFX é texto puro — lê o buffer como string
    const content = req.file.buffer.toString('latin1')  // encoding padrão dos bancos BR
    const result = parseOFX(content)
    if (result.total === 0) {
      res.status(400).json({ ok: false, error: 'Nenhuma transação encontrada. Verifique se o arquivo é um OFX válido.' })
      return
    }
    res.json({ ok: true, ...result })
  } catch (e: any) {
    console.error('Erro parsing OFX:', e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: arquivar proposta da lista de importação do AGF ─────────────────
// Duplicatas de formalização já tratadas continuavam eternamente como
// "pendentes de importação" — proposta formalizada não pode ser excluída,
// então o caminho é arquivá-la da lista (reversível).
app.get('/run-migration-proposta-arquivar-importacao', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposta' AND COLUMN_NAME = 'fin_importacao_arquivada'`
    )
    if (cols.length === 0) {
      await conn.execute(`ALTER TABLE proposta ADD COLUMN fin_importacao_arquivada TINYINT(1) NOT NULL DEFAULT 0`)
      await conn.end()
      res.json({ ok: true, message: 'Coluna fin_importacao_arquivada criada' })
    } else {
      await conn.end()
      res.json({ ok: true, message: 'Coluna já existia' })
    }
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: planos de manutenção recorrente (limpeza de painéis etc.) ───────
app.get('/run-migration-os-manutencao', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_manutencao_plano (
        id                  INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id          INT NOT NULL,
        cliente_id          INT NOT NULL,
        titulo              VARCHAR(200) NOT NULL,
        resumo              TEXT,
        localizacao         VARCHAR(500),
        periodicidade_meses INT NOT NULL DEFAULT 6,
        proxima_data        DATE NOT NULL,
        ativo               TINYINT(1) NOT NULL DEFAULT 1,
        created_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at          TIMESTAMP NULL,
        INDEX idx_manut_empresa (empresa_id),
        INDEX idx_manut_proxima (proxima_data),
        INDEX idx_manut_cliente (cliente_id)
      )
    `)

    // Vincula a OS gerada ao plano — permite histórico e recálculo automático
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ordem_servico' AND COLUMN_NAME = 'manutencao_plano_id'`
    )
    if (cols.length === 0) {
      await conn.execute(`
        ALTER TABLE ordem_servico
          ADD COLUMN manutencao_plano_id INT NULL AFTER cliente_id,
          ADD INDEX idx_os_manut_plano (manutencao_plano_id)
      `)
    }

    await conn.end()
    res.json({ ok: true, message: 'Tabela os_manutencao_plano e vínculo na OS criados' })
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: OS avulsa (sem proposta/contrato) ───────────────────────────────
// Pós-venda, visita técnica, manutenção etc. — OS vinculada direto ao cliente.
app.get('/run-migration-os-avulsa', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    // proposta_id vira opcional + origem ganha o valor 'avulsa'
    await conn.execute(`ALTER TABLE ordem_servico MODIFY COLUMN proposta_id INT NULL`)
    await conn.execute(`ALTER TABLE ordem_servico MODIFY COLUMN origem ENUM('plataforma','historico','avulsa') NOT NULL DEFAULT 'plataforma'`)

    // cliente_id direto na OS (para OS sem proposta)
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ordem_servico' AND COLUMN_NAME = 'cliente_id'`
    )
    if (cols.length === 0) {
      await conn.execute(`
        ALTER TABLE ordem_servico
          ADD COLUMN cliente_id INT NULL AFTER proposta_id,
          ADD INDEX idx_os_cliente (cliente_id)
      `)
    }

    await conn.end()
    res.json({ ok: true, message: 'OS avulsa habilitada: proposta_id opcional, cliente_id e origem=avulsa criados' })
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: modelo de proposta (clássico vs direto ao ponto) ────────────────
// ── Migração: desativa retroativamente "Fornecedores" em propostas de serviço
// (bloco específico de equipamento fotovoltaico) ────────────────────────────
// A correção de 2026-08-14 mudou o PADRÃO pra novas propostas, mas não altera
// bloco_proposta já gravado em propostas antigas — daí o usuário continuar
// vendo "Fornecedores e Parceiros" ao regenerar o PDF de uma proposta criada
// antes da correção. Idempotente: só desativa quem ainda está ativo.
app.get('/run-migration-fornecedores-servico-retroativo', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    const [result]: any = await conn.execute(`
      UPDATE bloco_proposta bp
      INNER JOIN proposta p ON p.id = bp.proposta_id
      SET bp.ativo = 0
      WHERE bp.tipo_bloco = 'fornecedores'
        AND p.tipo_proposta = 'servico_geral'
        AND bp.ativo = 1
    `)

    await conn.end()
    res.json({ ok: true, message: `Fornecedores desativado em ${result.affectedRows} proposta(s) de serviço` })
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.get('/run-migration-proposta-modelo', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposta' AND COLUMN_NAME = 'modelo_proposta'`
    )
    if (cols.length === 0) {
      await conn.execute(`
        ALTER TABLE proposta
          ADD COLUMN modelo_proposta ENUM('classico','direto_ao_ponto') NOT NULL DEFAULT 'classico' AFTER tipo_proposta
      `)
      await conn.end()
      res.json({ ok: true, message: 'Coluna modelo_proposta adicionada a proposta' })
    } else {
      await conn.end()
      res.json({ ok: true, message: 'Coluna já existia' })
    }
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: resumo do serviço + localização na OS ──────────────────────────
app.get('/run-migration-os-resumo-localizacao', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ordem_servico' AND COLUMN_NAME = 'resumo_servico'`
    )

    if (cols.length === 0) {
      await conn.execute(`
        ALTER TABLE ordem_servico
          ADD COLUMN resumo_servico TEXT NULL AFTER tecnico_responsavel,
          ADD COLUMN localizacao VARCHAR(500) NULL AFTER resumo_servico
      `)
      await conn.end()
      res.json({ ok: true, message: 'Colunas resumo_servico e localizacao adicionadas a ordem_servico' })
    } else {
      await conn.end()
      res.json({ ok: true, message: 'Colunas já existiam — nenhuma alteração necessária' })
    }
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: assinatura eletrônica de contrato (ZapSign) ────────────────────
app.get('/run-migration-assinatura-zapsign', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const criadas: string[] = []

    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'empresa'
          AND COLUMN_NAME IN ('rep1_email','rep2_email')`,
    )
    const existentes = cols.map((c: any) => c.COLUMN_NAME)
    if (!existentes.includes('rep1_email')) {
      await conn.execute(`ALTER TABLE empresa ADD COLUMN rep1_email VARCHAR(150) NULL AFTER rep1_descricao`)
      criadas.push('empresa.rep1_email')
    }
    if (!existentes.includes('rep2_email')) {
      await conn.execute(`ALTER TABLE empresa ADD COLUMN rep2_email VARCHAR(150) NULL AFTER rep2_descricao`)
      criadas.push('empresa.rep2_email')
    }

    // Uma proposta pode ir para assinatura mais de uma vez (contrato refeito).
    // Guardamos todas e a tela mostra a mais recente.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS contrato_assinatura (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        proposta_id   INT NOT NULL,
        empresa_id    INT NOT NULL,
        provedor      VARCHAR(20) NOT NULL DEFAULT 'zapsign',
        doc_token     VARCHAR(100) NOT NULL,
        open_id       INT NULL,
        nome_documento VARCHAR(255) NULL,
        status        VARCHAR(30) NOT NULL DEFAULT 'pending',
        signatarios   JSON NULL,
        cancelada     TINYINT(1) NOT NULL DEFAULT 0,
        criado_por    INT NULL,
        criado_em     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        atualizado_em TIMESTAMP NULL,
        INDEX idx_contrato_ass_prop (proposta_id),
        INDEX idx_contrato_ass_emp  (empresa_id),
        UNIQUE KEY uk_contrato_ass_token (doc_token)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
    criadas.push('tabela contrato_assinatura (ou já existia)')
    await conn.end()
    res.json({ ok: true, criadas })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: alertas de OS por WhatsApp ─────────────────────────────────────
// Precisa saber QUEM avisar: o técnico responsável era só um nome em texto
// livre e a OS não registrava o autor. Agora há vínculo opcional com usuário
// (quem não é usuário do sistema continua valendo como texto).
app.get('/run-migration-os-notificacao', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const criadas: string[] = []

    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ordem_servico'
          AND COLUMN_NAME IN ('tecnico_responsavel_id','criado_por')`,
    )
    const existentes = cols.map((c: any) => c.COLUMN_NAME)
    if (!existentes.includes('tecnico_responsavel_id')) {
      await conn.execute(
        `ALTER TABLE ordem_servico ADD COLUMN tecnico_responsavel_id INT NULL AFTER tecnico_responsavel`,
      )
      criadas.push('ordem_servico.tecnico_responsavel_id')
    }
    if (!existentes.includes('criado_por')) {
      await conn.execute(`ALTER TABLE ordem_servico ADD COLUMN criado_por INT NULL`)
      criadas.push('ordem_servico.criado_por')
    }

    // Log do que foi disparado — sem isso não há como depurar "não chegou
    // mensagem" nem provar o que foi enviado.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_notificacao (
        id              INT AUTO_INCREMENT PRIMARY KEY,
        ordem_servico_id INT NOT NULL,
        empresa_id      INT NOT NULL,
        evento          VARCHAR(40) NOT NULL,
        mensagem        TEXT NOT NULL,
        destinatarios   JSON NULL,
        canal           VARCHAR(20) NOT NULL DEFAULT 'whatsapp',
        status          ENUM('enviada','parcial','falhou','sem_destinatario','desativado') NOT NULL,
        erro            TEXT NULL,
        criado_por      INT NULL,
        criado_em       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_os_notif_os  (ordem_servico_id),
        INDEX idx_os_notif_emp (empresa_id),
        INDEX idx_os_notif_dt  (criado_em)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
    criadas.push('tabela os_notificacao (ou já existia)')

    // Vincula o técnico ao usuário quando o nome bate exatamente — o resto
    // continua como texto e passa a ser escolhido na tela.
    // COLLATE explícito: usuario e ordem_servico foram criadas em momentos
    // diferentes e ficaram com colações distintas (utf8mb4_0900_ai_ci x
    // utf8mb4_unicode_ci) — comparar as duas sem isso dá "Illegal mix of
    // collations" e a migração inteira falha.
    const [r]: any = await conn.execute(`
      UPDATE ordem_servico o
        JOIN usuario u ON u.empresa_id = o.empresa_id
                      AND u.ativo = 1
                      AND LOWER(TRIM(u.nome)) COLLATE utf8mb4_unicode_ci
                        = LOWER(TRIM(o.tecnico_responsavel)) COLLATE utf8mb4_unicode_ci
         SET o.tecnico_responsavel_id = u.id
       WHERE o.tecnico_responsavel_id IS NULL
         AND o.tecnico_responsavel IS NOT NULL
         AND o.tecnico_responsavel <> ''
    `)
    await conn.end()
    res.json({
      ok: true,
      criadas,
      tecnicosVinculadosPorNome: r?.affectedRows ?? 0,
      observacao: 'Nenhuma OS perde dados: tecnico_responsavel (texto) continua intacto.',
    })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: responsável da proposta + log do alerta de vencimento ─────────
// Responsável é quem conduz a proposta junto ao cliente e recebe o WhatsApp na
// véspera e no dia do vencimento. Coluna separada de usuario_id/created_by
// (que continuam sendo "quem criou"): o responsável pode ser trocado depois.
// Propostas existentes herdam quem criou (decisão do usuário em 2026-10-29).
app.get('/run-migration-proposta-responsavel', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const criadas: string[] = []

    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposta' AND COLUMN_NAME = 'responsavel_id'`,
    )
    if (!cols.length) {
      await conn.execute(`ALTER TABLE proposta ADD COLUMN responsavel_id INT NULL AFTER usuario_id`)
      await conn.execute(`CREATE INDEX idx_proposta_responsavel ON proposta (responsavel_id)`)
      criadas.push('proposta.responsavel_id')
    }

    const [r]: any = await conn.execute(
      `UPDATE proposta SET responsavel_id = COALESCE(usuario_id, created_by) WHERE responsavel_id IS NULL`,
    )

    // Uma linha por (proposta, data de validade, véspera/dia): a UNIQUE é o que
    // impede reenvio quando a rotina roda de novo ou o servidor reinicia.
    // data_validade entra na chave para que prorrogar a proposta gere alertas
    // novos para a nova data.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS proposta_alerta_validade (
        id             INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id     INT NOT NULL,
        proposta_id    INT NOT NULL,
        data_validade  DATE NOT NULL,
        tipo           ENUM('vespera','dia') NOT NULL,
        responsavel_id INT NULL,
        mensagem       TEXT NULL,
        status         ENUM('enviada','falhou','sem_telefone','desativado') NOT NULL,
        erro           TEXT NULL,
        criado_em      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_prop_alerta (proposta_id, data_validade, tipo),
        INDEX idx_prop_alerta_dt (criado_em)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
    criadas.push('tabela proposta_alerta_validade (ou já existia)')

    await conn.end()
    res.json({ ok: true, criadas, responsavelPreenchidoComQuemCriou: r?.affectedRows ?? 0 })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: cria tabela os_anexo ───────────────────────────────────────────
app.get('/run-migration-os-anexo', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_anexo (
        id                INT AUTO_INCREMENT PRIMARY KEY,
        ordem_servico_id  INT NOT NULL,
        empresa_id        INT NOT NULL,
        nome              VARCHAR(255) NOT NULL,
        tipo_mime         VARCHAR(100) NOT NULL DEFAULT 'application/octet-stream',
        tamanho           INT NOT NULL DEFAULT 0,
        dados             MEDIUMBLOB NOT NULL,
        created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_os_anexo_os  (ordem_servico_id),
        INDEX idx_os_anexo_emp (empresa_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela os_anexo criada com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: cria tabela os_encerramento (termo de encerramento de OS,
//    assinado na tela do técnico ou registrado sem assinatura com motivo —
//    mesmo padrão BLOB de os_anexo) ───────────────────────────────────────────
app.get('/run-migration-os-encerramento', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_encerramento (
        id                    INT AUTO_INCREMENT PRIMARY KEY,
        ordem_servico_id      INT NOT NULL,
        empresa_id            INT NOT NULL,
        assinado              TINYINT NOT NULL DEFAULT 0,
        assinatura_imagem     MEDIUMBLOB,
        motivo_sem_assinatura VARCHAR(30),
        observacao            TEXT,
        nome_signatario       VARCHAR(150),
        documento_pdf         MEDIUMBLOB NOT NULL,
        usuario_id            INT NOT NULL,
        usuario_nome          VARCHAR(150) NOT NULL,
        created_at            TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_os_enc_os  (ordem_servico_id),
        INDEX idx_os_enc_emp (empresa_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela os_encerramento criada com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabela já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: ordem_servico.status nunca teve 'pendencia' no ENUM real do
//    banco, embora o schema Drizzle e o front (cor/rótulo) já assumissem que
//    existia — por isso "Pendência" nunca foi alcançável (updateStatus dava
//    "Data truncated for column 'status'"). Alarga o ENUM pra bater com o
//    schema; nenhuma linha existente usa esse valor, então é só ampliação ──
app.get('/run-migration-os-status-pendencia', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      ALTER TABLE ordem_servico
        MODIFY COLUMN status ENUM('aberta','em_execucao','pendencia','concluida','cancelada')
        NOT NULL DEFAULT 'aberta'
    `)
    await conn.end()
    res.json({ ok: true, message: "ENUM de ordem_servico.status agora inclui 'pendencia'" })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: checklist de execução da OS ─────────────────────────────────────
// Modelos por tipo de serviço (editáveis em Configurações) e itens por OS. Ao
// aplicar um modelo os itens são COPIADOS para a OS — editar o modelo depois
// não muda o que já foi executado/assinado.
app.get('/run-migration-os-checklist', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_checklist_modelo (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id  INT NOT NULL,
        nome        VARCHAR(100) NOT NULL,
        ativo       TINYINT NOT NULL DEFAULT 1,
        ordem       INT NOT NULL DEFAULT 0,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_ocm_emp (empresa_id)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_checklist_modelo_item (
        id              INT AUTO_INCREMENT PRIMARY KEY,
        modelo_id       INT NOT NULL,
        descricao       VARCHAR(300) NOT NULL,
        obrigatorio     TINYINT NOT NULL DEFAULT 0,
        unidade_medida  VARCHAR(20) NULL,
        ordem           INT NOT NULL DEFAULT 0,
        INDEX idx_ocmi_modelo (modelo_id)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS os_checklist_item (
        id                  INT AUTO_INCREMENT PRIMARY KEY,
        ordem_servico_id    INT NOT NULL,
        empresa_id          INT NOT NULL,
        modelo_id           INT NULL,
        grupo               VARCHAR(100) NOT NULL,
        descricao           VARCHAR(300) NOT NULL,
        obrigatorio         TINYINT NOT NULL DEFAULT 0,
        unidade_medida      VARCHAR(20) NULL,
        ordem               INT NOT NULL DEFAULT 0,
        status              ENUM('pendente','feito','nao_aplica') NOT NULL DEFAULT 'pendente',
        valor_medido        VARCHAR(100) NULL,
        justificativa       TEXT NULL,
        anexo_id            INT NULL,
        concluido_por       INT NULL,
        concluido_por_nome  VARCHAR(150) NULL,
        concluido_em        DATETIME NULL,
        created_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_oci_os (ordem_servico_id),
        INDEX idx_oci_emp (empresa_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabelas de checklist de OS criadas (os_checklist_modelo, os_checklist_modelo_item, os_checklist_item)' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: conciliação bancária (Etapa 2) ─────────────────────────────────
// Cada linha do extrato vira registro próprio (fin_extrato_linha) e a ligação
// com o AGF fica em fin_conciliacao — N:N, porque 1 PIX pode pagar 2 parcelas
// e 2 PIX (limite diário) podem pagar 1. Importar extrato NÃO cria lançamento:
// a linha entra pendente e só some da fila quando conciliada/ignorada.
app.get('/run-migration-fin-conciliacao', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_extrato_lote (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id    INT NOT NULL,
        conta_id      INT NOT NULL,
        arquivo       VARCHAR(200) NULL,
        periodo_ini   DATE NULL,
        periodo_fim   DATE NULL,
        saldo_banco   DECIMAL(12,2) NULL,
        data_saldo    DATE NULL,
        total_linhas  INT NOT NULL DEFAULT 0,
        novas_linhas  INT NOT NULL DEFAULT 0,
        usuario_nome  VARCHAR(150) NULL,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fel_conta (empresa_id, conta_id)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_extrato_linha (
        id                  INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id          INT NOT NULL,
        conta_id            INT NOT NULL,
        lote_id             INT NULL,
        fitid               VARCHAR(220) NOT NULL,
        data                DATE NOT NULL,
        valor               DECIMAL(12,2) NOT NULL,
        descricao           VARCHAR(500) NOT NULL,
        status              ENUM('pendente','conciliado','ignorado') NOT NULL DEFAULT 'pendente',
        observacao          VARCHAR(300) NULL,
        conciliado_por_nome VARCHAR(150) NULL,
        conciliado_em       DATETIME NULL,
        created_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_linha_conta_fitid (conta_id, fitid),
        INDEX idx_linha_status (empresa_id, conta_id, status, data)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_conciliacao (
        id                INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id        INT NOT NULL,
        linha_id          INT NOT NULL,
        parcela_id        INT NULL,
        transferencia_id  INT NULL,
        valor             DECIMAL(12,2) NOT NULL,
        usuario_nome      VARCHAR(150) NULL,
        created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_conc_linha (linha_id),
        INDEX idx_conc_parcela (parcela_id)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_extrato_regra (
        id               INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id       INT NOT NULL,
        padrao           VARCHAR(120) NOT NULL,
        sinal            ENUM('C','D') NOT NULL,
        plano_contas_id  INT NULL,
        centro_custo_id  INT NULL,
        pessoa_id        INT NULL,
        descricao        VARCHAR(200) NULL,
        ativo            TINYINT NOT NULL DEFAULT 1,
        created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_regra_emp (empresa_id)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_pessoa_alias (
        id          INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id  INT NOT NULL,
        pessoa_id   INT NOT NULL,
        alias       VARCHAR(150) NOT NULL,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_alias (empresa_id, alias)
      )
    `)
    const [cols]: any = await conn.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fin_conta_bancaria' AND COLUMN_NAME = 'data_saldo_inicial'`,
    )
    if (!(cols as any[]).length) {
      await conn.execute(`ALTER TABLE fin_conta_bancaria ADD COLUMN data_saldo_inicial DATE NULL AFTER saldo_inicial`)
    }
    // Regra padrão: tarifa de cobrança é debitada à parte no Sicoob.
    const [empresas]: any = await conn.execute(`SELECT DISTINCT empresa_id FROM fin_conta_bancaria`)
    for (const e of empresas as any[]) {
      const [planoTarifa]: any = await conn.execute(
        `SELECT id FROM fin_plano_contas WHERE empresa_id = ? AND ativo = 1 AND (nome LIKE '%Tarifa%' OR nome LIKE '%Encargos Banc%') ORDER BY id LIMIT 1`,
        [e.empresa_id],
      )
      const [ja]: any = await conn.execute(`SELECT id FROM fin_extrato_regra WHERE empresa_id = ? AND padrao = 'TARIFA COBRAN' LIMIT 1`, [e.empresa_id])
      if (!(ja as any[]).length) {
        await conn.execute(
          `INSERT INTO fin_extrato_regra (empresa_id, padrao, sinal, plano_contas_id, descricao) VALUES (?, 'TARIFA COBRAN', 'D', ?, 'Tarifa de cobrança (boleto)')`,
          [e.empresa_id, (planoTarifa as any[])[0]?.id ?? null],
        )
      }
    }
    await conn.end()
    res.json({ ok: true, message: 'Tabelas de conciliação criadas (fin_extrato_lote, fin_extrato_linha, fin_conciliacao, fin_extrato_regra, fin_pessoa_alias) + fin_conta_bancaria.data_saldo_inicial' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Migração: desconto no fechamento da proposta — condicao_comercial ganha
//    valor_original (snapshot do valor ofertado), desconto e mostrar_desconto,
//    pra dar desconto na hora de fechar sem sobrescrever o valor inicial ───────
app.get('/run-migration-condicao-desconto', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      ALTER TABLE condicao_comercial
        ADD COLUMN valor_original DECIMAL(10,2) NULL AFTER de_fechamento,
        ADD COLUMN desconto DECIMAL(10,2) NOT NULL DEFAULT 0 AFTER valor_original,
        ADD COLUMN mostrar_desconto TINYINT(1) NOT NULL DEFAULT 1 AFTER desconto
    `)
    await conn.end()
    res.json({ ok: true, message: 'Colunas de desconto adicionadas a condicao_comercial' })
  } catch (e: any) {
    if (e.code === 'ER_DUP_FIELDNAME') {
      res.json({ ok: true, message: 'Colunas já existiam' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: cliente_energia_solar (config técnica) + relatorio_energia_gerado
//    (histórico mensal, com o .pptx em MEDIUMBLOB — fora do schema Drizzle, mesmo
//    padrão de os_anexo) ─────────────────────────────────────────────────────
app.get('/run-migration-relatorio-energia-config', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS cliente_energia_solar (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        cliente_id    INT NOT NULL UNIQUE,
        empresa_id    INT NOT NULL,
        potencia_kwp  VARCHAR(20) NOT NULL,
        nome_l1       VARCHAR(100),
        nome_l2       VARCHAR(100),
        nome_l3       VARCHAR(100),
        nome_l4       VARCHAR(100),
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at    TIMESTAMP NULL,
        INDEX idx_ces_empresa (empresa_id)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS relatorio_energia_gerado (
        id               INT AUTO_INCREMENT PRIMARY KEY,
        cliente_id       INT NOT NULL,
        empresa_id       INT NOT NULL,
        referencia_mes   DATE NOT NULL,
        arquivo_nome     VARCHAR(255) NOT NULL,
        arquivo_tamanho  INT NOT NULL,
        arquivo_dados    MEDIUMBLOB NOT NULL,
        gerado_por       INT,
        created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_cliente_mes (cliente_id, referencia_mes),
        INDEX idx_reg_empresa (empresa_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabelas cliente_energia_solar e relatorio_energia_gerado criadas com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabelas já existiam' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: moove_estacao (cadastro estação→cliente + comissão) +
//    moove_relatorio_gerado (histórico, .xlsx em MEDIUMBLOB — mesmo padrão de
//    relatorio_energia_gerado/os_anexo) ─────────────────────────────────────
app.get('/run-migration-moove', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS moove_estacao (
        id                        INT AUTO_INCREMENT PRIMARY KEY,
        nome_estacao              VARCHAR(255) NOT NULL,
        cliente_id                INT NOT NULL,
        empresa_id                INT NOT NULL,
        local                     VARCHAR(255),
        comissao_atom_percentual  DECIMAL(5,2) NOT NULL DEFAULT 10.00,
        created_at                TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at                TIMESTAMP NULL,
        UNIQUE KEY uq_empresa_estacao (empresa_id, nome_estacao),
        INDEX idx_me_cliente (cliente_id)
      )
    `)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS moove_relatorio_gerado (
        id               INT AUTO_INCREMENT PRIMARY KEY,
        cliente_id       INT NOT NULL,
        empresa_id       INT NOT NULL,
        tipo             VARCHAR(20) NOT NULL DEFAULT 'interno_xlsx',
        periodo_inicio   DATE,
        periodo_fim      DATE,
        arquivo_nome     VARCHAR(255) NOT NULL,
        arquivo_tamanho  INT NOT NULL,
        arquivo_dados    MEDIUMBLOB NOT NULL,
        gerado_por       INT,
        created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_mrg_empresa (empresa_id),
        INDEX idx_mrg_cliente (cliente_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabelas moove_estacao e moove_relatorio_gerado criadas com sucesso' })
  } catch (e: any) {
    if (e.code === 'ER_TABLE_EXISTS_ERROR') {
      res.json({ ok: true, message: 'Tabelas já existiam' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: moove_relatorio_gerado passa a ter coluna `tipo` (cliente_pdf
//    vs interno_xlsx) — cria a coluna se a tabela já existia sem ela ─────────
app.get('/run-migration-moove-tipo-relatorio', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      ALTER TABLE moove_relatorio_gerado
        ADD COLUMN tipo VARCHAR(20) NOT NULL DEFAULT 'interno_xlsx' AFTER empresa_id
    `)
    await conn.end()
    res.json({ ok: true, message: 'Coluna tipo adicionada a moove_relatorio_gerado' })
  } catch (e: any) {
    if (e.code === 'ER_DUP_FIELDNAME') {
      res.json({ ok: true, message: 'Coluna já existia' })
    } else {
      res.status(500).json({ ok: false, error: e.message })
    }
  }
})

// ── Migração: novo tipo 'TRANSFERENCIA' em fin_plano_contas + reclassifica
//    lançamentos de transferência entre contas próprias e resgates de aplicação
//    que estavam entrando como receita comum, distorcendo o DRE ─────────────────
app.get('/run-migration-fin-plano-transferencia', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)

    await conn.execute(`
      ALTER TABLE fin_plano_contas
        MODIFY COLUMN tipo ENUM('RECEITA','DESPESA','FINANCEIRO','TRANSFERENCIA') NOT NULL
    `)

    // Plano "Transferência de Recursos" (id 44) deixa de ser RECEITA — passa a
    // ser TRANSFERENCIA, um tipo que fica de fora do cálculo de resultado do DRE.
    await conn.execute(`UPDATE fin_plano_contas SET tipo = 'TRANSFERENCIA' WHERE id = 44`)

    // Lançamentos de "TRANSFERÊNCIA DE RECURSOS" que caíram em planos errados
    // (Outras Receitas / Investimentos) por causa de categorização automática —
    // move todos para o plano correto (44), agora corretamente excluído do DRE.
    await conn.execute(
      `UPDATE fin_titulo SET plano_contas_id = 44 WHERE id IN (277,300,369,1379,1094,1146,1372,1378)`
    )

    // Resgates de CDB/RDC que caíram em plano de receita comum — move para
    // "Investimentos" (tipo FINANCEIRO), consistente com os demais resgates.
    await conn.execute(
      `UPDATE fin_titulo SET plano_contas_id = 35 WHERE id IN (592,325,1351)`
    )

    // "PARCELA DE SERVIÇO" que tinha caído por engano no plano de transferências —
    // é receita de serviço de verdade, devolve para o plano correto.
    await conn.execute(`UPDATE fin_titulo SET plano_contas_id = 3 WHERE id = 871`)

    await conn.end()
    res.json({ ok: true, message: 'Tipo TRANSFERENCIA criado e lançamentos históricos reclassificados' })
  } catch (e: any) {
    console.error(e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Upload de anexo em OS ─────────────────────────────────────────────────────
const uploadAnexo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB
  fileFilter: (_, file, cb) => {
    const allowed = ['image/jpeg','image/png','image/webp','image/gif','application/pdf']
    cb(null, allowed.includes(file.mimetype))
  },
})

app.post('/os/:osId/anexo', uploadAnexo.single('arquivo'), async (req, res) => {
  try {
    const osId = parseInt(req.params.osId)
    if (!req.file) { res.status(400).json({ ok: false, error: 'Arquivo não enviado ou tipo não permitido (JPG, PNG, PDF)' }); return }

    // Autentica via JWT (mesmo padrão do createContext)
    const token = (req.headers.authorization ?? '').replace('Bearer ', '').trim()
    if (!token) { res.status(401).json({ ok: false, error: 'Não autorizado' }); return }

    let empresaId: number | undefined
    let autorId = 0
    let autorNome = ''
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf-8'))
      empresaId = payload.empresaId
      autorId = payload.userId ?? 0
      autorNome = payload.nome ?? ''
    } catch { /* token inválido */ }
    if (!empresaId) { res.status(401).json({ ok: false, error: 'Token inválido' }); return }

    // Fotos de campo chegam em resolução original do celular (facilmente 3-5MB cada)
    // e o volume de disco do MySQL é fixo — sem compressão, poucas dezenas de fotos
    // enchem o banco e travam gravações em TODAS as tabelas (não só anexos). Redimensiona
    // para no máximo 1600px no lado maior e recomprime em JPEG — resolução suficiente para
    // conferência/zoom, ~85% menor que o arquivo original. PDF passa direto (não é imagem).
    let dados = req.file.buffer
    let tipoMime = req.file.mimetype
    let nomeFinal = req.file.originalname
    if (tipoMime.startsWith('image/') && tipoMime !== 'image/gif') {
      try {
        const sharp = (await import('sharp')).default
        dados = await sharp(req.file.buffer)
          .rotate() // aplica orientação EXIF antes de descartar os metadados
          .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 78, mozjpeg: true })
          .toBuffer()
        tipoMime = 'image/jpeg'
        nomeFinal = nomeFinal.replace(/\.[^.]+$/, '') + '.jpg'
      } catch (compressErr) {
        console.error('Falha ao comprimir imagem, salvando original:', compressErr)
      }
    }

    const mysql2 = await import('mysql2/promise')
    const conn   = await mysql2.createConnection(process.env.DATABASE_URL!)

    // Verifica que a OS pertence à empresa
    const [osRows]: any = await conn.execute(
      `SELECT id FROM ordem_servico WHERE id = ? AND empresa_id = ? LIMIT 1`,
      [osId, empresaId],
    )
    if (!(osRows as any[]).length) {
      await conn.end()
      res.status(404).json({ ok: false, error: 'OS não encontrada' })
      return
    }

    await conn.execute(
      `INSERT INTO os_anexo (ordem_servico_id, empresa_id, nome, tipo_mime, tamanho, dados)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [osId, empresaId, nomeFinal, tipoMime, dados.length, dados],
    )
    const [idRow]: any = await conn.execute('SELECT LAST_INSERT_ID() AS id')
    const id = (idRow as any[])[0]?.id
    await conn.end()

    // Alerta à equipe — "Fulano incluiu N fotos na OS X". Agrupado: um upload
    // de várias fotos vira uma mensagem só (ver osNotificacao.ts).
    notificarOsAgrupado(
      { usuarioId: autorId, usuarioNome: autorNome, empresaId },
      osId, 'anexo', tipoMime.startsWith('image/') ? 'foto' : 'anexo',
    )

    res.json({ ok: true, id, nome: nomeFinal, tipoMime, tamanho: dados.length })
  } catch (e: any) {
    console.error('Erro upload anexo OS:', e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ── Servir arquivo de anexo ───────────────────────────────────────────────────
app.get('/os-anexo/:id', async (req, res) => {
  try {
    const id     = parseInt(req.params.id)
    const rawToken = (req.headers.authorization ?? '').replace('Bearer ', '').trim()
                  || (req.query.token as string ?? '')

    let empresaId: number | undefined
    try {
      const payload = JSON.parse(Buffer.from(rawToken.split('.')[1], 'base64').toString('utf-8'))
      empresaId = payload.empresaId
    } catch { /* token inválido */ }
    if (!empresaId) { res.status(401).send('Não autorizado'); return }

    const mysql2 = await import('mysql2/promise')
    const conn   = await mysql2.createConnection(process.env.DATABASE_URL!)

    const [rows]: any = await conn.execute(
      `SELECT nome, tipo_mime, tamanho, dados FROM os_anexo
       WHERE id = ? AND empresa_id = ? LIMIT 1`,
      [id, empresaId],
    )
    await conn.end()

    const file = (rows as any[])[0]
    if (!file) { res.status(404).send('Arquivo não encontrado'); return }

    const download = req.query.download === '1'
    res.setHeader('Content-Type', file.tipo_mime)
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${encodeURIComponent(file.nome)}"`)
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.send(file.dados)
  } catch (e: any) {
    res.status(500).send('Erro: ' + e.message)
  }
})

// ── AGF: anexos de lançamento (comprovante, boleto, nota fiscal…) ─────────────
// Mesmo padrão de os_anexo: binário em MEDIUMBLOB, lido/gravado com SQL cru,
// fora do schema Drizzle. Ligado ao título (lançamento); parcela_id opcional
// diz a que parcela o arquivo se refere (ex.: comprovante anexado na baixa).
app.get('/run-migration-fin-anexo', async (_, res) => {
  try {
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fin_anexo (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id    INT NOT NULL,
        titulo_id     INT NOT NULL,
        parcela_id    INT NULL,
        categoria     VARCHAR(40) NOT NULL DEFAULT 'outro',
        nome          VARCHAR(255) NOT NULL,
        tipo_mime     VARCHAR(100) NOT NULL DEFAULT 'application/octet-stream',
        tamanho       INT NOT NULL DEFAULT 0,
        dados         MEDIUMBLOB NOT NULL,
        usuario_id    INT NULL,
        usuario_nome  VARCHAR(150) NULL,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_fin_anexo_titulo (titulo_id),
        INDEX idx_fin_anexo_emp    (empresa_id)
      )
    `)
    await conn.end()
    res.json({ ok: true, message: 'Tabela fin_anexo criada (ou já existia)' })
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

const CATEGORIAS_FIN_ANEXO = ['comprovante', 'boleto', 'nota_fiscal', 'recibo', 'contrato', 'outro']
const uploadFinAnexo = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8', // nome com acento chega certo (padrão do busboy é latin1)
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB
  fileFilter: (_, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'application/xml', 'text/xml']
    cb(null, allowed.includes(file.mimetype))
  },
})

/** Lê empresa/usuário do token (mesmo padrão — só decodifica — das outras rotas cruas). */
function lerTokenFin(req: express.Request): { empresaId?: number; usuarioId: number; nome: string } {
  const raw = (req.headers.authorization ?? '').replace('Bearer ', '').trim() || String(req.query.token ?? '')
  try {
    const p = JSON.parse(Buffer.from(raw.split('.')[1], 'base64').toString('utf-8'))
    return { empresaId: p.empresaId, usuarioId: p.userId ?? 0, nome: p.nome ?? '' }
  } catch { return { usuarioId: 0, nome: '' } }
}

app.post('/fin/titulo/:tituloId/anexo', uploadFinAnexo.single('arquivo'), async (req, res) => {
  try {
    const tituloId = parseInt(req.params.tituloId)
    const { empresaId, usuarioId, nome: usuarioNome } = lerTokenFin(req)
    if (!empresaId) { res.status(401).json({ ok: false, error: 'Não autorizado' }); return }
    if (!req.file) { res.status(400).json({ ok: false, error: 'Arquivo não enviado ou tipo não permitido (JPG, PNG, PDF, XML)' }); return }

    const categoria = CATEGORIAS_FIN_ANEXO.includes(String(req.body?.categoria)) ? String(req.body.categoria) : 'outro'
    const parcelaId = req.body?.parcelaId ? parseInt(req.body.parcelaId) : null

    // Foto de celular chega com 3-5 MB; o volume do MySQL é fixo (ver upload da OS).
    let dados = req.file.buffer
    let tipoMime = req.file.mimetype
    let nomeFinal = req.file.originalname
    if (tipoMime.startsWith('image/') && tipoMime !== 'image/gif') {
      try {
        const sharp = (await import('sharp')).default
        dados = await sharp(req.file.buffer)
          .rotate()
          .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82, mozjpeg: true })
          .toBuffer()
        tipoMime = 'image/jpeg'
        nomeFinal = nomeFinal.replace(/\.[^.]+$/, '') + '.jpg'
      } catch (err) {
        console.error('Falha ao comprimir imagem do anexo AGF, salvando original:', err)
      }
    }

    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    try {
      const [tRows]: any = await conn.execute(
        `SELECT id FROM fin_titulo WHERE id = ? AND empresa_id = ? LIMIT 1`, [tituloId, empresaId])
      if (!tRows.length) { res.status(404).json({ ok: false, error: 'Lançamento não encontrado' }); return }
      if (parcelaId) {
        const [pRows]: any = await conn.execute(
          `SELECT id FROM fin_parcela WHERE id = ? AND titulo_id = ? LIMIT 1`, [parcelaId, tituloId])
        if (!pRows.length) { res.status(400).json({ ok: false, error: 'Parcela não pertence a este lançamento' }); return }
      }
      const [ins]: any = await conn.execute(
        `INSERT INTO fin_anexo (empresa_id, titulo_id, parcela_id, categoria, nome, tipo_mime, tamanho, dados, usuario_id, usuario_nome)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [empresaId, tituloId, parcelaId, categoria, nomeFinal, tipoMime, dados.length, dados, usuarioId || null, usuarioNome || null])
      await conn.execute(
        `INSERT INTO fin_auditoria (empresa_id, usuario_id, usuario_nome, acao, entidade, entidade_id, dados_depois)
         VALUES (?, ?, ?, 'CREATE', 'fin_anexo', ?, ?)`,
        [empresaId, usuarioId || null, usuarioNome || null, ins.insertId,
         JSON.stringify({ tituloId, parcelaId, categoria, nome: nomeFinal, tamanho: dados.length })])
      res.json({ ok: true, id: ins.insertId, nome: nomeFinal, tipoMime, tamanho: dados.length })
    } finally {
      await conn.end()
    }
  } catch (e: any) {
    console.error('Erro upload anexo AGF:', e)
    res.status(500).json({ ok: false, error: e.message })
  }
})

app.get('/fin-anexo/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const { empresaId } = lerTokenFin(req)
    if (!empresaId) { res.status(401).send('Não autorizado'); return }
    const mysql2 = await import('mysql2/promise')
    const conn = await mysql2.createConnection(process.env.DATABASE_URL!)
    const [rows]: any = await conn.execute(
      `SELECT nome, tipo_mime, dados FROM fin_anexo WHERE id = ? AND empresa_id = ? LIMIT 1`, [id, empresaId])
    await conn.end()
    const file = rows[0]
    if (!file) { res.status(404).send('Arquivo não encontrado'); return }
    const download = req.query.download === '1'
    res.setHeader('Content-Type', file.tipo_mime)
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.nome)}`)
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.send(file.dados)
  } catch (e: any) {
    res.status(500).send('Erro: ' + e.message)
  }
})

// ── Servir PDF do termo de encerramento de OS ─────────────────────────────────
app.get('/os-encerramento/:id/pdf', async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const rawToken = (req.headers.authorization ?? '').replace('Bearer ', '').trim()
                  || (req.query.token as string ?? '')

    let empresaId: number | undefined
    try {
      const payload = JSON.parse(Buffer.from(rawToken.split('.')[1], 'base64').toString('utf-8'))
      empresaId = payload.empresaId
    } catch { /* token inválido */ }
    if (!empresaId) { res.status(401).send('Não autorizado'); return }

    const mysql2 = await import('mysql2/promise')
    const conn   = await mysql2.createConnection(process.env.DATABASE_URL!)

    const [rows]: any = await conn.execute(
      `SELECT os.numero AS os_numero, e.documento_pdf
       FROM os_encerramento e
       JOIN ordem_servico os ON os.id = e.ordem_servico_id
       WHERE e.id = ? AND e.empresa_id = ? LIMIT 1`,
      [id, empresaId],
    )
    await conn.end()

    const row = (rows as any[])[0]
    if (!row) { res.status(404).send('Documento não encontrado'); return }

    const download = req.query.download === '1'
    const nome = `Encerramento-${row.os_numero}.pdf`
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${encodeURIComponent(nome)}"`)
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.send(row.documento_pdf)
  } catch (e: any) {
    res.status(500).send('Erro: ' + e.message)
  }
})

async function main() {
  await testConnection()
  app.listen(PORT, () => {
    console.log(`\n🚀 Atom Tech API → http://localhost:${PORT}`)
    console.log(`   tRPC: http://localhost:${PORT}/trpc\n`)
    iniciarMonitorWhatsapp()
    iniciarAlertaValidadeProposta()
  })
}

main().catch(err => { console.error(err); process.exit(1) })
export type { AppRouter } from './routers'
