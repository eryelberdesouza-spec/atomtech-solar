import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import { trpc } from '../../lib/trpc'
import { useIsMobile } from '../../hooks/useIsMobile'
import {
  formatCurrency, formatKwh, formatKwp,
  formatPayback, formatDate, formatPct,
} from '../../lib/utils'
import {
  Btn, Badge, Card, Tabs, Spinner, Toggle,
  EmptyState, PageWrapper, C, Input, Select, TextareaNegrito,
} from '../../components/ui'
import { ResponsavelPropostaSelect } from '../../components/ResponsavelPropostaSelect'

// Mesma tabela de apps/api/src/lib/itensCusto.ts. Renomeados em 2026-12-14:
// dois itens se chamavam "projeto de engenharia" e eram coisas diferentes.
// Propostas antigas guardam o nome antigo no banco — a tela mostra o novo.
function classificarItemCusto(descricao: string | null | undefined): string {
  const d = (descricao ?? '').trim()
  if (d.toLowerCase().includes('kit')) return 'kit'
  if (d.startsWith('Instalação dos Módulos')) return 'instalacaoModulos'
  if (d.startsWith('Instalação do Inversor')) return 'instalacaoInversor'
  if (d === 'Custo de Projeto de Engenharia' || d === 'Projeto e Homologação') return 'homologacao'
  if (d.startsWith('Custo Administrativo')) return 'administrativo'
  if (d === 'Projeto de Engenharia' || d === 'Materiais e Ferramental de Instalação') return 'materiais'
  return 'outro'
}
function nomeItemCusto(descricao: string): string {
  const tipo = classificarItemCusto(descricao)
  if (tipo === 'homologacao') return 'Projeto e Homologação'
  if (tipo === 'materiais') return 'Materiais e Ferramental de Instalação'
  return descricao
}
import { abrirPdfNoNavegador, gerarHTML } from '../../lib/gerarPdfBrowser'
import { abrirPdfServicoNoNavegador, gerarHtmlServico } from '../../lib/gerarPdfServicoBrowser'
import { baixarPdfDoServidor, baixarContratoDoServidor, enviarContratoParaAssinatura, nomeArquivoDocumento } from '../../lib/baixarPdfServidor'
import { abrirContratoNoNavegador, gerarHtmlContrato } from '../../lib/gerarContratoBrowser'
import { abrirContratoServicoNoNavegador, gerarHtmlContratoServico } from '../../lib/gerarContratoServicoBrowser'

const TABS_SOLAR = [
  { id: 'dimensionamento', label: 'Dimensionamento' },
  { id: 'financeiro',      label: 'Análise Financeira' },
  { id: 'precificacao',    label: 'Precificação' },
  { id: 'pagamento',       label: 'Condições Comerciais' },
  { id: 'blocos',          label: 'Blocos da Proposta' },
]

const TABS_SERVICO = [
  { id: 'itens',    label: 'Itens do Serviço' },
  { id: 'pagamento', label: 'Condições Comerciais' },
  { id: 'blocos',    label: 'Blocos da Proposta' },
]

// ─── PILL BADGE ──────────────────────────────────────────────────────
function Pill({ children, color }: { children: React.ReactNode; color?: string }) {
  const c = color ?? C.accent
  return (
    <span style={{
      background: `${c}15`, color: c, border: `1px solid ${c}30`,
      borderRadius: 6, padding: '2px 9px', fontSize: 12, fontWeight: 600,
    }}>{children}</span>
  )
}

// ─── KPI CARD ────────────────────────────────────────────────────────
// Explica em palavras o "% de compensação" (geração anual ÷ consumo anual)
function textoCoberturaConsumo(pct: number): string {
  if (!isFinite(pct) || pct <= 0) return ''
  if (pct >= 100.5) return `gera ${Math.round(pct - 100)}% a mais que o consumo no ano`
  if (pct >= 99.5)  return 'gera no ano o mesmo que o cliente consome'
  return `gera ${Math.round(pct)}% do consumo anual`
}

function KpiCard({ label, value, color, icon, large, sub, hint }: { label: string; value: string; color: string; icon: string; large?: boolean; sub?: string; hint?: string }) {
  return (
    <div style={{
      background: C.dark, borderRadius: 12, padding: large ? '16px 20px' : '12px 16px',
      border: `1px solid ${C.darkBorder}`,
      borderLeft: `3px solid ${color}`,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
        <span style={{ fontSize: 13 }}>{icon}</span>
        <p style={{ color: C.textDim, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.07em', margin: 0, fontWeight: 600 }}>{label}</p>
      </div>
      <p style={{ color, fontSize: large ? 22 : 17, fontWeight: 800, margin: 0, fontFamily: 'monospace', lineHeight: 1 }}>{value}</p>
      {sub && <p title={hint} style={{ color: C.textMuted, fontSize: 11, margin: '6px 0 0', lineHeight: 1.3, cursor: hint ? 'help' : undefined }}>{sub}</p>}
    </div>
  )
}

const TIPO_SISTEMA_OPTIONS = [
  { value: 'on_grid',  label: 'On-Grid (conectado à rede)' },
  { value: 'hibrido',  label: 'Híbrido (rede + baterias)'  },
  { value: 'off_grid', label: 'Off-Grid (isolado)'         },
]

// Módulo e inversor têm campos próprios em Parâmetros Técnicos porque alimentam
// o cálculo de geração. Estes são descritivos: entram na lista técnica do PDF e
// na composição do kit no contrato, sem mexer no dimensionamento nem no preço.
const TIPOS_ITEM_KIT = [
  { value: 'bateria',    label: '🔋 Bateria'                  },
  { value: 'wallbox',    label: '🔌 Carregador veicular (wallbox)' },
  { value: 'otimizador', label: '⚙️ Otimizador de potência'   },
  { value: 'estrutura',  label: '🔩 Estrutura de fixação'     },
  { value: 'cabo',       label: '🧵 Cabeamento'               },
  { value: 'outros',     label: '📦 Outro item'               },
]
const LABEL_ITEM_KIT: Record<string, string> = {
  modulo: 'Módulos', inversor: 'Inversor', microinversor: 'Microinversor',
  otimizador: 'Otimizador de potência', estrutura: 'Estrutura de fixação',
  cabo: 'Cabeamento', bateria: 'Bateria', wallbox: 'Carregador veicular (wallbox)',
  outros: 'Item adicional',
}
const ITEM_VAZIO = { tipo: 'bateria', fabricante: '', modelo: '', quantidade: 1, potenciaWp: 0, capacidadeKwh: 0, garantiaAnos: 0 }

function ItensAdicionaisKit({ equips, propostaId, tipoSistema }: any) {
  const utils = trpc.useUtils()
  const [form, setForm] = useState<any>(ITEM_VAZIO)
  const [aberto, setAberto] = useState(false)
  const [editandoId, setEditandoId] = useState<number | null>(null)

  const onOk = () => {
    utils.proposta.byId.invalidate({ id: propostaId })
    setAberto(false); setEditandoId(null); setForm(ITEM_VAZIO)
  }
  const onErr = (e: any) => alert('Erro: ' + e.message)
  const adicionar = (trpc as any).proposta.adicionarEquipamento.useMutation({ onSuccess: onOk, onError: onErr })
  const atualizar = (trpc as any).proposta.atualizarEquipamento.useMutation({ onSuccess: onOk, onError: onErr })
  const remover   = (trpc as any).proposta.removerEquipamento.useMutation({
    onSuccess: () => utils.proposta.byId.invalidate({ id: propostaId }), onError: onErr,
  })

  const estruturais = ['modulo', 'inversor', 'microinversor']
  const adicionais = (equips ?? []).filter((e: any) => !estruturais.includes(e.tipo))
  const temBateria = adicionais.some((e: any) => e.tipo === 'bateria')
  const precisaBateria = tipoSistema === 'hibrido' || tipoSistema === 'off_grid'

  const ehBateria = form.tipo === 'bateria'
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }))

  const abrirEdicao = (it: any) => {
    setForm({
      tipo: it.tipo, fabricante: it.fabricante ?? '', modelo: it.modelo ?? '',
      quantidade: it.quantidade ?? 1,
      potenciaWp: it.potenciaWp ?? 0,
      capacidadeKwh: Number(it.capacidadeKwh ?? 0),
      garantiaAnos: it.garantiaAnos ?? 0,
    })
    setEditandoId(it.id); setAberto(true)
  }

  const salvar = () => {
    const base = {
      fabricante: form.fabricante || undefined,
      modelo: form.modelo || undefined,
      quantidade: Number(form.quantidade) || 1,
      potenciaWp: !ehBateria && Number(form.potenciaWp) > 0 ? Math.round(Number(form.potenciaWp) * 1000) : undefined,
      capacidadeKwh: ehBateria && Number(form.capacidadeKwh) > 0 ? Number(form.capacidadeKwh) : undefined,
      garantiaAnos: Number(form.garantiaAnos) > 0 ? Number(form.garantiaAnos) : undefined,
    }
    if (editandoId) atualizar.mutate({ id: editandoId, propostaId, ...base })
    else adicionar.mutate({ propostaId, tipo: form.tipo, ...base })
  }

  const especificacao = (it: any) =>
    Number(it.capacidadeKwh) > 0 ? `${Number(it.capacidadeKwh)} kWh`
      : it.potenciaWp ? `${(it.potenciaWp / 1000).toFixed(1)} kW` : '—'

  return (
    <Card style={{ padding: '16px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 14 }}>🧩</span>
          <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: 0 }}>Itens adicionais do kit</p>
        </div>
        {!aberto && (
          <Btn size="sm" variant="ghost" onClick={() => { setForm(ITEM_VAZIO); setEditandoId(null); setAberto(true) }}>
            + Adicionar item
          </Btn>
        )}
      </div>

      {precisaBateria && !temBateria && (
        <div style={{
          background: `${C.solar}10`, border: `1px solid ${C.solar}35`, borderRadius: 10,
          padding: '10px 14px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10,
        }}>
          <span style={{ fontSize: 15 }}>🔋</span>
          <p style={{ color: C.textDim, fontSize: 12, margin: 0 }}>
            Sistema <strong>{tipoSistema === 'hibrido' ? 'híbrido' : 'off-grid'}</strong> sem bateria cadastrada.
            Se o fornecimento inclui o banco de baterias, adicione o item; se ficar para depois, pode seguir sem ele.
          </p>
        </div>
      )}

      {adicionais.length === 0 && !aberto && (
        <p style={{ color: C.textDim, fontSize: 12, margin: 0 }}>
          Nenhum item além de módulos e inversor. Use <strong>+ Adicionar item</strong> para incluir
          bateria, wallbox, estrutura ou qualquer outro componente do fornecimento.
        </p>
      )}

      {adicionais.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: aberto ? 14 : 0 }}>
          {adicionais.map((it: any) => (
            <div key={it.id} style={{
              display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
              padding: '10px 14px', borderRadius: 9, background: C.dark, border: `1px solid ${C.darkBorder}`,
            }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: '0 0 2px' }}>
                  {LABEL_ITEM_KIT[it.tipo] ?? it.tipo}
                </p>
                <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>
                  {[it.fabricante, it.modelo].filter(Boolean).join(' — ') || 'Sem fabricante/modelo'}
                </p>
              </div>
              <Pill color={C.accent}>{it.quantidade}x</Pill>
              <Pill color={C.green}>{especificacao(it)}</Pill>
              <Pill color={C.textMuted}>{it.garantiaAnos ? `${it.garantiaAnos} anos` : 'sem garantia'}</Pill>
              <Btn size="sm" variant="ghost" onClick={() => abrirEdicao(it)}>✏️</Btn>
              <Btn size="sm" variant="ghost"
                onClick={() => { if (confirm(`Remover ${LABEL_ITEM_KIT[it.tipo] ?? it.tipo} do kit?`)) remover.mutate({ id: it.id, propostaId }) }}>
                🗑
              </Btn>
            </div>
          ))}
        </div>
      )}

      {aberto && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 12, borderTop: `1px solid ${C.darkBorder}60` }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Select label="Tipo de item" value={form.tipo}
              onChange={(e: any) => set('tipo', e.target.value)}
              options={TIPOS_ITEM_KIT} disabled={Boolean(editandoId)} />
            <Input label="Quantidade" type="number" value={form.quantidade}
              onChange={e => set('quantidade', Number(e.target.value))} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Input label="Fabricante" value={form.fabricante}
              onChange={e => set('fabricante', e.target.value)} placeholder="Ex: BYD" />
            <Input label="Modelo" value={form.modelo}
              onChange={e => set('modelo', e.target.value)} placeholder="Ex: Battery-Box Premium HVS 10.2" />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {ehBateria ? (
              <Input label="Capacidade (kWh)" type="number" value={form.capacidadeKwh}
                onChange={e => set('capacidadeKwh', Number(e.target.value))} placeholder="10.2" />
            ) : (
              <Input label="Potência (kW)" type="number" value={form.potenciaWp}
                onChange={e => set('potenciaWp', Number(e.target.value))} placeholder="7.4" />
            )}
            <Input label="Garantia (anos)" type="number" value={form.garantiaAnos}
              onChange={e => set('garantiaAnos', Number(e.target.value))} placeholder="10" />
          </div>
          <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>
            Este item entra na lista de equipamentos do PDF e na composição do kit no contrato.
            O custo continua sendo lançado na aba <strong>Precificação</strong>.
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Btn variant="ghost" onClick={() => { setAberto(false); setEditandoId(null); setForm(ITEM_VAZIO) }}>Cancelar</Btn>
            <Btn onClick={salvar} disabled={adicionar.isLoading || atualizar.isLoading}>
              {adicionar.isLoading || atualizar.isLoading ? '⏳ Salvando...' : editandoId ? '✔ Salvar alterações' : '✔ Adicionar ao kit'}
            </Btn>
          </div>
        </div>
      )}
    </Card>
  )
}

function TabDimensionamento({ dim, equips, propostaId, abrirEmEdicao, af }: any) {
  const utils = trpc.useUtils()
  const isMobile = useIsMobile()
  const updateDim = trpc.proposta.updateDimensionamento.useMutation({
    onSuccess: () => { utils.proposta.byId.invalidate({ id: propostaId }); setEditando(false) },
    onError: (e) => alert('Erro: ' + e.message),
  })

  const modulo   = equips?.find((e: any) => e.tipo === 'modulo')
  const inversor = equips?.find((e: any) => e.tipo === 'inversor' || e.tipo === 'microinversor')

  // Abre direto em edição quando vem de uma clonagem — o próximo passo quase
  // sempre é ajustar quantitativos de módulos/inversor.
  const [editando, setEditando] = useState(Boolean(abrirEmEdicao))
  const [form, setForm] = useState({
    quantidadeModulos:    modulo?.quantidade ?? 0,
    fabricanteModulo:     modulo?.fabricante ?? '',
    modeloModulo:         modulo?.modelo ?? '',
    potenciaModuloWp:     modulo?.potenciaWp ?? 620,
    quantidadeInversores: inversor?.quantidade ?? 0,
    fabricanteInversor:   inversor?.fabricante ?? '',
    modeloInversor:       inversor?.modelo ?? '',
    potenciaInversorWp:   (inversor?.potenciaWp ?? 0) / 1000,  // armazenado em Wp, exibido em kW
    tipoSistema:          dim?.tipoSistema ?? 'on_grid',
    pctSimultaneidade:    dim?.pctSimultaneidade != null ? String(Number(dim.pctSimultaneidade)) : '',
  })
  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }))

  // Atualiza o form quando os dados chegam via API (evita form vazio na abertura)
  useEffect(() => {
    const mod = equips?.find((e: any) => e.tipo === 'modulo')
    const inv = equips?.find((e: any) => e.tipo === 'inversor' || e.tipo === 'microinversor')
    setForm({
      quantidadeModulos:    mod?.quantidade ?? 0,
      fabricanteModulo:     mod?.fabricante ?? '',
      modeloModulo:         mod?.modelo ?? '',
      potenciaModuloWp:     mod?.potenciaWp ?? 620,
      quantidadeInversores: inv?.quantidade ?? 0,
      fabricanteInversor:   inv?.fabricante ?? '',
      modeloInversor:       inv?.modelo ?? '',
      potenciaInversorWp:   (inv?.potenciaWp ?? 0) / 1000,  // armazenado em Wp, exibido em kW
      tipoSistema:          dim?.tipoSistema ?? 'on_grid',
      // '' = usa o padrão da empresa (Configurações › Regras da GD)
      pctSimultaneidade:    dim?.pctSimultaneidade != null ? String(Number(dim.pctSimultaneidade)) : '',
    })
  }, [dim, equips])

  if (!dim) return <EmptyState icon="☀️" title="Dimensionamento não calculado" />

  // Potência final é sempre DERIVADA de módulos × potência unitária — nunca um
  // campo livre. Editar separadamente permitia a potência ficar dessincronizada
  // da quantidade real de módulos (achado em 2026-08-01: clonar proposta e mudar
  // só a quantidade de módulos deixava a potência, geração e economia com os
  // valores antigos, porque nada disso era recalculado).
  const potenciaFinalPreviewKwp = (Number(form.quantidadeModulos) * Number(form.potenciaModuloWp)) / 1000

  const equipsPrincipais = (equips ?? []).filter((e: any) =>
    ['modulo', 'inversor', 'microinversor'].includes(e.tipo))

  const kpisPrincipais = [
    { label: 'Potência Final',    value: formatKwp(dim.potenciaFinalKwp),            color: C.solar,  icon: '⚡', large: true },
    { label: 'Geração Anual',     value: formatKwh(dim.geracaoAnualKwh),             color: C.green,  icon: '📊', large: true },
    { label: 'Geração/Mês',       value: formatKwh(Number(dim.geracaoAnualKwh)/12),  color: C.green,  icon: '📅', large: true },
    { label: 'Economia/Mês Est.', value: formatCurrency((af?.fluxoCaixaJson?.[0]?.regrasGD ? af.economiaMensalAno1 : null) ?? dim.economiaMensalEstimada), color: C.solar,  icon: '💰', large: true },
  ]
  const kpisSecundarios = [
    { label: 'Potência Recom.',  value: formatKwp(dim.potenciaRecomendadaKwp),   color: C.textMuted, icon: '🎯' },
    { label: 'Área Estimada',    value: `${Number(dim.areaEstimadaM2).toFixed(1)} m²`, color: C.accent, icon: '📐' },
    { label: 'Cobertura do Consumo', value: formatPct(dim.percentualCompensacao), color: C.green, icon: '✅',
      sub: textoCoberturaConsumo(Number(dim.percentualCompensacao)),
      hint: 'Geração anual do sistema ÷ consumo anual do cliente. 100% = gera no ano o que o cliente consome; acima disso sobra crédito (válido por 60 meses).' },
    { label: 'Módulos',          value: String(dim.quantidadeModulos ?? '—'),     color: C.text,      icon: '🔲' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* KPIs principais */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)', gap: isMobile ? 8 : 12 }}>
        {kpisPrincipais.map(k => <KpiCard key={k.label} {...k} />)}
      </div>
      {/* KPIs secundários */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)', gap: isMobile ? 8 : 10 }}>
        {kpisSecundarios.map(k => <KpiCard key={k.label} {...k} />)}
      </div>

      {abrirEmEdicao && editando && (
        <div style={{ background: `${C.accent}10`, border: `1px solid ${C.accent}25`, borderRadius: 10, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 15 }}>ℹ️</span>
          <p style={{ color: C.textDim, fontSize: 12, margin: 0 }}>
            Proposta clonada — confira os quantitativos de módulos e inversor. Ao salvar, geração, economia e análise financeira são recalculadas automaticamente.
          </p>
        </div>
      )}

      {/* Parâmetros técnicos */}
      <Card style={{ padding: '16px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 14 }}>⚙️</span>
            <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: 0 }}>Parâmetros Técnicos</p>
          </div>
          <Btn size="sm" variant="ghost" onClick={() => setEditando(!editando)}>{editando ? '✖ Cancelar' : '✏️ Editar'}</Btn>
        </div>
        {!editando ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
            {[
              ['Topologia',      dim.topologia],
              ['Tipo de Sistema', dim.tipoSistema?.replace('_', ' ')],
              ['Tipo de Telhado', dim.tipoTelhado],
              ['Desvio Azimutal', `${dim.desvioAzimutal ?? 0}°`],
              ['Inclinação',      `${dim.inclinacaoGraus ?? 0}°`],
              ['Tarifa Usada',    dim.tarifaUsada ? `R$ ${Number(dim.tarifaUsada).toFixed(4)}/kWh` : '—'],
              ['Consumo Simultâneo', dim.pctSimultaneidade != null ? `${Number(dim.pctSimultaneidade)}%` : 'Padrão da empresa'],
            ].map(([k, v]) => (
              <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ color: C.textMuted, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{k}</span>
                <Pill color={C.accent}>{String(v ?? '—')}</Pill>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={{ color: C.textMuted, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', display: 'block', marginBottom: 4 }}>Potência Final (kWp)</span>
                <div style={{ padding: '10px 12px', borderRadius: 8, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.solar, fontWeight: 700, fontSize: 14 }}>
                  {formatKwp(potenciaFinalPreviewKwp)} <span style={{ color: C.textMuted, fontWeight: 400, fontSize: 11 }}>(módulos × potência unitária)</span>
                </div>
              </div>
              <Input label="Qtd. Módulos" type="number" value={form.quantidadeModulos} onChange={e => set('quantidadeModulos', Number(e.target.value))} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <Select label="Tipo de Sistema" value={form.tipoSistema}
                onChange={(e: any) => set('tipoSistema', e.target.value)}
                options={TIPO_SISTEMA_OPTIONS} />
              <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                {form.tipoSistema !== 'on_grid' && (
                  <p style={{ color: C.textDim, fontSize: 11, margin: 0, lineHeight: 1.4 }}>
                    Arranjo com banco de baterias — inclua a bateria em
                    <strong> Itens adicionais do kit</strong>, logo abaixo.
                  </p>
                )}
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <Input label="Consumo simultâneo (%)" type="number" value={form.pctSimultaneidade}
                onChange={e => set('pctSimultaneidade', e.target.value)} placeholder="Padrão da empresa" />
              <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                <p style={{ color: C.textDim, fontSize: 11, margin: 0, lineHeight: 1.4 }}>
                  Parte da geração usada no momento em que é produzida — não paga Fio B nem ECR.
                  Residência fora de casa de dia: 15–25%; comércio diurno: 40–60%. Vazio = padrão da empresa.
                </p>
              </div>
            </div>
            <p style={{ color: C.textMuted, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', margin: '4px 0 0' }}>Módulos</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 120px', gap: 12 }}>
              <Input label="Fabricante" value={form.fabricanteModulo} onChange={e => set('fabricanteModulo', e.target.value)} placeholder="Ex: JA Solar" />
              <Input label="Modelo" value={form.modeloModulo} onChange={e => set('modeloModulo', e.target.value)} placeholder="Ex: JAM72S30-620" />
              <Input label="Potência (Wp)" type="number" value={form.potenciaModuloWp} onChange={e => set('potenciaModuloWp', Number(e.target.value))} />
            </div>
            <p style={{ color: C.textMuted, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', margin: '4px 0 0' }}>Inversores / Microinversores</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 120px 100px', gap: 12 }}>
              <Input label="Fabricante" value={form.fabricanteInversor} onChange={e => set('fabricanteInversor', e.target.value)} placeholder="Ex: Sungrow" />
              <Input label="Modelo" value={form.modeloInversor} onChange={e => set('modeloInversor', e.target.value)} placeholder="Ex: SG5.0RT" />
              <Input label="Potência (kW)" type="number" value={form.potenciaInversorWp} onChange={e => set('potenciaInversorWp', Number(e.target.value))} />
              <Input label="Quantidade" type="number" value={form.quantidadeInversores} onChange={e => set('quantidadeInversores', Number(e.target.value))} />
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Btn variant="ghost" onClick={() => setEditando(false)}>Cancelar</Btn>
              <Btn onClick={() => updateDim.mutate({ propostaId, ...form, potenciaInversorWp: Math.round(form.potenciaInversorWp * 1000),
                pctSimultaneidade: form.pctSimultaneidade === '' ? null : Math.min(100, Math.max(0, Number(form.pctSimultaneidade))) })} disabled={updateDim.isLoading}>
                {updateDim.isLoading ? '⏳ Recalculando...' : '✔ Salvar e Recalcular'}
              </Btn>
            </div>
          </div>
        )}
      </Card>

      {/* Equipamentos principais — os demais itens do kit têm card próprio,
          logo abaixo, onde também são adicionados e removidos. */}
      {equipsPrincipais.length > 0 && !editando && (
        <Card style={{ padding: '16px 20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
            <span style={{ fontSize: 14 }}>🔧</span>
            <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: 0 }}>Equipamentos principais</p>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.darkBorder}` }}>
                {['Tipo', 'Fabricante / Modelo', 'Qtd.', 'Potência', 'Garantia'].map(h => (
                  <th key={h} style={{ padding: '8px 12px', textAlign: 'left', color: C.textMuted, fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {equipsPrincipais.map((eq: any) => {
                const isModulo = eq.tipo === 'modulo'
                const isMicro  = eq.tipo === 'microinversor'
                return (
                  <tr key={eq.id} style={{ borderBottom: `1px solid ${C.darkBorder}30` }}>
                    <td style={{ padding: '12px 12px' }}>
                      <span style={{
                        background: isModulo ? `${C.solar}15` : `${C.accent}15`,
                        color: isModulo ? C.solar : C.accent,
                        border: `1px solid ${isModulo ? C.solar : C.accent}30`,
                        borderRadius: 6, padding: '3px 8px', fontSize: 11, fontWeight: 700,
                      }}>
                        {isModulo ? '🔆 Módulos' : isMicro ? '⚡ Microinversor' : '⚡ Inversor'}
                      </span>
                    </td>
                    <td style={{ padding: '12px 12px', color: C.text, fontWeight: 500 }}>{[eq.fabricante, eq.modelo].filter(Boolean).join(' — ') || '—'}</td>
                    <td style={{ padding: '12px 12px' }}>
                      <span style={{ color: C.solar, fontWeight: 800, fontSize: 15, fontFamily: 'monospace' }}>{eq.quantidade}</span>
                    </td>
                    <td style={{ padding: '12px 12px', color: C.text }}>
                      {eq.potenciaWp ? (isModulo ? `${eq.potenciaWp} Wp` : `${(eq.potenciaWp/1000).toFixed(1)} kW`) : '—'}
                    </td>
                    <td style={{ padding: '12px 12px' }}>
                      {eq.garantiaAnos
                        ? <span style={{ color: C.green, fontWeight: 600 }}>{eq.garantiaAnos} anos</span>
                        : <span style={{ color: C.textMuted }}>—</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Card>
      )}

      {!editando && (
        <ItensAdicionaisKit equips={equips} propostaId={propostaId} tipoSistema={dim.tipoSistema ?? 'on_grid'} />
      )}
    </div>
  )
}

function TabFinanceiro({ af }: any) {
  if (!af) return <EmptyState icon="📈" title="Análise financeira não disponível" />

  const metricas = [
    { label: 'Payback Simples', value: formatPayback(af.paybackSimplesMeses), color: C.solar,  icon: '⏱', desc: 'Retorno do investimento' },
    { label: 'VPL (25 anos)',   value: formatCurrency(af.vpl ?? af.vpl25Anos), color: C.green,  icon: '📈', desc: 'Valor presente líquido' },
    { label: 'TIR',             value: `${Number(af.tir).toFixed(2)}%`,        color: C.accent, icon: '🎯', desc: 'Taxa interna de retorno' },
    { label: 'Geração Anual',   value: formatKwh(af.geracaoAnualKwh ?? af.investimentoTotal), color: C.green, icon: '⚡', desc: 'Energia gerada por ano' },
    { label: 'Economia Ano 1',  value: formatCurrency(af.economiaAnualAno1 ?? af.economiaAno1), color: C.solar, icon: '💰', desc: 'Economia no primeiro ano' },
    { label: 'Saldo 25 Anos',   value: formatCurrency(af.saldo25Anos ?? af.saldoAcumulado25Anos), color: C.green, icon: '🏦', desc: 'Resultado acumulado' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ background: `${C.accent}10`, border: `1px solid ${C.accent}25`, borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ fontSize: 16 }}>ℹ️</span>
        <p style={{ color: C.textDim, fontSize: 12, margin: 0 }}>A análise financeira é recalculada automaticamente quando você edita a precificação ou o dimensionamento.</p>
      </div>

      {/* Payback em destaque */}
      <div style={{ background: `${C.solar}12`, border: `2px solid ${C.solar}30`, borderRadius: 14, padding: '20px 24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <p style={{ color: C.textMuted, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 0 6px' }}>⏱ Payback Simples</p>
          <p style={{ color: C.solar, fontSize: 36, fontWeight: 900, margin: 0, fontFamily: 'monospace', lineHeight: 1 }}>
            {formatPayback(af.paybackSimplesMeses)}
          </p>
          <p style={{ color: C.textDim, fontSize: 12, margin: '6px 0 0' }}>Retorno do investimento</p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <p style={{ color: C.textMuted, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', margin: '0 0 4px' }}>TIR</p>
          <p style={{ color: C.accent, fontSize: 22, fontWeight: 800, fontFamily: 'monospace', margin: 0 }}>{Number(af.tir).toFixed(2)}%</p>
        </div>
      </div>

      {/* Demais métricas */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
        {metricas.filter(m => m.label !== 'Payback Simples' && m.label !== 'TIR').map(k => (
          <div key={k.label} style={{ background: C.dark, borderRadius: 12, padding: '14px 16px', border: `1px solid ${C.darkBorder}`, borderLeft: `3px solid ${k.color}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <span style={{ fontSize: 13 }}>{k.icon}</span>
              <p style={{ color: C.textDim, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0, fontWeight: 600 }}>{k.label}</p>
            </div>
            <p style={{ color: k.color, fontSize: 16, fontWeight: 700, margin: 0, fontFamily: 'monospace' }}>{k.value}</p>
            <p style={{ color: C.textMuted, fontSize: 10, margin: '4px 0 0' }}>{k.desc}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

function TabPrecificacao({ prec, propostaId }: any) {
  const utils = trpc.useUtils()
  const updatePrec = trpc.proposta.updatePrecificacao.useMutation({
    onSuccess: () => { utils.proposta.byId.invalidate({ id: propostaId }); setEditando(false) },
    onError: (e) => alert('Erro: ' + e.message),
  })

  const [editando,       setEditando]       = useState(false)
  const [modoPrecoFinal, setModoPrecoFinal] = useState(false)

  const itens: any[] = prec?.itens ?? []
  // Soma por tipo (lib/itensCusto.ts na API): cada campo da edição corresponde
  // a um tipo, e o que a tela não edita entra como "outros" no total.
  const somaTipo = (tipo: string) => itens
    .filter((i: any) => i.incluso !== false && classificarItemCusto(i.descricao) === tipo)
    .reduce((s: number, i: any) => s + Number(i.custoTotal ?? 0), 0)
  const valoresReais = {
    custoKit:                somaTipo('kit') || Number(prec?.custoTotal ?? 0),
    custoInstalacaoModulos:  somaTipo('instalacaoModulos'),
    custoInstalacaoInversor: somaTipo('instalacaoInversor'),
    custoHomologacao:        somaTipo('homologacao'),
    custoAdministrativo:     somaTipo('administrativo'),
    custoMateriais:          somaTipo('materiais'),
  }
  const custoOutros = somaTipo('outro')

  const [form, setForm] = useState({
    ...valoresReais,
    comissao: Number(prec?.comissaoAplicada ?? 0), margemOverride: Number(prec?.margemAplicada ?? 33),
    precoFinalDireto: '',
  })
  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }))

  function abrirEdit() {
    setForm({ ...valoresReais, comissao: Number(prec?.comissaoAplicada ?? 0), margemOverride: Number(prec?.margemAplicada ?? 33), precoFinalDireto: '' })
    setModoPrecoFinal(false); setEditando(true)
  }

  if (!prec) return <EmptyState icon="💰" title="Precificação não disponível" />

  const custoTotalPreview  = form.custoKit + form.custoInstalacaoModulos + form.custoInstalacaoInversor
    + form.custoHomologacao + form.custoAdministrativo + form.custoMateriais + custoOutros
  const precoVendaPreview  = custoTotalPreview * (1 + form.margemOverride / 100)
  const comissaoValPreview = precoVendaPreview * (form.comissao / 100)
  const precoFinalPreview  = precoVendaPreview + comissaoValPreview
  const precoFinalDiretoNum = form.precoFinalDireto ? Number(String(form.precoFinalDireto).replace(',', '.')) : 0
  const margemImplicita    = custoTotalPreview > 0 && precoFinalDiretoNum > 0 ? ((precoFinalDiretoNum / custoTotalPreview) - 1) * 100 : null

  const precoVendaReal  = Number(prec.precoVenda  ?? 0)
  const precoFinalReal  = Number(prec.precoFinal  ?? 0)
  const custoTotalReal  = Number(prec.custoTotal  ?? 0)
  const comissaoReal    = Number(prec.comissaoAplicada ?? 0)
  const markupReal      = precoVendaReal - custoTotalReal
  const comissaoValReal = precoVendaReal * comissaoReal / 100

  function handleSalvar() {
    let margemParaEnviar = form.margemOverride, comissaoParaEnviar = form.comissao
    if (modoPrecoFinal && precoFinalDiretoNum > 0 && custoTotalPreview > 0) {
      margemParaEnviar = ((precoFinalDiretoNum / custoTotalPreview) - 1) * 100
      comissaoParaEnviar = 0
    }
    // Zero é valor válido (remove o item); só o kit precisa ser positivo.
    updatePrec.mutate({ propostaId, custoKit: form.custoKit > 0 ? form.custoKit : undefined, custoInstalacaoModulos: form.custoInstalacaoModulos || 0, custoInstalacaoInversor: form.custoInstalacaoInversor || 0, custoHomologacao: form.custoHomologacao || 0, custoAdministrativo: form.custoAdministrativo || 0, custoMateriais: form.custoMateriais || 0, comissao: comissaoParaEnviar, margemOverride: margemParaEnviar, descontoAplicado: 0 } as any)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card style={{ padding: '16px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 14 }}>💰</span>
            <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: 0 }}>Composição de Preço</p>
          </div>
          <Btn size="sm" variant="ghost" onClick={editando ? () => setEditando(false) : abrirEdit}>{editando ? '✖ Cancelar' : '✏️ Editar'}</Btn>
        </div>

        {!editando && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
            {itens.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <p style={{ color: C.textDim, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.07em', fontWeight: 600, margin: '0 0 8px' }}>Itens de Custo</p>
                {itens.map((item: any, i: number) => (
                  <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: `1px solid ${C.darkBorder}18` }}>
                    <span style={{ color: C.textDim, fontSize: 12 }}>{nomeItemCusto(item.descricao)}</span>
                    <span style={{ color: C.textMuted, fontSize: 12, fontFamily: 'monospace' }}>{formatCurrency(item.custoTotal)}</span>
                  </div>
                ))}
              </div>
            )}
            {[
              { label: 'Custo Total',                                              value: custoTotalReal,  color: C.text     },
              { label: `+ Markup (${Number(prec.margemAplicada).toFixed(1)}%)`,   value: markupReal,      color: C.textMuted },
              { label: 'Preço de Venda',                                           value: precoVendaReal,  color: C.text     },
              comissaoReal > 0 ? { label: `+ Comissão (${comissaoReal.toFixed(1)}%)`, value: comissaoValReal, color: C.textMuted } : null,
            ].filter(Boolean).map((r: any, i: number) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: `1px solid ${C.darkBorder}40` }}>
                <span style={{ color: C.textMuted, fontSize: 13 }}>{r.label}</span>
                <span style={{ color: r.color, fontSize: 13, fontWeight: 600, fontFamily: 'monospace' }}>{formatCurrency(r.value)}</span>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 0 0', marginTop: 4 }}>
              <span style={{ color: C.text, fontSize: 15, fontWeight: 700 }}>Preço Final</span>
              <span style={{ color: C.solar, fontSize: 22, fontWeight: 800, fontFamily: 'monospace' }}>{formatCurrency(precoFinalReal)}</span>
            </div>
          </div>
        )}

        {editando && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', gap: 6, padding: '6px', background: C.dark, borderRadius: 8, border: `1px solid ${C.darkBorder}` }}>
              <button onClick={() => setModoPrecoFinal(false)} style={{ flex: 1, padding: '8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 600, background: !modoPrecoFinal ? C.solar : 'transparent', color: !modoPrecoFinal ? '#000' : C.textMuted }}>⚙ Por componentes</button>
              <button onClick={() => setModoPrecoFinal(true)} style={{ flex: 1, padding: '8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 600, background: modoPrecoFinal ? C.solar : 'transparent', color: modoPrecoFinal ? '#000' : C.textMuted }}>💰 Definir preço final direto</button>
            </div>

            {modoPrecoFinal && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ background: `${C.solar}10`, border: `1px solid ${C.solar}30`, borderRadius: 8, padding: '12px 14px' }}>
                  <p style={{ color: C.solar, fontSize: 12, fontWeight: 700, margin: '0 0 4px' }}>Como funciona</p>
                  <p style={{ color: C.textDim, fontSize: 11, margin: 0, lineHeight: 1.6 }}>Informe quanto o cliente pagará. O sistema calcula a margem automaticamente. Neste modo, <strong style={{ color: C.text }}>não há comissão adicional</strong>.</p>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <p style={{ color: C.textDim, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.07em', margin: '0 0 6px' }}>Custo Total dos Itens</p>
                    <p style={{ color: C.text, fontSize: 16, fontWeight: 700, fontFamily: 'monospace' }}>{formatCurrency(custoTotalPreview > 0 ? custoTotalPreview : custoTotalReal)}</p>
                  </div>
                  <div>
                    <p style={{ color: C.textDim, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.07em', margin: '0 0 6px' }}>Preço atual</p>
                    <p style={{ color: C.textMuted, fontSize: 16, fontFamily: 'monospace' }}>{formatCurrency(precoFinalReal)}</p>
                  </div>
                </div>
                <Input label="Preço Final Desejado (R$)" type="number" value={form.precoFinalDireto} onChange={e => set('precoFinalDireto', e.target.value)} placeholder={Number(prec.precoFinal).toFixed(2)} />
                {margemImplicita !== null && (
                  <div style={{ background: margemImplicita > 0 ? `${C.green}10` : `${C.danger}10`, border: `1px solid ${margemImplicita > 0 ? C.green : C.danger}30`, borderRadius: 8, padding: '10px 14px' }}>
                    <p style={{ color: margemImplicita > 0 ? C.green : C.danger, fontSize: 12, fontWeight: 600, margin: 0 }}>Markup implícito: {margemImplicita.toFixed(2)}%{margemImplicita < 0 && ' ⚠ Abaixo do custo!'}</p>
                  </div>
                )}
              </div>
            )}

            {!modoPrecoFinal && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <Input label="Custo do Kit (R$)"          type="number" value={form.custoKit               || ''} onChange={e => set('custoKit',               Number(e.target.value))} />
                  <Input label="Instalação Módulos (R$)"    type="number" value={form.custoInstalacaoModulos  || ''} onChange={e => set('custoInstalacaoModulos',  Number(e.target.value))} placeholder="0" />
                  <Input label="Instalação Inversor (R$)"   type="number" value={form.custoInstalacaoInversor || ''} onChange={e => set('custoInstalacaoInversor', Number(e.target.value))} placeholder="0" />
                  <Input label="Projeto e Homologação (R$)" type="number" value={form.custoHomologacao        || ''} onChange={e => set('custoHomologacao',        Number(e.target.value))} placeholder="0" />
                  <Input label="Custo Administrativo (R$)"  type="number" value={form.custoAdministrativo     || ''} onChange={e => set('custoAdministrativo',     Number(e.target.value))} placeholder="0" />
                  <Input label="Materiais e Ferramental de Instalação (R$)" type="number" value={form.custoMateriais || ''} onChange={e => set('custoMateriais', Number(e.target.value))} placeholder="0" />
                  <Input label="Markup (%)"                 type="number" value={form.margemOverride          || ''} onChange={e => set('margemOverride',          Number(e.target.value))} suffix="%" />
                  <Input label="Comissão do Vendedor (%)"   type="number" value={form.comissao               || ''} onChange={e => set('comissao',               Number(e.target.value))} placeholder="0" suffix="%" />
                </div>
                {custoOutros > 0 && (
                  <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>
                    + {formatCurrency(custoOutros)} de outros itens das premissas (não editáveis aqui), já incluídos no custo total.
                  </p>
                )}
                <div style={{ background: `${C.solar}10`, border: `1px solid ${C.solar}30`, borderRadius: 10, padding: '14px 16px' }}>
                  <p style={{ color: C.solar, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', margin: '0 0 10px' }}>Preview do Novo Preço</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {[
                      { label: 'Custo Total',              value: custoTotalPreview, color: C.text },
                      { label: `+ Markup ${form.margemOverride}%`, value: custoTotalPreview * form.margemOverride / 100, color: C.textMuted },
                      { label: 'Preço de Venda',           value: precoVendaPreview, color: C.text },
                      form.comissao > 0 ? { label: `+ Comissão ${form.comissao}%`, value: comissaoValPreview, color: C.textMuted } : null,
                    ].filter(Boolean).map((r: any, i: number) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: C.textMuted, fontSize: 12 }}>{r.label}</span>
                        <span style={{ color: r.color, fontSize: 12, fontFamily: 'monospace' }}>{formatCurrency(r.value)}</span>
                      </div>
                    ))}
                    <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: `1px solid ${C.solar}40`, paddingTop: 6, marginTop: 2 }}>
                      <span style={{ color: C.solar, fontSize: 13, fontWeight: 700 }}>Preço Final</span>
                      <span style={{ color: C.solar, fontSize: 14, fontWeight: 800, fontFamily: 'monospace' }}>{formatCurrency(precoFinalPreview)}</span>
                    </div>
                  </div>
                </div>
              </>
            )}

            <div style={{ background: `${C.accent}10`, border: `1px solid ${C.accent}30`, borderRadius: 8, padding: '8px 14px' }}>
              <p style={{ color: C.accent, fontSize: 11, margin: 0 }}>ℹ As Condições Comerciais serão recalculadas automaticamente com o novo preço.</p>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Btn variant="ghost" onClick={() => setEditando(false)}>Cancelar</Btn>
              <Btn onClick={handleSalvar} disabled={updatePrec.isLoading || (modoPrecoFinal && !precoFinalDiretoNum)}>
                {updatePrec.isLoading ? '⏳ Salvando...' : '✔ Salvar e Recalcular'}
              </Btn>
            </div>
          </div>
        )}
      </Card>
    </div>
  )
}

// ─── PAGAMENTO DO FECHAMENTO (misto) ────────────────────────────────────────
// Caso real que apareceu em 2026-09-18: o cliente fecha pagando parte no cartão
// e parte em PIX. Na proposta apresentada isso não existe — são as opções
// ofertadas; aqui se registra o que foi EFETIVAMENTE combinado, e é isso que o
// contrato e a importação no AGF passam a usar.
const FORMAS_FECHAMENTO: { value: string; label: string }[] = [
  { value: 'pix',            label: 'PIX' },
  { value: 'dinheiro',       label: 'Dinheiro' },
  { value: 'cartao_credito', label: 'Cartão de Crédito' },
  { value: 'cartao_debito',  label: 'Cartão de Débito' },
  { value: 'transferencia',  label: 'Transferência (TED)' },
  { value: 'boleto',         label: 'Boleto' },
  { value: 'financiamento',  label: 'Financiamento' },
  { value: 'cheque',         label: 'Cheque' },
]

// Nestas formas quem parcela é o cliente junto a um terceiro (operadora do
// cartão, banco do financiamento) e a Atom recebe o valor cheio de uma vez —
// o número de parcelas é informativo, não vira cronograma de cobrança.
const FORMAS_RECEBIMENTO_UNICO_UI = new Set(['cartao_credito', 'cartao_debito', 'financiamento'])

function BlocoFechamento({ condicoes, propostaId, valorReferencia }: any) {
  const utils = trpc.useUtils()
  const existente = (condicoes ?? []).find((c: any) => c.deFechamento)

  const [aberto, setAberto] = useState(false)
  const [partes, setPartes] = useState<any[]>([
    { forma: 'pix', valor: 0, numParcelas: 1, prazoDias: 0, tipoPrazo: 'corridos', descricao: '' },
  ])
  const [desconto, setDesconto] = useState(0)
  const [mostrarDesconto, setMostrarDesconto] = useState(true)

  const salvar = (trpc as any).proposta.salvarCondicaoFechamento.useMutation({
    onSuccess: () => { utils.proposta.byId.invalidate({ id: propostaId }); setAberto(false) },
    onError: (e: any) => alert('Erro ao salvar: ' + e.message),
  })
  const remover = (trpc as any).proposta.removerCondicaoFechamento.useMutation({
    onSuccess: () => utils.proposta.byId.invalidate({ id: propostaId }),
    onError: (e: any) => alert('Erro ao remover: ' + e.message),
  })

  const soma = partes.reduce((s, p) => s + Number(p.valor || 0), 0)
  const ref = Number(valorReferencia ?? 0)
  // Alvo é o valor ofertado JÁ com o desconto abatido — o desconto não
  // reescreve o valor inicial, só desloca o alvo que as partes têm que somar.
  const refComDesconto = Math.max(0, ref - desconto)
  const diferenca = ref > 0 ? soma - refComDesconto : 0
  const fecha = ref <= 0 || Math.abs(diferenca) < 0.01

  // Ao abrir, parte das formas já registradas (se houver) pra permitir ajuste
  // em vez de obrigar a redigitar tudo.
  const abrirEdicao = () => {
    setDesconto(Number(existente?.desconto ?? 0))
    setMostrarDesconto(existente ? Number(existente.mostrarDesconto) !== 0 : true)
    if (existente?.parcelas?.length) {
      const grupos = new Map<number, any>()
      for (const p of existente.parcelas) {
        const g = p.grupoForma ?? 0
        if (!grupos.has(g)) {
          grupos.set(g, { forma: p.formaPagamento ?? 'pix', valor: 0, numParcelas: 0, prazoDias: p.prazoDias ?? 0, tipoPrazo: p.tipoPrazo ?? 'corridos', descricao: '' })
        }
        const atual = grupos.get(g)
        atual.valor += Number(p.valor || 0)
        // Em cartão/financiamento existe UMA parcela e o parcelamento do
        // cliente está em parcelasForma; nas demais, cada linha é uma parcela.
        atual.numParcelas = Number(p.parcelasForma ?? 0) > 1
          ? Number(p.parcelasForma)
          : atual.numParcelas + 1
      }
      setPartes([...grupos.values()])
    } else if (ref > 0) {
      setPartes([{ forma: 'pix', valor: ref, numParcelas: 1, prazoDias: 0, tipoPrazo: 'corridos', descricao: '' }])
    }
    setAberto(true)
  }

  const inputSt: React.CSSProperties = {
    width: '100%', padding: '8px 10px', borderRadius: 8, background: C.dark,
    border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13,
    outline: 'none', boxSizing: 'border-box',
  }
  const labelSt: React.CSSProperties = {
    color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase',
    display: 'block', marginBottom: 5,
  }

  return (
    <Card style={{ padding: '16px 20px', border: `1px solid ${C.green}45`, background: `${C.green}08` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <p style={{ color: C.green, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', margin: 0, letterSpacing: '0.07em' }}>
            🤝 Pagamento do Fechamento
          </p>
          <p style={{ color: C.textDim, fontSize: 11.5, margin: '4px 0 0' }}>
            Como o cliente vai pagar de fato — pode dividir entre formas (ex.: parte no cartão, parte em PIX).
            Vale para o contrato e para o financeiro; não altera a proposta apresentada.
          </p>
        </div>
        {!aberto && (
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn size="sm" variant="ghost" onClick={abrirEdicao}>
              {existente ? '✏️ Editar' : '+ Definir'}
            </Btn>
            {existente && (
              <Btn size="sm" variant="ghost"
                onClick={() => { if (confirm('Remover o pagamento de fechamento? O contrato volta a usar as condições ofertadas.')) remover.mutate({ propostaId }) }}
                style={{ color: C.danger, borderColor: `${C.danger}40` }}>✕</Btn>
            )}
          </div>
        )}
      </div>

      {/* Resumo do que já está combinado */}
      {existente && !aberto && (
        <div style={{ marginTop: 12, borderTop: `1px solid ${C.darkBorder}60`, paddingTop: 10 }}>
          {Object.values(
            (existente.parcelas ?? []).reduce((acc: any, p: any) => {
              const g = p.grupoForma ?? 0
              acc[g] = acc[g] ?? { forma: p.formaPagamento, n: 0, valor: 0, viaTerceiro: false }
              // Cartão/financiamento: uma linha só, com o parcelamento do
              // cliente em parcelasForma.
              if (Number(p.parcelasForma ?? 0) > 1) {
                acc[g].n = Number(p.parcelasForma)
                acc[g].viaTerceiro = true
              } else {
                acc[g].n += 1
              }
              acc[g].valor += Number(p.valor || 0)
              return acc
            }, {}),
          ).map((g: any, i: number) => (
            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 0', fontSize: 12.5 }}>
              <span style={{ color: C.text }}>
                {FORMAS_FECHAMENTO.find(f => f.value === g.forma)?.label ?? g.forma}
                {g.n > 1 && (
                  <span style={{ color: C.textDim }}>
                    {' '}— {g.n}x{g.viaTerceiro ? ' (cliente)' : ''}
                  </span>
                )}
              </span>
              <span style={{ color: C.text, fontWeight: 700, fontFamily: 'monospace' }}>{formatCurrency(g.valor)}</span>
            </div>
          ))}
          {Number(existente.mostrarDesconto) !== 0 && Number(existente.desconto) > 0 && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 0', fontSize: 12.5, marginTop: 4 }}>
                <span style={{ color: C.textDim }}>Valor ofertado</span>
                <span style={{ color: C.textMuted, fontFamily: 'monospace' }}>{formatCurrency(existente.valorOriginal)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 0', fontSize: 12.5 }}>
                <span style={{ color: C.textDim }}>Desconto concedido</span>
                <span style={{ color: C.danger, fontFamily: 'monospace' }}>− {formatCurrency(existente.desconto)}</span>
              </div>
            </>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: `1px solid ${C.darkBorder}60`, marginTop: 6, paddingTop: 8 }}>
            <span style={{ color: C.textMuted, fontSize: 12, fontWeight: 700 }}>Total</span>
            <span style={{ color: C.green, fontSize: 14, fontWeight: 800, fontFamily: 'monospace' }}>{formatCurrency(existente.valorTotal)}</span>
          </div>
        </div>
      )}

      {/* Edição */}
      {aberto && (
        <div style={{ marginTop: 14 }}>
          {ref > 0 && (
            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'end',
              marginBottom: 14, padding: '12px 14px', borderRadius: 10,
              background: C.dark, border: `1px solid ${C.darkBorder}`,
            }}>
              <div>
                <label style={labelSt}>Desconto (R$) — opcional</label>
                <input type="number" min={0} step="0.01" value={desconto} style={inputSt}
                  onChange={e => setDesconto(Math.max(0, Number(e.target.value)))} />
              </div>
              <div style={{ fontSize: 12.5, paddingBottom: 9 }}>
                <span style={{ color: C.textDim }}>Ofertado </span>
                <span style={{ color: C.textMuted, fontFamily: 'monospace' }}>{formatCurrency(ref)}</span>
                {desconto > 0 && <>
                  <span style={{ color: C.textDim }}> → a fechar </span>
                  <span style={{ color: C.solar, fontWeight: 700, fontFamily: 'monospace' }}>{formatCurrency(refComDesconto)}</span>
                </>}
              </div>
              {desconto > 0 && (
                <div
                  onClick={() => setMostrarDesconto(v => !v)}
                  style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginTop: 2 }}
                >
                  <div style={{
                    width: 16, height: 16, borderRadius: 4, flexShrink: 0,
                    border: `2px solid ${mostrarDesconto ? C.accent : C.darkBorder}`,
                    background: mostrarDesconto ? C.accent : 'transparent',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    {mostrarDesconto && <span style={{ color: '#fff', fontSize: 11, lineHeight: 1 }}>✓</span>}
                  </div>
                  <span style={{ color: C.textDim, fontSize: 11.5 }}>
                    Mostrar o desconto no resumo desta proposta (o contrato sempre mostra só o valor final)
                  </span>
                </div>
              )}
            </div>
          )}
          {partes.map((p, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 90px 110px 40px', gap: 10, alignItems: 'end', marginBottom: 10 }}>
              <div>
                <label style={labelSt}>Forma</label>
                <select value={p.forma} style={inputSt}
                  onChange={e => setPartes(ps => ps.map((x, j) => j === i ? { ...x, forma: e.target.value } : x))}>
                  {FORMAS_FECHAMENTO.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
              </div>
              <div>
                <label style={labelSt}>Valor (R$)</label>
                <input type="number" min={0} step="0.01" value={p.valor} style={{ ...inputSt, color: C.solar, fontWeight: 700 }}
                  onChange={e => setPartes(ps => ps.map((x, j) => j === i ? { ...x, valor: Number(e.target.value) } : x))} />
              </div>
              <div>
                <label style={labelSt}>Parcelas</label>
                <input type="number" min={1} max={60} value={p.numParcelas} style={inputSt}
                  onChange={e => setPartes(ps => ps.map((x, j) => j === i ? { ...x, numParcelas: Math.max(1, Number(e.target.value)) } : x))} />
              </div>
              <div>
                <label style={labelSt}>1º venc. (dias)</label>
                <input type="number" min={0} value={p.prazoDias} style={inputSt}
                  onChange={e => setPartes(ps => ps.map((x, j) => j === i ? { ...x, prazoDias: Number(e.target.value) } : x))} />
              </div>
              <button
                onClick={() => setPartes(ps => ps.length > 1 ? ps.filter((_, j) => j !== i) : ps)}
                disabled={partes.length === 1}
                title={partes.length === 1 ? 'É preciso ao menos uma forma' : 'Remover esta forma'}
                style={{
                  padding: '8px 0', borderRadius: 8, border: `1px solid ${C.danger}40`,
                  background: `${C.danger}10`, color: partes.length === 1 ? C.textDim : C.danger,
                  cursor: partes.length === 1 ? 'default' : 'pointer', fontSize: 12,
                }}>✕</button>
              {p.numParcelas > 1 && (
                <span style={{ gridColumn: '1 / -1', color: C.textDim, fontSize: 11, marginTop: -4 }}>
                  {FORMAS_RECEBIMENTO_UNICO_UI.has(p.forma)
                    // Cartão e financiamento: quem parcela é o cliente com a
                    // operadora/banco. A Atom recebe o valor cheio de uma vez,
                    // então isso NÃO vira 12 cobranças mensais. E o valor da
                    // parcela do cliente NÃO é valor/N — depende de o
                    // parcelamento ser com ou sem juros da operadora, o que não
                    // passa pela Atom e não altera o valor contratado.
                    ? `a Atom recebe ${formatCurrency(Number(p.valor || 0))} de uma vez · o cliente parcela em ${p.numParcelas}x junto à operadora (juros, se houver, por conta do cliente)`
                    : `${p.numParcelas}x de ${formatCurrency(Number(p.valor || 0) / p.numParcelas)} · demais parcelas a cada 30 dias`}
                </span>
              )}
            </div>
          ))}

          <Btn size="sm" variant="ghost"
            onClick={() => setPartes(ps => [...ps, { forma: 'cartao_credito', valor: Math.max(0, refComDesconto - soma), numParcelas: 1, prazoDias: 0, tipoPrazo: 'corridos', descricao: '' }])}>
            + Adicionar forma
          </Btn>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingTop: 10, borderTop: `1px solid ${C.darkBorder}60`, flexWrap: 'wrap', gap: 10 }}>
            <div style={{ fontSize: 12 }}>
              <span style={{ color: C.textMuted }}>Soma: </span>
              <span style={{ color: fecha ? C.green : C.danger, fontWeight: 800, fontFamily: 'monospace' }}>{formatCurrency(soma)}</span>
              {ref > 0 && (
                <span style={{ color: C.textDim, marginLeft: 8 }}>
                  de {formatCurrency(refComDesconto)}
                  {!fecha && (
                    <strong style={{ color: C.danger, marginLeft: 6 }}>
                      ({diferenca > 0 ? 'excede' : 'faltam'} {formatCurrency(Math.abs(diferenca))})
                    </strong>
                  )}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Btn variant="ghost" onClick={() => setAberto(false)}>Cancelar</Btn>
              <Btn
                disabled={salvar.isLoading || soma <= 0}
                onClick={() => {
                  // Só avisa; não bloqueia — desconto ou acréscimo além do
                  // combinado é situação legítima e o usuário é quem sabe.
                  if (!fecha && !confirm(`A soma (${formatCurrency(soma)}) não bate com o valor a fechar (${formatCurrency(refComDesconto)}). Gravar assim mesmo?`)) return
                  salvar.mutate({
                    propostaId,
                    desconto,
                    mostrarDesconto,
                    partes: partes.filter(p => Number(p.valor) > 0).map(p => ({
                      forma: p.forma,
                      valor: Number(p.valor),
                      numParcelas: Number(p.numParcelas) || 1,
                      prazoDias: Number(p.prazoDias) || 0,
                      tipoPrazo: p.tipoPrazo,
                      ...(p.descricao?.trim() ? { descricao: p.descricao.trim() } : {}),
                    })),
                  })
                }}>
                {salvar.isLoading ? '⏳ Salvando...' : '✔ Salvar'}
              </Btn>
            </div>
          </div>
        </div>
      )}
    </Card>
  )
}

function TabPagamento({ condicoes, propostaId, isServico, valorReferencia }: any) {
  const utils = trpc.useUtils()
  const updateCond = trpc.proposta.updateCondicoes.useMutation({
    onSuccess: () => { utils.proposta.byId.invalidate({ id: propostaId }); setEditandoId(null) },
    onError: (e) => alert('Erro ao salvar: ' + e.message),
  })
  const addCond = trpc.proposta.addCondicao.useMutation({
    onSuccess: () => { utils.proposta.byId.invalidate({ id: propostaId }); setShowAddForm(false) },
    onError: (e) => alert('Erro: ' + e.message),
  })
  const deleteCond = trpc.proposta.deleteCondicao.useMutation({
    onSuccess: () => utils.proposta.byId.invalidate({ id: propostaId }),
    onError: (e) => alert('Erro: ' + e.message),
  })

  const [editandoId, setEditandoId]     = useState<number | null>(null)
  const [formParcelas, setFormParcelas] = useState<any[]>([])
  // Modo de edição das parcelas por marcos: percentual (comportamento original)
  // ou valor em R$ (a soma precisa bater com o total, como o % precisa fechar 100)
  const [modoParcela, setModoParcela]   = useState<'pct' | 'valor'>('pct')
  const [formAvista, setFormAvista]     = useState({ desconto: 0, prazoDias: 0, tipoPrazo: 'corridos' })
  const [showAddForm, setShowAddForm]   = useState(false)
  const [addForm, setAddForm]           = useState({ tipo: 'avista' as string, descricao: '', valorTotal: valorReferencia ?? 0, numParcelas: 1 })

  const tipos: Record<string, string> = {
    avista: '💰 À Vista', parcelado_marcos: '📋 Parcelado por Marcos',
    financiamento: '🏪 Financiamento Bancário', cartao: '💳 Cartão de Crédito',
  }

  // Lista abaixo é só das condições OFERTADAS; a de fechamento tem bloco próprio.
  const condicoesOfertadas: any[] = (condicoes ?? []).filter((c: any) => !c.deFechamento)

  const tiposDisponiveis = isServico
    ? [{ value: 'avista', label: '💰 À Vista' }, { value: 'parcelado_marcos', label: '📋 Parcelado por Marcos' }, { value: 'cartao', label: '💳 Cartão de Crédito' }]
    : [{ value: 'avista', label: '💰 À Vista' }, { value: 'parcelado_marcos', label: '📋 Parcelado por Marcos' }, { value: 'financiamento', label: '🏪 Financiamento Bancário' }, { value: 'cartao', label: '💳 Cartão de Crédito' }]

  const iniciarEdicao = (c: any) => {
    if (c.tipo === 'avista') {
      setFormAvista({ desconto: 0, prazoDias: c.parcelas?.[0]?.prazoDias ?? 0, tipoPrazo: c.parcelas?.[0]?.tipoPrazo ?? 'corridos' })
    } else {
      setModoParcela('pct')
      setFormParcelas((c.parcelas ?? []).map((p: any) => ({ id: p.id, numeroParcela: p.numeroParcela, descricaoEvento: p.descricaoEvento ?? '', percentualDoTotal: Number(p.percentualDoTotal) || 0, prazoDias: Number(p.prazoDias) || 0, tipoPrazo: p.tipoPrazo ?? 'corridos', valor: Number(p.valor) || 0 })))
    }
    setEditandoId(c.id)
  }

  // Troca %↔R$ convertendo os números já digitados, para o usuário continuar de onde estava
  const trocarModoParcela = (novo: 'pct' | 'valor', valorTotal: number) => {
    if (novo === modoParcela) return
    setFormParcelas(f => f.map(p => novo === 'valor'
      ? { ...p, valor: parseFloat(((Number(p.percentualDoTotal) / 100) * valorTotal).toFixed(2)) }
      : { ...p, percentualDoTotal: valorTotal > 0 ? parseFloat(((Number(p.valor) / valorTotal) * 100).toFixed(2)) : 0 }
    ))
    setModoParcela(novo)
  }

  const handleAddCondicao = () => {
    if (!addForm.valorTotal) { alert('Informe o valor total'); return }
    const parcelas = addForm.tipo === 'parcelado_marcos'
      ? Array.from({ length: addForm.numParcelas }, (_, i) => ({
          numeroParcela: i + 1,
          descricaoEvento: `Parcela ${i + 1}`,
          percentualDoTotal: Number((100 / addForm.numParcelas).toFixed(2)),
          prazoDias: (i + 1) * 30,
          tipoPrazo: 'corridos' as const,
        }))
      : undefined
    addCond.mutate({ propostaId, tipo: addForm.tipo as any, descricao: addForm.descricao || undefined, valorTotal: addForm.valorTotal, parcelas })
  }

  const barColors = [C.solar, C.green, C.accent, '#9B8DEE', '#F97316']

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <BlocoFechamento condicoes={condicoes} propostaId={propostaId} valorReferencia={valorReferencia} />

      {/* Botão + nova condição */}
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Btn size="sm" variant="ghost" onClick={() => { setShowAddForm(!showAddForm); setAddForm({ tipo: 'avista', descricao: '', valorTotal: valorReferencia ?? 0, numParcelas: 1 }) }}>
          {showAddForm ? '✖ Cancelar' : '+ Nova Condição'}
        </Btn>
      </div>

      {/* Formulário de nova condição */}
      {showAddForm && (
        <Card style={{ padding: '16px 20px', border: `1px solid ${C.accent}40` }}>
          <p style={{ color: C.accent, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', margin: '0 0 12px', letterSpacing: '0.07em' }}>Nova Condição de Pagamento</p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={{ color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Tipo</label>
              <select value={addForm.tipo} onChange={e => setAddForm(f => ({ ...f, tipo: e.target.value }))}
                style={{ width: '100%', padding: '9px 10px', borderRadius: 8, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none' }}>
                {tiposDisponiveis.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label style={{ color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Descrição (opcional)</label>
              <input value={addForm.descricao} onChange={e => setAddForm(f => ({ ...f, descricao: e.target.value }))} placeholder="Ex: 50% entrada + 50% entrega"
                style={{ width: '100%', padding: '9px 10px', borderRadius: 8, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none', boxSizing: 'border-box' }} />
            </div>
            <div>
              <label style={{ color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Valor Total (R$)</label>
              <input type="number" min={0} value={addForm.valorTotal} onChange={e => setAddForm(f => ({ ...f, valorTotal: Number(e.target.value) }))}
                style={{ width: '100%', padding: '9px 10px', borderRadius: 8, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.solar, fontSize: 13, fontWeight: 700, outline: 'none', boxSizing: 'border-box' }} />
            </div>
          </div>
          {addForm.tipo === 'parcelado_marcos' && (
            <div style={{ marginBottom: 12 }}>
              <label style={{ color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Número de Parcelas</label>
              <input type="number" min={1} max={12} value={addForm.numParcelas} onChange={e => setAddForm(f => ({ ...f, numParcelas: Number(e.target.value) }))}
                style={{ width: 100, padding: '9px 10px', borderRadius: 8, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none' }} />
              <span style={{ color: C.textDim, fontSize: 11, marginLeft: 8 }}>parcelas iguais de {formatCurrency(addForm.valorTotal / (addForm.numParcelas || 1))}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Btn variant="ghost" onClick={() => setShowAddForm(false)}>Cancelar</Btn>
            <Btn onClick={handleAddCondicao} disabled={addCond.isLoading}>
              {addCond.isLoading ? '⏳ Criando...' : '✔ Criar Condição'}
            </Btn>
          </div>
        </Card>
      )}

      {/* A condição de fechamento é editada no bloco acima — fora desta lista,
          que é das condições OFERTADAS ao cliente. */}
      {(!condicoesOfertadas.length && !showAddForm) && <EmptyState icon="💳" title="Nenhuma condição comercial. Clique em + Nova Condição." />}

      {condicoesOfertadas.map((c: any, i: number) => {
        const isEditando = editandoId === c.id
        const podeEditar = c.tipo === 'avista' || c.tipo === 'parcelado_marcos'
        const totalPct   = formParcelas.reduce((s, p) => s + Number(p.percentualDoTotal), 0)
        const totalValor = formParcelas.reduce((s, p) => s + Number(p.valor), 0)
        const somaFecha  = modoParcela === 'pct'
          ? Math.abs(totalPct - 100) < 0.01
          : Math.abs(totalValor - Number(c.valorTotal)) < 0.01
        const barColor   = barColors[i % barColors.length]

        return (
          <Card key={c.id ?? i} style={{ padding: '16px 20px', borderLeft: `3px solid ${barColor}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: C.text, fontSize: 14, fontWeight: 700 }}>{tipos[c.tipo] ?? c.tipo}</span>
                {c.descricao && c.descricao !== tipos[c.tipo]?.replace(/^[^ ]+ /, '') && (
                  <span style={{ fontSize: 11, color: C.textDim }}>{c.descricao}</span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: C.solar, fontSize: 15, fontWeight: 700, fontFamily: 'monospace' }}>{formatCurrency(c.valorTotal)}</span>
                {podeEditar && !isEditando && (
                  <Btn size="sm" variant="ghost" onClick={() => iniciarEdicao(c)}>✏️ Editar</Btn>
                )}
                {isEditando && (
                  <Btn size="sm" variant="ghost" onClick={() => setEditandoId(null)}>✖ Cancelar</Btn>
                )}
                <button onClick={() => { if (confirm('Excluir esta condição de pagamento?')) deleteCond.mutate({ propostaId, condicaoId: c.id }) }}
                  style={{ padding: '4px 8px', borderRadius: 6, border: `1px solid #F8514940`, background: '#F8514910', color: '#F85149', cursor: 'pointer', fontSize: 12 }}>✕</button>
              </div>
            </div>

            {!isEditando && (c.parcelas ?? []).map((p: any, j: number) => (
              <div key={j} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderTop: `1px solid ${C.darkBorder}40` }}>
                <div>
                  <span style={{ color: C.text, fontSize: 12, fontWeight: 500 }}>{p.descricaoEvento}</span>
                  {p.prazoDias > 0 && <span style={{ color: C.textDim, fontSize: 11, marginLeft: 8 }}>(até {p.prazoDias} dias {p.tipoPrazo})</span>}
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ color: C.text, fontSize: 13, fontWeight: 700, fontFamily: 'monospace' }}>{formatCurrency(p.valor)}</span>
                  {p.percentualDoTotal && <span style={{ color: C.textDim, fontSize: 11, marginLeft: 6 }}>({Number(p.percentualDoTotal).toFixed(0)}%)</span>}
                </div>
              </div>
            ))}

            {isEditando && c.tipo === 'avista' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '140px 110px 110px', gap: 12 }}>
                  <div>
                    <label style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Desconto (%)</label>
                    <input type="number" min={0} max={30} step={0.5} value={formAvista.desconto} onChange={e => setFormAvista(f => ({ ...f, desconto: Number(e.target.value) }))}
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.solar, fontSize: 14, fontWeight: 700, outline: 'none' }} />
                    {formAvista.desconto > 0 && <p style={{ color: C.green, fontSize: 12, margin: '4px 0 0', fontWeight: 600 }}>→ {formatCurrency(Number(c.valorTotal) * (1 - formAvista.desconto / 100))}</p>}
                  </div>
                  <div>
                    <label style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Prazo (dias)</label>
                    <input type="number" min={0} value={formAvista.prazoDias} onChange={e => setFormAvista(f => ({ ...f, prazoDias: Number(e.target.value) }))}
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none' }} />
                  </div>
                  <div>
                    <label style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Tipo</label>
                    <select value={formAvista.tipoPrazo} onChange={e => setFormAvista(f => ({ ...f, tipoPrazo: e.target.value }))}
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.textMuted, fontSize: 12, outline: 'none' }}>
                      <option value="uteis">Dias Úteis</option>
                      <option value="corridos">Dias Corridos</option>
                    </select>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <Btn variant="ghost" onClick={() => setEditandoId(null)}>Cancelar</Btn>
                  <Btn onClick={() => { const valorFinal = formAvista.desconto > 0 ? Number(c.valorTotal) * (1 - formAvista.desconto / 100) : Number(c.valorTotal); updateCond.mutate({ propostaId, condicaoId: c.id, descricao: formAvista.desconto > 0 ? `Pagamento à Vista — ${formAvista.desconto}% de desconto` : 'Pagamento à Vista', valorTotal: valorFinal, parcelas: [{ numeroParcela: 1, descricaoEvento: formAvista.desconto > 0 ? `À vista com ${formAvista.desconto}% de desconto` : 'Pagamento à vista', percentualDoTotal: 100, valor: valorFinal, prazoDias: formAvista.prazoDias, tipoPrazo: formAvista.tipoPrazo as any }] }) }} disabled={updateCond.isLoading}>
                    {updateCond.isLoading ? '⏳ Salvando...' : '✔ Salvar'}
                  </Btn>
                </div>
              </div>
            )}

            {isEditando && c.tipo === 'parcelado_marcos' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8 }}>
                {/* Seletor % / R$ */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                  <span style={{ color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase' }}>Definir parcelas por:</span>
                  <div style={{ display: 'flex', border: `1px solid ${C.darkBorder}`, borderRadius: 7, overflow: 'hidden' }}>
                    {([['pct', '% Percentual'], ['valor', 'R$ Valor']] as const).map(([m, label]) => (
                      <button key={m} onClick={() => trocarModoParcela(m, Number(c.valorTotal))}
                        style={{ padding: '5px 12px', border: 'none', cursor: 'pointer', fontSize: 11, fontWeight: 700, fontFamily: 'inherit', background: modoParcela === m ? C.solar : 'transparent', color: modoParcela === m ? '#0C1421' : C.textDim }}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: modoParcela === 'pct' ? '10px 1fr 65px 65px 90px' : '10px 1fr 110px 65px 90px', gap: 8, marginBottom: 4, padding: '0 2px' }}>
                  {['', 'Descrição', modoParcela === 'pct' ? '%' : 'Valor (R$)', 'Dias', 'Tipo'].map(h => (
                    <span key={h} style={{ color: C.textMuted, fontSize: 10, fontWeight: 600, textTransform: 'uppercase' }}>{h}</span>
                  ))}
                </div>
                {formParcelas.map((p, j) => (
                  <div key={j} style={{ display: 'grid', gridTemplateColumns: modoParcela === 'pct' ? '10px 1fr 65px 65px 90px' : '10px 1fr 110px 65px 90px', gap: 8, alignItems: 'center' }}>
                    <span style={{ color: C.textDim, fontSize: 11, fontWeight: 700 }}>{j + 1}</span>
                    <input value={p.descricaoEvento} onChange={e => { const n = [...formParcelas]; n[j] = { ...n[j], descricaoEvento: e.target.value }; setFormParcelas(n) }}
                      style={{ padding: '7px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none' }} />
                    {modoParcela === 'pct' ? (
                      <input type="number" min={0} max={100} step={0.01} value={p.percentualDoTotal} onChange={e => { const n = [...formParcelas]; n[j] = { ...n[j], percentualDoTotal: Number(e.target.value) }; setFormParcelas(n) }}
                        style={{ width: '100%', padding: '7px 6px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.solar, fontSize: 13, fontWeight: 700, outline: 'none' }} />
                    ) : (
                      <input type="number" min={0} step={0.01} value={p.valor} onChange={e => { const n = [...formParcelas]; n[j] = { ...n[j], valor: Number(e.target.value) }; setFormParcelas(n) }}
                        style={{ width: '100%', padding: '7px 6px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.solar, fontSize: 13, fontWeight: 700, outline: 'none' }} />
                    )}
                    <input type="number" min={0} value={p.prazoDias} onChange={e => { const n = [...formParcelas]; n[j] = { ...n[j], prazoDias: Number(e.target.value) }; setFormParcelas(n) }}
                      style={{ width: '100%', padding: '7px 6px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none' }} />
                    <select value={p.tipoPrazo} onChange={e => { const n = [...formParcelas]; n[j] = { ...n[j], tipoPrazo: e.target.value }; setFormParcelas(n) }}
                      style={{ padding: '7px 6px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.textMuted, fontSize: 11, outline: 'none' }}>
                      <option value="uteis">úteis</option>
                      <option value="corridos">corridos</option>
                    </select>
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <Btn size="sm" variant="ghost" onClick={() => setFormParcelas(f => [...f, { numeroParcela: f.length + 1, descricaoEvento: `Parcela ${f.length + 1}`, percentualDoTotal: 0, valor: 0, prazoDias: 0, tipoPrazo: 'corridos' }])}>+ Parcela</Btn>
                  {formParcelas.length > 1 && <Btn size="sm" variant="ghost" onClick={() => setFormParcelas(f => f.slice(0, -1))}>- Remover</Btn>}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 8, borderTop: `1px solid ${C.darkBorder}`, flexWrap: 'wrap', gap: 8 }}>
                  {modoParcela === 'pct' ? (
                    <span style={{ fontSize: 12, fontWeight: 700, color: somaFecha ? C.green : C.danger }}>
                      Total: {totalPct.toFixed(2).replace(/\.?0+$/, '')}% {somaFecha ? '✔' : '⚠ deve ser 100%'}
                    </span>
                  ) : (
                    <span style={{ fontSize: 12, fontWeight: 700, color: somaFecha ? C.green : C.danger }}>
                      Soma: {formatCurrency(totalValor)} {somaFecha ? '✔' : `⚠ deve ser ${formatCurrency(Number(c.valorTotal))} (falta ${formatCurrency(Number(c.valorTotal) - totalValor)})`}
                    </span>
                  )}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Btn variant="ghost" onClick={() => setEditandoId(null)}>Cancelar</Btn>
                    <Btn disabled={!somaFecha || updateCond.isLoading} onClick={() => updateCond.mutate({
                      propostaId,
                      condicaoId: c.id,
                      parcelas: formParcelas.map((p, idx) => ({
                        ...p,
                        numeroParcela: idx + 1,
                        // No modo % o valor deriva do percentual; no modo R$ é o inverso
                        valor: modoParcela === 'pct'
                          ? parseFloat(((p.percentualDoTotal / 100) * Number(c.valorTotal)).toFixed(2))
                          : Number(p.valor) || 0,
                        percentualDoTotal: modoParcela === 'pct'
                          ? Number(p.percentualDoTotal) || 0
                          : (Number(c.valorTotal) > 0 ? parseFloat(((Number(p.valor) / Number(c.valorTotal)) * 100).toFixed(2)) : 0),
                        prazoDias: Number(p.prazoDias) || 0,
                      })),
                    })}>
                      {updateCond.isLoading ? '⏳ Salvando...' : '✔ Salvar'}
                    </Btn>
                  </div>
                </div>
              </div>
            )}
          </Card>
        )
      })}
    </div>
  )
}

const BLOCOS_TEXTO_EDITAVEL   = new Set(['escopo_entregas', 'consideracoes_gerais', 'observacoes_complementares'])
const BLOCOS_COM_CATALOGO     = new Set(['garantias', 'consideracoes_gerais', 'escopo_entregas', 'fornecedores', 'regulamentacao', 'como_funciona', 'observacoes_complementares'])
const BLOCOS_OBRIGATORIOS_PDF = new Set(['garantias', 'escopo_entregas'])
const BLOCOS_MULTISELECT      = new Set(['consideracoes_gerais', 'escopo_entregas', 'observacoes_complementares'])
const BLOCOS_LABELS: Record<string, string> = {
  capa: 'Capa', resumo_proposta: 'Resumo da Proposta',
  apresentacao_empresa: 'Apresentação da Empresa',
  o_que_inclui: 'O que inclui', como_funciona: 'Como funciona',
  regulamentacao: 'Regulamentação', diferenciais: 'Diferenciais',
  garantias: 'Garantias', fornecedores: 'Fornecedores',
  dimensionamento: 'Dimensionamento', equipamentos: 'Equipamentos',
  cronograma: 'Cronograma', analise_financeira: 'Análise Financeira',
  indicadores_financeiros: 'Indicadores Financeiros', fluxo_caixa: 'Fluxo de Caixa',
  reducao_conta: 'Redução da Conta', condicoes_comerciais: 'Condições Comerciais',
  formas_pagamento: 'Formas de Pagamento', aceite: 'Aceite da Proposta',
  contato: 'Contato e Endereço', escopo_servico: 'Escopo do Serviço',
  escopo_entregas: 'O que Propomos Entregar', consideracoes_gerais: 'Considerações Gerais',
  observacoes_complementares: 'Observações Complementares',
}

const DEFAULT_CONSIDERACOES_PREVIEW = `- **Atendimento:** Horário comercial, segunda a sexta das 8h às 18h.
- **Autoria do Orçamento:** Uso exclusivo desta negociação.
- **Encargos e Taxas:** Taxas e licenças são responsabilidade do contratante.
- **Etapa Única:** Execução contínua, salvo acordo formal em contrário.
- **Garantia:** 90 dias contra defeitos de execução.
- **Horário Comercial:** Serviços noturnos ou fins de semana cobrados à parte.`

// ocultarTipos: blocos que não se aplicam a este tipo de proposta e não devem
// nem aparecer para ligar/desligar (ex.: Regulamentação em proposta de serviço,
// que é texto de energia fotovoltaica e o PDF de serviço não imprime).
function TabBlocos({ blocos, propostaId, textos, ocultarTipos }: any) {
  const utils = trpc.useUtils()
  const updateBlocos = trpc.proposta.updateBlocos.useMutation({
    onSuccess: () => utils.proposta.byId.invalidate({ id: propostaId }),
  })
  const { data: todosModelos } = (trpc as any).modeloBloco.list.useQuery()

  const [estado, setEstado]         = useState<any[]>(blocos ?? [])
  const [editandoId, setEditandoId] = useState<number | null>(null)
  const [textoEditando, setTextoEditando] = useState('')
  const [modoCustom, setModoCustom] = useState(false)

  const toggle = (id: number) => {
    const novos = estado.map(b => b.id === id ? { ...b, ativo: !b.ativo } : b)
    setEstado(novos)
    updateBlocos.mutate({ propostaId, blocos: novos.map(b => ({ id: b.id, ativo: b.ativo, ordem: b.ordem })) })
  }

  const abrirPainel = (b: any) => {
    if (editandoId === b.id) { setEditandoId(null); return }
    setTextoEditando(b.textoOverride ?? '')
    setModoCustom(false)
    setEditandoId(b.id)
  }

  const aplicarModelo = (b: any, conteudo: string) => {
    updateBlocos.mutate({ propostaId, blocos: [{ id: b.id, ativo: b.ativo, ordem: b.ordem, textoOverride: conteudo }] })
    setEstado(est => est.map(x => x.id === b.id ? { ...x, textoOverride: conteudo } : x))
    setEditandoId(null)
  }

  const toggleModeloMulti = (m: any) => {
    const conteudo = m.conteudo.trim()
    setTextoEditando(prev => {
      if (prev.includes(conteudo)) {
        return prev.replace(conteudo, '').replace(/\n{3,}/g, '\n\n').trim()
      }
      return prev ? prev.trim() + '\n\n' + conteudo : conteudo
    })
  }

  const salvarTexto = (b: any) => {
    const novoTexto = textoEditando.trim() || null
    updateBlocos.mutate({ propostaId, blocos: [{ id: b.id, ativo: b.ativo, ordem: b.ordem, textoOverride: novoTexto }] })
    setEstado(est => est.map(x => x.id === b.id ? { ...x, textoOverride: novoTexto } : x))
    setEditandoId(null)
  }

  const visiveis = estado.filter(b => !(ocultarTipos ?? []).includes(b.tipoBloco))
  const ativos   = visiveis.filter(b => b.ativo).length
  const inativos = visiveis.length - ativos

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <p style={{ color: C.textMuted, fontSize: 12, margin: 0 }}>Ative ou desative os blocos. Blocos marcados <span style={{ color: '#F59E0B', fontWeight: 700 }}>OBR</span> exigem modelo selecionado para gerar o PDF.</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <span style={{ background: `${C.green}15`, color: C.green, border: `1px solid ${C.green}30`, borderRadius: 6, padding: '2px 10px', fontSize: 11, fontWeight: 700 }}>{ativos} ativos</span>
          <span style={{ background: `${C.darkBorder}40`, color: C.textMuted, borderRadius: 6, padding: '2px 10px', fontSize: 11, fontWeight: 700 }}>{inativos} inativos</span>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {estado.map((b, i) => {
          if ((ocultarTipos ?? []).includes(b.tipoBloco)) return null
          const isConsideracoes = b.tipoBloco === 'consideracoes_gerais'
          const isEscopoEntregas = b.tipoBloco === 'escopo_entregas'
          const isMultiselect = BLOCOS_MULTISELECT.has(b.tipoBloco)
          const fixedText: string = textos?.['consideracoes_gerais']?.conteudo || DEFAULT_CONSIDERACOES_PREVIEW
          const temConteudo = b.textoOverride !== null && b.textoOverride !== undefined
          const isObrigatorio = BLOCOS_OBRIGATORIOS_PDF.has(b.tipoBloco)
          const isBloqueado = isObrigatorio && b.ativo && !temConteudo
          const temCatalogo = BLOCOS_COM_CATALOGO.has(b.tipoBloco)
          const modelosBloco = ((todosModelos as any[]) ?? []).filter((m: any) => m.tipoBloco === b.tipoBloco)
          const textoAtual = b.textoOverride

          return (
            <div key={b.id ?? i}>
              <Card style={{
                padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 12,
                opacity: b.ativo ? 1 : 0.45, transition: 'opacity 0.2s',
                borderLeft: isBloqueado ? `3px solid #EF4444` : b.ativo ? `3px solid ${C.green}` : `3px solid ${C.darkBorder}`,
              }}>
                <span style={{ color: C.textDim, fontSize: 11, fontFamily: 'monospace', minWidth: 20, fontWeight: 700 }}>{String(i + 1).padStart(2, '0')}</span>
                <span style={{ flex: 1, color: b.ativo ? C.text : C.textMuted, fontSize: 13, fontWeight: b.ativo ? 500 : 400 }}>
                  {BLOCOS_LABELS[b.tipoBloco] ?? b.tipoBloco}
                </span>

                {/* Badges de status */}
                {isObrigatorio && b.ativo && (
                  <span style={{ fontSize: 9, background: '#F59E0B15', color: '#F59E0B', border: '1px solid #F59E0B40', borderRadius: 4, padding: '1px 5px', fontWeight: 700, letterSpacing: '0.05em' }}>OBR</span>
                )}
                {isBloqueado && (
                  <span style={{ fontSize: 10, background: '#EF444420', color: '#EF4444', border: '1px solid #EF444440', borderRadius: 5, padding: '2px 7px', fontWeight: 600 }}>
                    ⛔ Sem modelo
                  </span>
                )}
                {temConteudo && !isBloqueado && isMultiselect && (
                  <span style={{ fontSize: 10, background: `${C.green}15`, color: C.green, border: `1px solid ${C.green}30`, borderRadius: 5, padding: '2px 7px', fontWeight: 600 }}>
                    ✔ {isConsideracoes ? 'Itens específicos' : 'Conteúdo definido'}
                  </span>
                )}
                {temConteudo && !isMultiselect && BLOCOS_COM_CATALOGO.has(b.tipoBloco) && !isBloqueado && (
                  <span style={{ fontSize: 10, background: `${C.green}15`, color: C.green, border: `1px solid ${C.green}30`, borderRadius: 5, padding: '2px 7px', fontWeight: 600 }}>
                    ✔ Modelo aplicado
                  </span>
                )}

                {/* Botão expandir painel */}
                {(temCatalogo || BLOCOS_TEXTO_EDITAVEL.has(b.tipoBloco)) && (
                  <button
                    onClick={() => abrirPainel(b)}
                    style={{ background: 'none', border: `1px solid ${editandoId === b.id ? C.solar : C.darkBorder}`, borderRadius: 6, padding: '3px 9px', fontSize: 11, color: editandoId === b.id ? C.solar : C.textDim, cursor: 'pointer' }}
                  >
                    {editandoId === b.id ? '▲ Fechar' : (isConsideracoes ? '✍️ Itens específicos' : temCatalogo ? '📋 Modelos' : '✏️ Texto')}
                  </button>
                )}
                <Toggle checked={b.ativo} onChange={() => toggle(b.id)} />
              </Card>

              {/* Painel expandido */}
              {editandoId === b.id && (
                <div style={{ background: C.dark, border: `1px solid ${C.darkBorder}`, borderTop: 'none', borderRadius: '0 0 10px 10px', padding: '16px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>

                  {isConsideracoes ? (
                    /* ── CONSIDERAÇÕES GERAIS: fixed + specific items ── */
                    <>
                      <div>
                        <p style={{ color: C.textDim, fontSize: 11, fontWeight: 600, margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                          📌 Itens fixos (configuração da empresa)
                        </p>
                        <div style={{ background: '#0A0F1A', border: `1px solid ${C.darkBorder}`, borderRadius: 8, padding: '10px 12px', opacity: 0.6 }}>
                          {fixedText.split('\n').filter(Boolean).map((l, idx) => (
                            <div key={idx} style={{ color: C.textMuted, fontSize: 11.5, fontFamily: 'monospace', lineHeight: 1.7 }}>{l}</div>
                          ))}
                        </div>
                        <p style={{ color: C.textDim, fontSize: 10, margin: '5px 0 0' }}>
                          Editar itens fixos: <strong style={{ color: C.accent }}>Configurações → Textos Institucionais → Considerações Gerais</strong>
                        </p>
                      </div>

                      {/* Modelo picker para itens específicos — multi-select */}
                      {modelosBloco.length > 0 && (
                        <div>
                          <p style={{ color: C.textDim, fontSize: 11, fontWeight: 600, margin: '0 0 8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                            📋 Modelos — selecione quantos quiser
                          </p>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {modelosBloco.map((m: any) => {
                              const selecionado = textoEditando.includes(m.conteudo.trim())
                              return (
                                <button key={m.id} onClick={() => toggleModeloMulti(m)} style={{
                                  background: selecionado ? `${C.solar}20` : '#0A0F1A',
                                  border: `1px solid ${selecionado ? C.solar : C.darkBorder}`,
                                  borderRadius: 8, padding: '8px 12px', cursor: 'pointer', textAlign: 'left', maxWidth: 200,
                                  display: 'flex', alignItems: 'flex-start', gap: 8,
                                }}>
                                  <span style={{ fontSize: 13, flexShrink: 0, color: selecionado ? C.solar : C.textDim }}>{selecionado ? '☑' : '☐'}</span>
                                  <div>
                                    <div style={{ color: selecionado ? C.solar : C.text, fontSize: 12, fontWeight: 600 }}>{m.titulo}</div>
                                    <div style={{ color: C.textDim, fontSize: 10, marginTop: 2, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', maxWidth: 150 }}>
                                      {m.conteudo.split('\n')[0]?.replace(/^[-•*]\s*/, '').substring(0, 50)}
                                    </div>
                                  </div>
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      <div>
                        <p style={{ color: C.textDim, fontSize: 11, fontWeight: 600, margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                          ✍️ Itens específicos desta proposta
                        </p>
                        <TextareaNegrito
                          value={textoEditando}
                          onChange={e => setTextoEditando(e.target.value)}
                          rows={6}
                          style={{ width: '100%', background: '#0A0F1A', border: `1px solid ${C.darkBorder}`, borderRadius: 8, padding: '10px 12px', color: C.text, fontSize: 12, fontFamily: 'monospace', lineHeight: 1.6, resize: 'vertical' }}
                          placeholder={'- **Acesso ao local:** O contratante garantirá acesso livre.\n- **Materiais excluídos:** Tubulações existentes não incluídas.'}
                        />
                        <p style={{ color: C.textDim, fontSize: 10, margin: '5px 0 0' }}>
                          Use <code style={{ background: C.darkBorder, padding: '1px 4px', borderRadius: 3 }}>- **Título:** texto</code> para cada item.
                        </p>
                      </div>
                      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                        <Btn size="sm" variant="ghost" onClick={() => setEditandoId(null)}>Cancelar</Btn>
                        <Btn size="sm" onClick={() => salvarTexto(b)} disabled={updateBlocos.isLoading}>{updateBlocos.isLoading ? 'Salvando...' : 'Salvar'}</Btn>
                      </div>
                    </>
                  ) : isEscopoEntregas ? (
                    /* ── O QUE PROPOMOS ENTREGAR: multi-select + textarea ── */
                    <>
                      {isBloqueado && (
                        <div style={{ background: '#EF444415', border: '1px solid #EF444430', borderRadius: 8, padding: '10px 14px', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                          <span style={{ fontSize: 14 }}>⛔</span>
                          <p style={{ color: '#EF4444', fontSize: 12, margin: 0, lineHeight: 1.5 }}>
                            Este bloco é <strong>obrigatório</strong>. Selecione modelos abaixo ou escreva itens manualmente. Sem conteúdo, o PDF não poderá ser gerado.
                          </p>
                        </div>
                      )}

                      {modelosBloco.length > 0 ? (
                        <div>
                          <p style={{ color: C.textDim, fontSize: 11, fontWeight: 600, margin: '0 0 8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                            📋 Selecione os itens — múltipla seleção permitida
                          </p>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {modelosBloco.map((m: any) => {
                              const selecionado = textoEditando.includes(m.conteudo.trim())
                              return (
                                <button key={m.id} onClick={() => toggleModeloMulti(m)} style={{
                                  background: selecionado ? `${C.solar}15` : '#0A0F1A',
                                  border: `2px solid ${selecionado ? C.solar : C.darkBorder}`,
                                  borderRadius: 10, padding: '12px 14px', cursor: 'pointer', textAlign: 'left',
                                  display: 'flex', alignItems: 'flex-start', gap: 12,
                                }}>
                                  <span style={{
                                    minWidth: 20, height: 20, borderRadius: 4, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                    background: selecionado ? C.solar : C.darkBorder, color: selecionado ? '#000' : C.textDim, fontSize: 11, fontWeight: 700, flexShrink: 0, marginTop: 2,
                                  }}>{selecionado ? '✔' : ''}</span>
                                  <div style={{ flex: 1 }}>
                                    <div style={{ color: selecionado ? C.solar : C.text, fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>{m.titulo}</div>
                                    <div style={{ color: C.textDim, fontSize: 11, fontFamily: 'monospace', lineHeight: 1.6 }}>
                                      {m.conteudo.split('\n').slice(0, 3).map((l: string, idx: number) => (
                                        <div key={idx} style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{l}</div>
                                      ))}
                                      {m.conteudo.split('\n').length > 3 && <div style={{ color: C.textDim, fontSize: 10 }}>+{m.conteudo.split('\n').length - 3} linhas...</div>}
                                    </div>
                                  </div>
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      ) : (
                        <div style={{ background: '#0A0F1A', borderRadius: 8, padding: '14px 16px', textAlign: 'center' }}>
                          <p style={{ color: C.textMuted, fontSize: 12, margin: '0 0 6px' }}>Nenhum modelo cadastrado para este bloco.</p>
                          <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>
                            Crie modelos em <strong style={{ color: C.accent }}>Configurações → Modelos de Bloco</strong>
                          </p>
                        </div>
                      )}

                      <div>
                        <p style={{ color: C.textDim, fontSize: 11, fontWeight: 600, margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                          ✍️ Adições manuais / editar conteúdo
                        </p>
                        <TextareaNegrito
                          value={textoEditando}
                          onChange={e => setTextoEditando(e.target.value)}
                          rows={6}
                          style={{ width: '100%', background: '#0A0F1A', border: `1px solid ${C.darkBorder}`, borderRadius: 8, padding: '10px 12px', color: C.text, fontSize: 12, fontFamily: 'monospace', lineHeight: 1.6, resize: 'vertical' }}
                          placeholder={'- Fornecimento e instalação dos equipamentos\n- Comissionamento do sistema\n- Documentação técnica'}
                        />
                        <p style={{ color: C.textDim, fontSize: 10, margin: '5px 0 0' }}>
                          Use <code style={{ background: C.darkBorder, padding: '1px 4px', borderRadius: 3 }}>- Item</code> para cada entrega.
                        </p>
                      </div>

                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                        <div>
                          {(textoEditando.trim() || temConteudo) && (
                            <Btn size="sm" variant="ghost" onClick={() => { setTextoEditando(''); aplicarModelo(b, '') }} style={{ color: C.textDim, borderColor: C.darkBorder }}>
                              ✕ Remover tudo
                            </Btn>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <Btn size="sm" variant="ghost" onClick={() => setEditandoId(null)}>Cancelar</Btn>
                          <Btn size="sm" onClick={() => salvarTexto(b)} disabled={updateBlocos.isLoading}>{updateBlocos.isLoading ? 'Salvando...' : 'Salvar'}</Btn>
                        </div>
                      </div>
                    </>
                  ) : temCatalogo ? (
                    /* ── BLOCO COM CATÁLOGO (garantias, fornecedores, regulamentacao, como_funciona) ── */
                    <>
                      {isBloqueado && (
                        <div style={{ background: '#EF444415', border: '1px solid #EF444430', borderRadius: 8, padding: '10px 14px', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                          <span style={{ fontSize: 14 }}>⛔</span>
                          <p style={{ color: '#EF4444', fontSize: 12, margin: 0, lineHeight: 1.5 }}>
                            Este bloco é <strong>obrigatório</strong>. Selecione um modelo abaixo ou escreva um texto personalizado. Sem conteúdo, o PDF não poderá ser gerado.
                          </p>
                        </div>
                      )}

                      {!modoCustom ? (
                        <>
                          {modelosBloco.length > 0 ? (
                            <div>
                              <p style={{ color: C.textDim, fontSize: 11, fontWeight: 600, margin: '0 0 8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                📋 Selecione um modelo
                              </p>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {modelosBloco.map((m: any) => {
                                  const selecionado = textoAtual === m.conteudo
                                  return (
                                    <button key={m.id} onClick={() => aplicarModelo(b, m.conteudo)} style={{
                                      background: selecionado ? `${C.solar}15` : '#0A0F1A',
                                      border: `2px solid ${selecionado ? C.solar : C.darkBorder}`,
                                      borderRadius: 10, padding: '12px 14px', cursor: 'pointer', textAlign: 'left',
                                      display: 'flex', alignItems: 'flex-start', gap: 12,
                                    }}>
                                      <span style={{
                                        minWidth: 20, height: 20, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                        background: selecionado ? C.solar : C.darkBorder, color: selecionado ? '#000' : C.textDim, fontSize: 10, fontWeight: 700, flexShrink: 0, marginTop: 2,
                                      }}>{selecionado ? '✔' : ''}</span>
                                      <div style={{ flex: 1 }}>
                                        <div style={{ color: selecionado ? C.solar : C.text, fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>{m.titulo}</div>
                                        <div style={{ color: C.textDim, fontSize: 11, fontFamily: 'monospace', lineHeight: 1.6 }}>
                                          {m.conteudo.split('\n').slice(0, 3).map((l: string, idx: number) => (
                                            <div key={idx} style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{l}</div>
                                          ))}
                                          {m.conteudo.split('\n').length > 3 && <div style={{ color: C.textDim, fontSize: 10 }}>+{m.conteudo.split('\n').length - 3} linhas...</div>}
                                        </div>
                                      </div>
                                    </button>
                                  )
                                })}
                              </div>
                            </div>
                          ) : (
                            <div style={{ background: '#0A0F1A', borderRadius: 8, padding: '14px 16px', textAlign: 'center' }}>
                              <p style={{ color: C.textMuted, fontSize: 12, margin: '0 0 6px' }}>Nenhum modelo cadastrado para este bloco.</p>
                              <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>
                                Crie modelos em <strong style={{ color: C.accent }}>Configurações → Modelos de Bloco</strong>
                              </p>
                            </div>
                          )}

                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', gap: 8 }}>
                              {temConteudo && (
                                <Btn size="sm" variant="ghost" onClick={() => aplicarModelo(b, '')} style={{ color: C.textDim, borderColor: C.darkBorder }}>
                                  ✕ Remover conteúdo
                                </Btn>
                              )}
                            </div>
                            <Btn size="sm" variant="ghost" onClick={() => { setTextoEditando(textoAtual ?? ''); setModoCustom(true) }}>
                              ✏️ Escrever personalizado
                            </Btn>
                          </div>
                        </>
                      ) : (
                        /* Modo texto customizado */
                        <>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <p style={{ color: C.textDim, fontSize: 11, fontWeight: 600, margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em' }}>✏️ Texto personalizado</p>
                            {modelosBloco.length > 0 && (
                              <button onClick={() => setModoCustom(false)} style={{ background: 'none', border: 'none', color: C.accent, fontSize: 11, cursor: 'pointer' }}>
                                ← Voltar aos modelos
                              </button>
                            )}
                          </div>
                          <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>
                            Use <code style={{ background: C.darkBorder, padding: '1px 4px', borderRadius: 3 }}>- Item</code> para listas e <code style={{ background: C.darkBorder, padding: '1px 4px', borderRadius: 3 }}>- **Título:** texto</code> para destaque.
                          </p>
                          <TextareaNegrito
                            value={textoEditando}
                            onChange={e => setTextoEditando(e.target.value)}
                            rows={8}
                            style={{ width: '100%', background: '#0A0F1A', border: `1px solid ${C.darkBorder}`, borderRadius: 8, padding: '10px 12px', color: C.text, fontSize: 12, fontFamily: 'monospace', lineHeight: 1.6, resize: 'vertical' }}
                            placeholder={'- **Garantia do fabricante:** 12 anos para módulos\n- **Garantia de instalação:** 5 anos contra defeitos'}
                          />
                          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                            <Btn size="sm" variant="ghost" onClick={() => setEditandoId(null)}>Cancelar</Btn>
                            <Btn size="sm" onClick={() => salvarTexto(b)} disabled={updateBlocos.isLoading}>
                              {updateBlocos.isLoading ? 'Salvando...' : 'Salvar'}
                            </Btn>
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    /* ── BLOCO SEM CATÁLOGO (texto livre simples) ── */
                    <>
                      <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>
                        Use <code style={{ background: C.darkBorder, padding: '1px 4px', borderRadius: 3 }}>- Item</code> para listas e <code style={{ background: C.darkBorder, padding: '1px 4px', borderRadius: 3 }}>- **Título:** texto</code> para destaque. Deixe vazio para usar o padrão.
                      </p>
                      <TextareaNegrito
                        value={textoEditando}
                        onChange={e => setTextoEditando(e.target.value)}
                        rows={8}
                        style={{ width: '100%', background: '#0A0F1A', border: `1px solid ${C.darkBorder}`, borderRadius: 8, padding: '10px 12px', color: C.text, fontSize: 12, fontFamily: 'monospace', lineHeight: 1.6, resize: 'vertical' }}
                        placeholder={'- Fornecimento e instalação do painel X\n- Configuração do sistema Y'}
                      />
                      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                        <Btn size="sm" variant="ghost" onClick={() => setEditandoId(null)}>Cancelar</Btn>
                        <Btn size="sm" onClick={() => salvarTexto(b)} disabled={updateBlocos.isLoading}>
                          {updateBlocos.isLoading ? 'Salvando...' : 'Salvar'}
                        </Btn>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ─── ABA: ITENS DO SERVIÇO ───────────────────────────────────────────
function TabItensServico({ itens, propostaId, tituloServico }: { itens: any[]; propostaId: number; tituloServico?: string | null }) {
  const utils = trpc.useUtils()
  const updateItens = trpc.proposta.updateItensServico.useMutation({
    onSuccess: () => { utils.proposta.byId.invalidate({ id: propostaId }); setEditando(false) },
    onError: (e) => alert('Erro: ' + e.message),
  })

  const [editando, setEditando] = useState(false)
  const [form, setForm] = useState<{ id: number; descricao: string; unidade: string; quantidade: string; valorUnitario: string }[]>(
    (itens ?? []).map((item, i) => ({
      id: i,
      descricao: item.descricao,
      unidade: item.unidade ?? 'un',
      quantidade: String(item.quantidade),
      valorUnitario: String(item.valorUnitario),
    }))
  )

  const UNIDADES = ['un', 'm', 'm²', 'm³', 'h', 'km', 'kg', 'l', 'pc', 'vb']
  const totalItem = (i: typeof form[0]) => (parseFloat(i.quantidade) || 0) * (parseFloat(i.valorUnitario) || 0)
  const totalGeral = (editando ? form : itens ?? []).reduce((s, i) => s + (editando ? totalItem(i as any) : Number(i.valorTotal)), 0)

  const salvar = () => {
    const validos = form.filter(i => i.descricao.trim() && parseFloat(i.quantidade) > 0)
    if (validos.length === 0) { alert('Adicione ao menos um item válido'); return }
    updateItens.mutate({
      propostaId,
      itens: validos.map((i, idx) => ({
        descricao: i.descricao.trim(),
        unidade: i.unidade,
        quantidade: parseFloat(i.quantidade),
        valorUnitario: parseFloat(i.valorUnitario) || 0,
        ordem: idx + 1,
      })),
    })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {tituloServico && (
        <div style={{ padding: '12px 16px', background: `${C.solar}10`, borderRadius: 10, border: `1px solid ${C.solar}30` }}>
          <span style={{ color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Serviço</span>
          <p style={{ color: C.text, fontSize: 15, fontWeight: 700, margin: '4px 0 0' }}>{tituloServico}</p>
        </div>
      )}

      <Card style={{ padding: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <p style={{ color: C.text, fontSize: 13, fontWeight: 700, margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Itens e Serviços</p>
          <Btn size="sm" variant="ghost" onClick={() => { setEditando(!editando); if (!editando) setForm((itens ?? []).map((item, i) => ({ id: i, descricao: item.descricao, unidade: item.unidade ?? 'un', quantidade: String(item.quantidade), valorUnitario: String(item.valorUnitario) }))) }}>
            {editando ? '✖ Cancelar' : '✏️ Editar Itens'}
          </Btn>
        </div>

        {editando ? (
          <div>
            {/* Cabeçalho */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px 100px 120px 100px 32px', gap: 8, marginBottom: 8, padding: '0 4px' }}>
              {['Descrição', 'Un.', 'Qtd.', 'Valor Unit.', 'Total', ''].map(h => (
                <span key={h} style={{ color: C.textMuted, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{h}</span>
              ))}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {form.map((item, idx) => (
                <div key={item.id} style={{ display: 'grid', gridTemplateColumns: '1fr 80px 100px 120px 100px 32px', gap: 8, alignItems: 'center' }}>
                  <input value={item.descricao} onChange={e => setForm(f => f.map((r, i) => i === idx ? { ...r, descricao: e.target.value } : r))}
                    style={{ padding: '8px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none', boxSizing: 'border-box', width: '100%' }} />
                  <select value={item.unidade} onChange={e => setForm(f => f.map((r, i) => i === idx ? { ...r, unidade: e.target.value } : r))}
                    style={{ padding: '8px 6px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none', width: '100%' }}>
                    {UNIDADES.map(u => <option key={u} value={u}>{u}</option>)}
                  </select>
                  <input type="number" min="0" step="0.001" value={item.quantidade} onChange={e => setForm(f => f.map((r, i) => i === idx ? { ...r, quantidade: e.target.value } : r))}
                    style={{ padding: '8px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none', textAlign: 'right', boxSizing: 'border-box', width: '100%' }} />
                  <input type="number" min="0" step="0.01" value={item.valorUnitario} onChange={e => setForm(f => f.map((r, i) => i === idx ? { ...r, valorUnitario: e.target.value } : r))}
                    style={{ padding: '8px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none', textAlign: 'right', boxSizing: 'border-box', width: '100%' }} />
                  <span style={{ color: C.text, fontSize: 12, fontWeight: 600, textAlign: 'right' }}>{formatCurrency(totalItem(item))}</span>
                  <button onClick={() => form.length > 1 && setForm(f => f.filter((_, i) => i !== idx))} disabled={form.length === 1}
                    style={{ background: 'none', border: 'none', color: form.length === 1 ? C.textMuted : '#F85149', cursor: form.length === 1 ? 'default' : 'pointer', fontSize: 16, fontWeight: 700 }}>×</button>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 14, alignItems: 'center' }}>
              <Btn size="sm" variant="ghost" onClick={() => setForm(f => [...f, { id: Date.now(), descricao: '', unidade: 'un', quantidade: '1', valorUnitario: '' }])}>+ Adicionar Item</Btn>
              <Btn size="sm" onClick={salvar} disabled={updateItens.isLoading}>{updateItens.isLoading ? 'Salvando...' : 'Salvar Itens'}</Btn>
            </div>
          </div>
        ) : (
          <div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px 100px 120px 120px', gap: 8, marginBottom: 8, padding: '0 4px' }}>
              {['Descrição', 'Un.', 'Qtd.', 'Valor Unit.', 'Total'].map(h => (
                <span key={h} style={{ color: C.textMuted, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{h}</span>
              ))}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {(itens ?? []).map((item: any, idx: number) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 80px 100px 120px 120px', gap: 8, alignItems: 'center', padding: '10px 4px', borderBottom: `1px solid ${C.darkBorder}30` }}>
                  <span style={{ color: C.text, fontSize: 13 }}>{item.descricao}</span>
                  <span style={{ color: C.textDim, fontSize: 12, textAlign: 'center' }}>{item.unidade}</span>
                  <span style={{ color: C.textDim, fontSize: 12, textAlign: 'right' }}>{Number(item.quantidade).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}</span>
                  <span style={{ color: C.textDim, fontSize: 12, textAlign: 'right' }}>{formatCurrency(item.valorUnitario)}</span>
                  <span style={{ color: C.text, fontSize: 13, fontWeight: 700, textAlign: 'right' }}>{formatCurrency(item.valorTotal)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16, paddingTop: 16, borderTop: `1px solid ${C.darkBorder}` }}>
          <div style={{ textAlign: 'right' }}>
            <div style={{ color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>Total da Proposta</div>
            <div style={{ color: C.solar, fontSize: 22, fontWeight: 800 }}>{formatCurrency(totalGeral)}</div>
          </div>
        </div>
      </Card>
    </div>
  )
}

// ─── PRAZO DE EXECUÇÃO ───────────────────────────────────────────────
function PrazoExecucaoBar({ proposta, propostaId }: { proposta: any; propostaId: number }) {
  const utils = trpc.useUtils()
  const updatePrazo = trpc.proposta.updatePrazoExecucao.useMutation({
    onSuccess: () => { utils.proposta.byId.invalidate({ id: propostaId }); setEditando(false) },
    onError: (e) => alert('Erro: ' + e.message),
  })
  const [editando, setEditando] = useState(false)
  const [valor, setValor] = useState(proposta.prazoExecucao ?? '')

  if (!editando) {
    return (
      <div style={{ padding: '8px 24px', background: `${C.darkBorder}30`, borderBottom: `1px solid ${C.darkBorder}`, display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>⏱ Prazo de Execução:</span>
        <span style={{ color: proposta.prazoExecucao ? C.text : C.textMuted, fontSize: 13, flex: 1 }}>
          {proposta.prazoExecucao || <em style={{ color: C.textMuted }}>Não informado</em>}
        </span>
        <button onClick={() => { setValor(proposta.prazoExecucao ?? ''); setEditando(true) }}
          style={{ background: 'none', border: 'none', color: C.textDim, cursor: 'pointer', fontSize: 12, padding: '2px 8px', borderRadius: 5 }}>✏️ Editar</button>
      </div>
    )
  }

  return (
    <div style={{ padding: '8px 24px', background: `${C.solar}08`, borderBottom: `1px solid ${C.solar}30`, display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ color: C.solar, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>⏱ Prazo de Execução:</span>
      <input value={valor} onChange={e => setValor(e.target.value)} placeholder="Ex: 30 dias úteis após aprovação"
        style={{ flex: 1, padding: '6px 10px', borderRadius: 7, background: C.dark, border: `1px solid ${C.solar}60`, color: C.text, fontSize: 13, outline: 'none' }}
        onKeyDown={e => { if (e.key === 'Enter') updatePrazo.mutate({ propostaId, prazoExecucao: valor }) }}
        autoFocus
      />
      <Btn size="sm" variant="ghost" onClick={() => setEditando(false)}>Cancelar</Btn>
      <Btn size="sm" onClick={() => updatePrazo.mutate({ propostaId, prazoExecucao: valor })} disabled={updatePrazo.isLoading}>
        {updatePrazo.isLoading ? '...' : '✔ Salvar'}
      </Btn>
    </div>
  )
}

// ─── Modal: Editar dados gerais da proposta ───────────────────────────────────
function ModalEditarDados({ proposta, isServico, isLoading, onClose, onSalvar }: any) {
  const [form, setForm] = useState({
    dataEmissao:         String(proposta.dataEmissao ?? '').slice(0, 10),
    dataValidade:        String(proposta.dataValidade ?? '').slice(0, 10),
    tituloServico:       proposta.tituloServico ?? '',
    observacoesInternas: proposta.observacoesInternas ?? '',
    responsavelId:       (proposta.responsavelId ?? null) as number | null,
  })

  const inpSt: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box',
    background: '#0C1828', border: '1px solid #1E3050',
    borderRadius: 8, padding: '8px 12px', color: '#C8D8EC',
    fontSize: 13, outline: 'none', fontFamily: 'inherit',
  }
  const lblSt: React.CSSProperties = {
    fontSize: 10, color: '#7488A8', fontWeight: 700,
    textTransform: 'uppercase', letterSpacing: '0.06em',
    display: 'block', marginBottom: 4,
  }

  const handleSalvar = () => {
    if (!form.dataEmissao) { alert('Informe a data de emissão'); return }
    if (!form.responsavelId) { alert('Selecione o responsável pela proposta'); return }
    onSalvar({
      dataEmissao:         form.dataEmissao,
      dataValidade:        form.dataValidade || null,
      tituloServico:       form.tituloServico || null,
      observacoesInternas: form.observacoesInternas || null,
      responsavelId:       form.responsavelId,
    })
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#00000088', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{ background: '#131F30', border: '1px solid #1E3050', borderRadius: 14, padding: 28, width: 480, maxWidth: '95vw', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <h3 style={{ color: '#E2EAF5', fontSize: 16, fontWeight: 700, margin: 0 }}>✏ Editar Dados da Proposta</h3>

        <ResponsavelPropostaSelect
          value={form.responsavelId}
          onChange={id => setForm(f => ({ ...f, responsavelId: id }))}
          labelStyle={lblSt}
          selectStyle={inpSt}
          preencherComLogado={false}
        />

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          <div>
            <label style={lblSt}>Data de Emissão *</label>
            <input type="date" value={form.dataEmissao} onChange={e => setForm(f => ({ ...f, dataEmissao: e.target.value }))} style={inpSt} />
          </div>
          <div>
            <label style={lblSt}>Data de Validade</label>
            <input type="date" value={form.dataValidade} onChange={e => setForm(f => ({ ...f, dataValidade: e.target.value }))} style={inpSt} />
            <div style={{ fontSize: 10, color: '#6A80A2', marginTop: 3 }}>Deixe em branco para sem validade</div>
          </div>
        </div>

        <div>
          <label style={lblSt}>{isServico ? 'Título do Serviço' : 'Título da Proposta'}</label>
          <input value={form.tituloServico} onChange={e => setForm(f => ({ ...f, tituloServico: e.target.value }))} placeholder={isServico ? 'Ex: Instalação de CFTV — Bloco A' : 'Ex: Sistema Fotovoltaico 12 kWp — Casa de Praia'} style={inpSt} />
          <div style={{ fontSize: 10, color: '#6A80A2', marginTop: 3 }}>Aparece na listagem de propostas — use para diferenciar propostas do mesmo cliente</div>
        </div>

        <div>
          <label style={lblSt}>Observações Internas</label>
          <textarea value={form.observacoesInternas} onChange={e => setForm(f => ({ ...f, observacoesInternas: e.target.value }))}
            placeholder="Notas internas — não aparecem no PDF"
            rows={3} style={{ ...inpSt, resize: 'vertical' as const }} />
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
          <button onClick={onClose} style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid #1E3050', background: 'transparent', color: '#7488A8', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
            Cancelar
          </button>
          <button onClick={handleSalvar} disabled={isLoading} style={{ padding: '8px 20px', borderRadius: 8, border: 'none', background: '#F5A623', color: '#0C1421', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>
            {isLoading ? '⏳ Salvando...' : '✔ Salvar Alterações'}
          </button>
        </div>
      </div>
    </div>
  )
}

// Força remontagem completa ao navegar entre propostas (ex.: clonar → abrir a
// nova). React Router NÃO remonta o componente só porque o :id da URL mudou
// (mesma rota, param diferente) — sem isso, estado local como "modal de clonar
// aberto" ou a aba selecionada permanecia da proposta anterior, permitindo
// clonar de novo (e de novo) só clicando em "Confirmar" outra vez.
export function PropostaDetailPage() {
  const { id } = useParams()
  return <PropostaDetailPageInner key={id} />
}

function PropostaDetailPageInner() {
  const { id }    = useParams()
  const navigate  = useNavigate()
  const location  = useLocation()
  const isMobile  = useIsMobile()
  // Ao abrir uma proposta recém-clonada, já entra direto em modo de edição do
  // Dimensionamento — é sempre o primeiro ajuste necessário (quantitativos).
  const abrirEmEdicao = Boolean((location.state as any)?.abrirDimensionamentoEmEdicao)
  const [tabSolar, setTabSolar]         = useState('dimensionamento')
  const [tabServico, setTabServico]     = useState('itens')
  const [gerandoPdf, setGerandoPdf] = useState(false)
  const [gerandoContrato, setGerandoContrato] = useState(false)
  const [showModalFormaPag, setShowModalFormaPag] = useState(false)
  const [formaPagContrato, setFormaPagContrato] = useState('padrao')
  const [anexarProposta, setAnexarProposta] = useState(true)
  const [enviarAssinatura, setEnviarAssinatura] = useState(false)
  const [showClonar, setShowClonar]         = useState(false)
  const [showAltCliente, setShowAltCliente] = useState(false)
  const [showCapaModal, setShowCapaModal]   = useState(false)
  const [showEditDados, setShowEditDados]   = useState(false)
  const [capaImgSelecionada, setCapaImgSelecionada] = useState('')
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  const mobileMenuRef = useRef<HTMLDivElement>(null)

  const propostaId = Number(id)

  // Persiste estado de formalização no sessionStorage para sobreviver navegação
  const ssKey = `atomtech_formalizado_${propostaId}`
  const [formalizadoLocal, setFormalizadoLocal] = useState<boolean | null>(() => {
    try { return sessionStorage.getItem(ssKey) === '1' ? true : null } catch { return null }
  })
  const [dataFormalizacaoLocal, setDataFormalizacaoLocal] = useState<string | null>(() => {
    try { return sessionStorage.getItem(`${ssKey}_dt`) || null } catch { return null }
  })

  const { data, isLoading } = trpc.proposta.byId.useQuery({ id: propostaId }, { enabled: !!propostaId })
  const { data: empresa }    = trpc.empresa.get.useQuery()
  const { data: textosData } = trpc.textoInstitucional.list.useQuery()
  const { data: clienteData } = (trpc as any).cliente.byId.useQuery(
    { id: data?.proposta?.clienteId },
    { enabled: !!data?.proposta?.clienteId }
  )
  const utils = trpc.useUtils()
  const updateStatus = trpc.proposta.updateStatus.useMutation()
  // OS vinculada à proposta
  const { data: osData } = (trpc as any).os.list.useQuery(
    { propostaId: propostaId, porPagina: 1 },
    { enabled: !!propostaId, staleTime: 0 },
  )
  const osExistente: any = osData?.data?.[0] ?? null

  const [gerandoOS, setGerandoOS] = useState(false)
  const criarOSMutation = (trpc as any).os.criar.useMutation({
    onSuccess: (res: any) => {
      utils.proposta.byId.invalidate({ id: propostaId })
      ;(utils as any).os.list.invalidate({ propostaId: propostaId })
      if (window.confirm(`OS ${res.numero} criada com sucesso!\n\nDeseja abrir a Ordem de Serviço agora?`)) {
        navigate(`/ordens-servico/${res.id}`)
      }
    },
    onError: (e: any) => alert('Erro ao criar OS: ' + (e?.message ?? 'Tente novamente')),
    onSettled: () => setGerandoOS(false),
  })

  const [formalizando, setFormalizando] = useState(false)
  const formalizarMutation = (trpc as any).proposta.formalizar.useMutation({
    onSuccess: (res: any) => {
      const df: string = res?.dataFormalizacao ?? new Date().toISOString().slice(0, 10)
      try {
        sessionStorage.setItem(ssKey, '1')
        sessionStorage.setItem(`${ssKey}_dt`, df)
      } catch {}
      setFormalizadoLocal(true)
      setDataFormalizacaoLocal(df)
      utils.proposta.byId.invalidate({ id: propostaId })
    },
    onError: (e: any) => alert('Erro ao formalizar: ' + (e?.message ?? 'Tente novamente')),
  })

  const clonarMutation = (trpc as any).proposta.clonar.useMutation({
    onSuccess: (res: any) => {
      // Fecha o modal ANTES de navegar — sem isso, "Confirmar" continuava
      // clicável e clonava de novo indefinidamente (o componente não remonta
      // sozinho só por causa da troca de :id na URL)
      setShowClonar(false)
      navigate(`/propostas/${res.propostaId}`, { state: { abrirDimensionamentoEmEdicao: true } })
    },
    onError: (e: any) => alert('Erro ao clonar: ' + (e?.message ?? 'Tente novamente')),
  })

  // Arquivar, não excluir: a exclusão apagava a proposta e toda a cascata sem
  // deixar rastro — origem dos buracos de numeração (AT-2026-06046 e outros).
  const excluirMutation = (trpc as any).proposta.arquivar.useMutation({
    onSuccess: () => { alert('Proposta arquivada. Ela sai das listagens, mas continua guardada e pode ser restaurada.'); navigate('/propostas') },
    onError: (e: any) => alert('Erro ao arquivar: ' + (e?.message ?? 'Tente novamente')),
  })

  const updateDadosMutation = (trpc as any).proposta.updateDados.useMutation({
    onSuccess: () => { setShowEditDados(false); utils.proposta.byId.invalidate({ id: propostaId }) },
    onError: (e: any) => alert('Erro ao salvar: ' + (e?.message ?? 'Tente novamente')),
  })

  const { data: usuariosLista } = trpc.usuario.list.useQuery()

  const updateClienteMutation = (trpc as any).proposta.updateCliente.useMutation({
    onSuccess: () => { setShowAltCliente(false); utils.proposta.byId.invalidate({ id: propostaId }); (utils as any).cliente.byId.invalidate() },
    onError: (e: any) => alert('Erro ao alterar cliente: ' + (e?.message ?? 'Tente novamente')),
  })

  const handleGerarPdf = () => {
    if (!data) { alert('Dados da proposta ainda não carregados.'); return }

    // Validar blocos obrigatórios
    const bls = (data as any).blocos ?? []
    const bloqueados = bls.filter((b: any) =>
      b.ativo &&
      BLOCOS_OBRIGATORIOS_PDF.has(b.tipoBloco) &&
      (b.textoOverride === null || b.textoOverride === undefined)
    )
    if (bloqueados.length > 0) {
      const nomes = bloqueados.map((b: any) => BLOCOS_LABELS[b.tipoBloco] ?? b.tipoBloco).join(', ')
      alert(`⛔ Os blocos abaixo estão ativos mas sem conteúdo:\n\n${nomes}\n\nSelecione um modelo em "Blocos da Proposta" antes de gerar o PDF.`)
      return
    }

    // Define capa padrão pelo tipo e abre modal de seleção
    const tipoProposta = (data as any).proposta?.tipoProposta ?? 'fotovoltaico'
    setCapaImgSelecionada(tipoProposta === 'fotovoltaico' ? 'SOLAR-01' : 'ENG-01')
    setShowCapaModal(true)
  }

  const handleGerarPdfComCapa = async (capaImg: string) => {
    setShowCapaModal(false)
    setGerandoPdf(true)

    const textos: Record<string, any> = {}
    if (textosData) { textosData.forEach((t: any) => { textos[t.chave] = t }) }
    const dadosPdf = { ...data, empresa: { ...(data as any).empresa, ...empresa }, textos, cliente: clienteData, capaImg }
    const ehServico = (data as any).proposta?.tipoProposta === 'servico_geral'
    const numero = (data as any).proposta?.numero ?? 'proposta'

    try {
      // Caminho principal: a API renderiza com Chrome headless e devolve o PDF
      // vetorial pronto. Não passa pelo diálogo de impressão, então não há como
      // o arquivo sair rasterizado (era o que o "Microsoft Print to PDF" fazia).
      // Header/footer NATIVOS do Puppeteer (solar e serviço) — sem tabela de
      // repetição de cabeçalho/rodapé, break-inside:avoid funciona de verdade
      // e não há mais rodapé preso no meio da página quando uma seção
      // transborda (ver CLAUDE.md, pendência resolvida em 2026-08-23).
      if (ehServico) {
        const partes = gerarHtmlServico(dadosPdf, { autoPrint: false, serverSide: true })
        await baixarPdfDoServidor(partes.bodyHtml, nomeArquivoDocumento('PROP', numero, clienteData?.nome), {
          headerTemplate: partes.headerTemplate, footerTemplate: partes.footerTemplate,
          capaHtml: partes.capaHtml,
        })
      } else {
        const partes = gerarHTML(dadosPdf, { autoPrint: false, serverSide: true })
        await baixarPdfDoServidor(partes.bodyHtml, nomeArquivoDocumento('PROP', numero, clienteData?.nome), {
          headerTemplate: partes.headerTemplate, footerTemplate: partes.footerTemplate,
          capaHtml: partes.capaHtml,
        })
      }
    } catch (e: any) {
      // Fallback: se a API estiver fora do ar, volta ao fluxo de impressão.
      console.error('Geração no servidor falhou, caindo para a impressão:', e)
      const win = window.open('', '_blank')
      if (!win) {
        alert(
          'Não foi possível gerar o PDF no servidor (' + (e?.message ?? e) + ') ' +
          'e o popup da impressão foi bloqueado. Permita popups e tente novamente.',
        )
      } else {
        try {
          if (ehServico) abrirPdfServicoNoNavegador(dadosPdf, win)
          else abrirPdfNoNavegador(dadosPdf, win)
        } catch (e2: any) {
          try { win.close() } catch {}
          alert('Erro ao gerar PDF: ' + (e2?.message ?? String(e2)))
        }
      }
    } finally {
      setGerandoPdf(false)
    }
  }

  const handleGerarContrato = () => {
    if (!data) { alert('Dados da proposta ainda não carregados.'); return }
    // Sempre mostra o modal de forma de pagamento antes de gerar qualquer contrato
    setShowModalFormaPag(true)
  }

  const handleGerarContratoComFormaPag = async () => {
    setShowModalFormaPag(false)
    setGerandoContrato(true)
    const isServicoProposta = (data as any)?.proposta?.tipoProposta === 'servico_geral'
    // Quando existe condição de FECHAMENTO registrada, ela é a verdade do que foi
    // negociado — inclusive pagamento misto. As opções "Cartão"/"Financiamento"/"PIX"
    // do modal suprimem a tabela de parcelas e escreveriam uma forma única, o que
    // contradiria o fechamento; por isso o modal nem as oferece nesse caso, e aqui o
    // modo fica travado em 'padrao'.
    const condFechamento = ((data as any)?.condicoesComerciais ?? []).find((c: any) => c.deFechamento)
    const formaSelecionada = condFechamento ? 'padrao' : formaPagContrato
    const numero = (data as any).proposta?.numero ?? 'contrato'
    const dadosContrato = {
      ...data,
      empresa: { ...(data as any).empresa, ...empresa },
      cliente: clienteData,
    }

    try {
      // Contrato ainda não migrou pro header/footer nativo (usa thead/tfoot em
      // tabela, como o PDF de proposta usava antes da rodada 7) — sempre passa
      // pelo servidor pra sair vetorial, nunca rasterizado pelo diálogo de
      // impressão do navegador.
      const contratoHtml = isServicoProposta
        ? gerarHtmlContratoServico(dadosContrato)
        : gerarHtmlContrato(dadosContrato, formaSelecionada)

      // Anexo: a proposta aceita, no mesmo formato serverSide usado pra baixar
      // o PDF da proposta sozinha — colada depois de uma página "ANEXO".
      let anexo: any = null
      if (anexarProposta) {
        const textos: Record<string, any> = {}
        if (textosData) { textosData.forEach((t: any) => { textos[t.chave] = t }) }
        const dadosPdf = { ...data, empresa: { ...(data as any).empresa, ...empresa }, textos, cliente: clienteData }
        anexo = isServicoProposta
          ? gerarHtmlServico(dadosPdf, { autoPrint: false, serverSide: true })
          : gerarHTML(dadosPdf, { autoPrint: false, serverSide: true })
      }

      await baixarContratoDoServidor(contratoHtml, nomeArquivoDocumento('CONTRATO', numero, clienteData?.nome), anexo)

      // Assinatura é opcional e vem DEPOIS do download: se a ZapSign falhar,
      // o contrato já está na mão do usuário.
      if (enviarAssinatura) {
        try {
          const r = await enviarContratoParaAssinatura(
            propostaId, contratoHtml, `Contrato ${numero}`, anexo,
          )
          await utils.proposta.assinaturaContrato.invalidate({ propostaId })
          alert(
            `Contrato enviado para assinatura.\n\n` +
            r.signatarios.map(s => `• ${s.nome}${s.email ? ` (${s.email})` : ''}`).join('\n') +
            (r.avisos?.length ? `\n\n⚠ ${r.avisos.join('\n')}` : '') +
            `\n\nOs links de assinatura ficam na aba da proposta.`,
          )
        } catch (e: any) {
          alert(
            'O PDF do contrato foi gerado normalmente, mas o envio para assinatura falhou:\n\n' +
            (e?.message ?? e),
          )
        }
      }
    } catch (e: any) {
      // Fallback: se a API estiver fora do ar, volta ao fluxo de impressão —
      // mas sem anexo (juntar dois PDFs exige o servidor).
      console.error('Geração do contrato no servidor falhou, caindo para a impressão:', e)
      if (anexarProposta) {
        alert(
          'Não foi possível gerar o contrato com o anexo no servidor (' + (e?.message ?? e) + '). ' +
          'Vou abrir só o contrato, sem a proposta anexada, para você imprimir.',
        )
      }
      try {
        if (isServicoProposta) abrirContratoServicoNoNavegador(dadosContrato)
        else abrirContratoNoNavegador(dadosContrato, formaSelecionada)
      } catch (e2) {
        alert('Erro ao gerar contrato. Verifique se popups estão permitidos neste site.')
        console.error(e2)
      }
    } finally {
      setGerandoContrato(false)
    }
  }

  const handleFormalizar = () => {
    if (!window.confirm('Confirmar formalização do contrato?\n\nAo formalizar, esta proposta ficará disponível para envio ao financeiro. Esta ação não pode ser desfeita.')) return
    setFormalizando(true)
    formalizarMutation.mutate({ id: propostaId }, { onSettled: () => setFormalizando(false) })
  }

  const handleGerarOS = () => {
    if (!window.confirm('Gerar Ordem de Serviço para esta proposta?\n\nSerão criados automaticamente 5 marcos padrão de execução.')) return
    setGerandoOS(true)
    criarOSMutation.mutate({ propostaId })
  }

  if (isLoading) return <div style={{ display: 'flex', justifyContent: 'center', padding: 80 }}><Spinner size={36} /></div>
  if (!data) return <EmptyState icon="☹" title="Proposta não encontrada" />

  const { proposta, dimensionamento, equipamentos, precificacao, analiseFinanceira, condicoesComerciais, blocos, itensServico } = data as any
  const isServico = proposta.tipoProposta === 'servico_geral'
  const responsavelNome = (usuariosLista ?? []).find((u: any) => u.id === proposta.responsavelId)?.nome
  const tab    = isServico ? tabServico : tabSolar
  const setTab = isServico ? setTabServico : setTabSolar
  const TABS   = isServico ? TABS_SERVICO : TABS_SOLAR

  const handleStatus = (status: any) => {
    // Data do aceite calculada AQUI, no fuso de quem clica: o servidor roda em
    // UTC, e um aceite às 21h30 em Brasília já seria "amanhã" lá — o que na
    // virada do mês jogaria o fechamento pro mês seguinte no painel.
    const hoje = new Date()
    const dataAceite = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`
    updateStatus.mutate(
      { id: propostaId, status, ...(status === 'aceita' ? { dataAceite } : {}) } as any,
      { onSuccess: () => utils.proposta.byId.invalidate({ id: propostaId }) },
    )
  }

  const nextStatus: Record<string, { label: string; status: string; color: string }> = {
    rascunho: { label: 'Marcar como Enviada', status: 'enviada',  color: C.accent    },
    enviada:  { label: 'Marcar como Aceita',  status: 'aceita',   color: C.green     },
    aceita:   { label: 'Proposta Aceita ✔',   status: 'aceita',   color: C.green     },
    recusada: { label: 'Reabrir',             status: 'rascunho', color: C.textMuted },
    expirada: { label: 'Reabrir',             status: 'rascunho', color: C.textMuted },
  }
  const next = nextStatus[proposta.status] ?? nextStatus.rascunho

  const isFormalizado = formalizadoLocal || proposta.contratoFormalizado || Number(proposta.contratoFormalizado) === 1

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* ── HEADER ──────────────────────────────────────────────────── */}
      <div style={{ borderBottom: `1px solid ${C.darkBorder}`, background: C.darkMid }}>

        {/* Linha 1: Voltar + Info + PDF */}
        <div style={{ padding: isMobile ? '10px 14px 8px' : '12px 24px 10px', display: 'flex', alignItems: 'center', gap: isMobile ? 10 : 14 }}>
          <button onClick={() => navigate(-1)} style={{
            padding: '5px 11px', borderRadius: 8, border: `1px solid ${C.darkBorder}`,
            background: `${C.darkBorder}30`, color: C.textMuted, cursor: 'pointer', fontSize: 12,
            display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, whiteSpace: 'nowrap',
          }}>← Voltar</button>

          {/* Info: número + badges + nome */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 2 }}>
              <span style={{ color: C.accent, fontFamily: 'monospace', fontSize: isMobile ? 12 : 13, fontWeight: 800, whiteSpace: 'nowrap' }}>{proposta.numero}</span>
              <Badge status={proposta.status} />
              <span style={{ fontSize: 10, color: C.textDim, background: `${C.darkBorder}40`, borderRadius: 5, padding: '1px 6px' }}>v{proposta.versao}</span>
              {isFormalizado ? (
                <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: '#10B98120', color: '#10B981', border: '1px solid #10B98140', whiteSpace: 'nowrap' }}>
                  ✔ Formalizado{!isMobile && (dataFormalizacaoLocal || proposta.dataFormalizacao) ? ` · ${formatDate(dataFormalizacaoLocal || proposta.dataFormalizacao)}` : ''}
                </span>
              ) : proposta.status === 'aceita' ? (
                <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: '#F59E0B20', color: '#F59E0B', border: '1px solid #F59E0B40' }}>⏳ Aguardando</span>
              ) : null}
              {osExistente && (
                <span onClick={() => navigate(`/ordens-servico/${osExistente.id}`)}
                  style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: '#FB923C20', color: '#FB923C', border: '1px solid #FB923C40', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  ⚙ {osExistente.numero}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              {clienteData && (
                <span style={{ color: C.text, fontSize: isMobile ? 12 : 14, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: isMobile ? 180 : 320 }}>
                  {clienteData.nome}
                </span>
              )}
              {proposta.tituloServico && (
                <span style={{ color: C.textDim, fontSize: 11, background: `${C.green}15`, borderRadius: 5, padding: '1px 7px', border: `1px solid ${C.green}30`, flexShrink: 0 }}>🔧 {proposta.tituloServico}</span>
              )}
              {!isMobile && (
                <span style={{ color: C.textDim, fontSize: 11, whiteSpace: 'nowrap', flexShrink: 0 }}>
                  Emissão: {formatDate(proposta.dataEmissao)}{proposta.dataValidade && ` · Validade: ${formatDate(proposta.dataValidade)}`}
                  {responsavelNome && ` · Responsável: ${responsavelNome}`}
                </span>
              )}
            </div>
          </div>

          {/* PDF sempre visível */}
          <Btn size="sm" onClick={handleGerarPdf} disabled={gerandoPdf} style={{ flexShrink: 0 }}>
            {gerandoPdf ? '⏳...' : '↯ PDF'}
          </Btn>

          {/* Mobile: menu "⋯" */}
          {isMobile && (
            <div style={{ position: 'relative', flexShrink: 0 }} ref={mobileMenuRef}>
              <button
                onClick={() => setShowMobileMenu(v => !v)}
                style={{ padding: '6px 10px', borderRadius: 8, border: `1px solid ${C.darkBorder}`, background: `${C.darkBorder}30`, color: C.text, cursor: 'pointer', fontSize: 16, fontWeight: 700 }}>
                ⋯
              </button>
              {showMobileMenu && (
                <div style={{ position: 'absolute', top: '110%', right: 0, background: C.darkCard, border: `1px solid ${C.darkBorder}`, borderRadius: 12, boxShadow: '0 8px 32px rgba(0,0,0,0.4)', zIndex: 200, minWidth: 220, overflow: 'hidden' }}>
                  {proposta.status !== 'aceita' && (
                    <button onClick={() => { handleStatus(next.status); setShowMobileMenu(false) }}
                      style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: next.color, fontSize: 13, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                      {next.label}
                    </button>
                  )}
                  <button onClick={() => { handleStatus('recusada'); setShowMobileMenu(false) }}
                    style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: C.danger, fontSize: 13, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                    ✕ Recusar Proposta
                  </button>
                  {(proposta.status === 'rascunho' || proposta.status === 'enviada') && (
                    <button onClick={() => { handleStatus('expirada'); setShowMobileMenu(false) }}
                      style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: '#FFA726', fontSize: 13, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                      ⏳ Expirar Proposta
                    </button>
                  )}
                  <button onClick={() => { setShowEditDados(true); setShowMobileMenu(false) }}
                    style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: C.textMuted, fontSize: 13, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                    ✏ Editar Proposta
                  </button>
                  <button onClick={() => { handleGerarContrato(); setShowMobileMenu(false) }}
                    style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: C.green, fontSize: 13, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                    📄 Gerar Contrato
                  </button>
                  {proposta.status === 'aceita' && !isFormalizado && (
                    <button onClick={() => { handleFormalizar(); setShowMobileMenu(false) }}
                      style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: '#10B981', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                      ✔ Formalizar Contrato
                    </button>
                  )}
                  {isFormalizado && !osExistente && (
                    <button onClick={() => { handleGerarOS(); setShowMobileMenu(false) }}
                      style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: '#FB923C', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                      ⚙ Gerar OS
                    </button>
                  )}
                  {isFormalizado && osExistente && (
                    <button onClick={() => { navigate(`/ordens-servico/${osExistente.id}`); setShowMobileMenu(false) }}
                      style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: '#FB923C', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                      ⚙ Ver OS {osExistente.numero}
                    </button>
                  )}
                  <button onClick={() => { setShowClonar(true); setShowMobileMenu(false) }}
                    style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: C.accent, fontSize: 13, cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}>
                    ⎘ Clonar Proposta
                  </button>
                  <button onClick={() => { setShowAltCliente(true); setShowMobileMenu(false) }}
                    style={{ display: 'block', width: '100%', padding: '12px 16px', textAlign: 'left', background: 'none', border: 'none', color: C.textDim, fontSize: 13, cursor: 'pointer' }}>
                    👤 Alterar Cliente
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Linha 2 (desktop only): barra de ações — wraps naturalmente */}
        {!isMobile && (
          <div style={{ padding: '0 24px 10px', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', borderTop: `1px solid ${C.darkBorder}30` }}>
            {proposta.status !== 'aceita' && (
              <Btn variant="ghost" size="sm" onClick={() => handleStatus(next.status)}
                style={{ color: next.color, borderColor: next.color + '50' }}>{next.label}</Btn>
            )}
            <Btn variant="ghost" size="sm" onClick={() => handleStatus('recusada')}
              style={{ color: C.danger, borderColor: C.danger + '50' }}>Recusar</Btn>
            {(proposta.status === 'rascunho' || proposta.status === 'enviada') && (
              <Btn variant="ghost" size="sm"
                onClick={() => { if (window.confirm('Marcar esta proposta como expirada?\n\nUse quando o prazo de validade não é mais válido para fechamento.')) handleStatus('expirada') }}
                style={{ color: '#FFA726', borderColor: '#FFA72650' }}>⏳ Expirar</Btn>
            )}
            <Btn variant="ghost" size="sm" onClick={() => setShowEditDados(true)}
              style={{ color: C.textMuted, borderColor: C.darkBorder }}>✏ Editar</Btn>
            <Btn variant="ghost" size="sm" onClick={() => setShowAltCliente(true)}
              style={{ color: C.textMuted, borderColor: C.darkBorder }}>👤 Alt. Cliente</Btn>
            <Btn variant="ghost" size="sm"
              onClick={() => setShowClonar(true)}
              disabled={clonarMutation.isLoading}
              style={{ color: C.accent, borderColor: C.accent + '50' }}>
              {clonarMutation.isLoading ? '⏳ Clonando...' : '⎘ Clonar'}
            </Btn>
            {proposta.status !== 'cancelada' && (
              <Btn variant="ghost" size="sm"
                onClick={() => { if (window.confirm('Cancelar esta proposta? Ela continuará visível mas marcada como cancelada.')) handleStatus('cancelada') }}
                style={{ color: C.danger, borderColor: C.danger + '30' }}>⊘ Cancelar</Btn>
            )}
            <Btn variant="ghost" size="sm"
              onClick={() => { if (window.confirm(`Arquivar a proposta ${proposta.numero}?\n\nEla sai das listagens e dos relatórios, mas continua guardada e pode ser restaurada em Propostas › Arquivadas.`)) excluirMutation.mutate({ id: propostaId }) }}
              disabled={excluirMutation.isLoading}
              style={{ color: C.textDim, borderColor: C.darkBorder }}>
              {excluirMutation.isLoading ? '⏳...' : '📦 Arquivar'}
            </Btn>
            <Btn size="sm" variant="ghost" onClick={handleGerarContrato} disabled={gerandoContrato}
              style={{ borderColor: C.green + '60', color: C.green }}>
              {gerandoContrato ? '⏳...' : '📄 Gerar Contrato'}
            </Btn>
            {proposta.status === 'aceita' && !isFormalizado && (
              <Btn size="sm" variant="ghost" onClick={handleFormalizar} disabled={formalizando}
                style={{ borderColor: '#10B98160', color: '#10B981', fontWeight: 700 }}>
                {formalizando ? '⏳...' : '✔ Formalizar'}
              </Btn>
            )}
            {isFormalizado && (
              osExistente ? (
                <Btn size="sm" variant="ghost" onClick={() => navigate(`/ordens-servico/${osExistente.id}`)}
                  style={{ borderColor: '#FB923C60', color: '#FB923C', fontWeight: 700 }}>
                  ⚙ Ver OS {osExistente.numero}
                </Btn>
              ) : (
                <Btn size="sm" variant="ghost" onClick={handleGerarOS} disabled={gerandoOS}
                  style={{ borderColor: '#FB923C60', color: '#FB923C', fontWeight: 700 }}>
                  {gerandoOS ? '⏳...' : '⚙ Gerar OS'}
                </Btn>
              )
            )}
          </div>
        )}
      </div>

      {/* ── PRAZO DE EXECUÇÃO ──────────────────────────────────────── */}
      <PrazoExecucaoBar proposta={proposta} propostaId={propostaId} />

      {/* ── ABAS ────────────────────────────────────────────────────── */}
      <div style={{ background: C.darkMid, padding: isMobile ? '0 14px' : '0 24px', borderBottom: `1px solid ${C.darkBorder}`, overflowX: 'auto' }}>
        <Tabs tabs={TABS} active={tab} onChange={setTab} />
      </div>

      {/* ── CONTEÚDO ────────────────────────────────────────────────── */}
      <div style={{ flex: 1, overflowY: 'auto', padding: isMobile ? '14px 14px' : '22px 24px' }}>
        <CardAssinatura propostaId={propostaId} />
        {isServico ? (
          <>
            {tab === 'itens'    && <TabItensServico itens={itensServico ?? []} propostaId={propostaId} tituloServico={proposta.tituloServico} />}
            {tab === 'pagamento' && <TabPagamento condicoes={condicoesComerciais} propostaId={propostaId} isServico={true} valorReferencia={itensServico?.reduce((s: number, i: any) => s + Number(i.valorTotal), 0)} />}
            {tab === 'blocos'    && <TabBlocos blocos={blocos} propostaId={propostaId} ocultarTipos={['regulamentacao']} textos={(() => { const t: Record<string, any> = {}; if (textosData) { (textosData as any[]).forEach((x: any) => { t[x.chave] = x }); } return t })()} />}
          </>
        ) : (
          <>
            {tab === 'dimensionamento' && <TabDimensionamento dim={dimensionamento} equips={equipamentos} propostaId={propostaId} abrirEmEdicao={abrirEmEdicao} af={analiseFinanceira} />}
            {tab === 'financeiro'      && <TabFinanceiro af={analiseFinanceira} />}
            {tab === 'precificacao'    && <TabPrecificacao prec={precificacao} propostaId={propostaId} />}
            {tab === 'pagamento'       && <TabPagamento condicoes={condicoesComerciais} propostaId={propostaId} isServico={false} valorReferencia={Number(precificacao?.precoFinal ?? 0)} />}
            {tab === 'blocos'          && <TabBlocos blocos={blocos} propostaId={propostaId} textos={(() => { const t: Record<string, any> = {}; if (textosData) { (textosData as any[]).forEach((x: any) => { t[x.chave] = x }); } return t })()} />}
          </>
        )}
      </div>

      {/* ── MODAL: SELECIONAR CAPA DO PDF ───────────────────────── */}
      {showCapaModal && (
        <ModalSelecionarCapa
          capaAtual={capaImgSelecionada}
          onChange={setCapaImgSelecionada}
          onConfirm={() => handleGerarPdfComCapa(capaImgSelecionada)}
          onClose={() => setShowCapaModal(false)}
        />
      )}

      {/* ── MODAL: EDITAR DADOS DA PROPOSTA ─────────────────────── */}
      {showEditDados && (
        <ModalEditarDados
          proposta={proposta}
          isServico={isServico}
          isLoading={updateDadosMutation.isLoading}
          onClose={() => setShowEditDados(false)}
          onSalvar={(dados) => updateDadosMutation.mutate({ id: propostaId, ...dados })}
        />
      )}

      {/* ── MODAL: CLONAR PROPOSTA ───────────────────────────────── */}
      {showClonar && (
        <ModalSelecionarCliente
          titulo="Clonar Proposta"
          subtitulo={`Clonando: ${proposta.numero}`}
          descricao="Escolha para qual cliente deseja clonar. Todos os dados (dimensionamento, precificação, condições) serão copiados."
          clienteAtualId={proposta.clienteId}
          clienteAtualNome={clienteData?.nome}
          labelManterCliente="Manter mesmo cliente"
          labelAcao={clonarMutation.isLoading ? '⏳ Clonando...' : '⎘ Clonar Proposta'}
          loading={clonarMutation.isLoading}
          onConfirm={(clienteId) => clonarMutation.mutate({ propostaId, clienteId })}
          onClose={() => setShowClonar(false)}
        />
      )}

      {/* ── MODAL: ALTERAR CLIENTE ───────────────────────────────── */}
      {showAltCliente && (
        <ModalSelecionarCliente
          titulo="Alterar Cliente da Proposta"
          subtitulo={`Proposta: ${proposta.numero}`}
          descricao="Selecione o novo cliente. A proposta e seus dados serão mantidos, apenas o titular será alterado."
          clienteAtualId={proposta.clienteId}
          clienteAtualNome={clienteData?.nome}
          labelManterCliente={null}
          labelAcao={updateClienteMutation.isLoading ? '⏳ Salvando...' : '✓ Confirmar Alteração'}
          loading={updateClienteMutation.isLoading}
          onConfirm={(clienteId) => updateClienteMutation.mutate({ id: propostaId, clienteId })}
          onClose={() => setShowAltCliente(false)}
        />
      )}

      {/* ── MODAL: FORMA DE PAGAMENTO DO CONTRATO ───────────────── */}
      {showModalFormaPag && (
        <ModalFormaPagamentoContrato
          fechamento={((data as any)?.condicoesComerciais ?? []).find((c: any) => c.deFechamento)}
          value={formaPagContrato}
          onChange={setFormaPagContrato}
          anexarProposta={anexarProposta}
          onChangeAnexar={setAnexarProposta}
          enviarAssinatura={enviarAssinatura}
          onChangeAssinatura={setEnviarAssinatura}
          onConfirm={handleGerarContratoComFormaPag}
          onClose={() => setShowModalFormaPag(false)}
        />
      )}
    </div>
  )
}

// ─── ASSINATURA ELETRÔNICA (ZapSign) ─────────────────────────────────────────
// Só aparece depois que o contrato foi enviado — proposta sem envio não
// mostra card nenhum, para não poluir a tela de quem não usa.
const STATUS_ASSINATURA: Record<string, { label: string; cor: string }> = {
  pending:  { label: 'Aguardando assinaturas', cor: '#F5A623' },
  signed:   { label: 'Assinado por todos',     cor: '#66BB6A' },
  refused:  { label: 'Recusado',               cor: '#EF4444' },
  canceled: { label: 'Cancelado',              cor: '#EF4444' },
}

function CardAssinatura({ propostaId }: { propostaId: number }) {
  const utils = trpc.useUtils()
  const { data, isLoading } = (trpc as any).proposta.assinaturaContrato.useQuery(
    { propostaId, atualizar: false },
  )
  const [atualizando, setAtualizando] = useState(false)

  const enviarWhats = (trpc as any).proposta.enviarLinkAssinaturaWhatsapp.useMutation({
    onSuccess: (r: any) => alert(`Link de assinatura enviado pelo WhatsApp para ${r.telefone}.`),
    onError: (e: any) => alert(e.message),
  })
  const cancelar = (trpc as any).proposta.cancelarAssinatura.useMutation({
    onSuccess: () => utils.proposta.assinaturaContrato.invalidate({ propostaId }),
    onError: (e: any) => alert('Erro ao cancelar: ' + e.message),
  })

  if (isLoading || !data) return null

  const st = STATUS_ASSINATURA[String(data.status)] ?? { label: String(data.status), cor: C.textMuted }
  const signatarios: any[] = Array.isArray(data.signatarios) ? data.signatarios : []

  const atualizar = async () => {
    setAtualizando(true)
    try {
      await utils.proposta.assinaturaContrato.fetch({ propostaId, atualizar: true })
      await utils.proposta.assinaturaContrato.invalidate({ propostaId })
    } finally { setAtualizando(false) }
  }

  return (
    <Card style={{ padding: '16px 20px', marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 14 }}>✍️</span>
          <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: 0 }}>Assinatura do contrato</p>
          <Pill color={st.cor}>{st.label}</Pill>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <Btn size="sm" variant="ghost" onClick={atualizar} disabled={atualizando}>
            {atualizando ? '⏳ Atualizando...' : '↻ Atualizar status'}
          </Btn>
          {data.status !== 'signed' && (
            <Btn size="sm" variant="ghost" disabled={cancelar.isLoading}
              style={{ color: C.danger, borderColor: `${C.danger}40` }}
              onClick={() => {
                if (confirm('Cancelar este envio? O documento é excluído na ZapSign e os links de assinatura deixam de valer. Não dá para desfazer.')) {
                  cancelar.mutate({ propostaId })
                }
              }}>
              {cancelar.isLoading ? '⏳' : '✕ Cancelar envio'}
            </Btn>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {signatarios.map((s: any, i: number) => (
          <div key={i} style={{
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
            padding: '10px 14px', borderRadius: 9, background: C.dark, border: `1px solid ${C.darkBorder}`,
          }}>
            <div style={{ flex: 1, minWidth: 180 }}>
              <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: '0 0 2px' }}>{s.nome}</p>
              <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>{s.email || 'sem e-mail'}</p>
            </div>
            <Pill color={s.status === 'signed' ? C.green : C.textMuted}>
              {s.status === 'signed' ? '✔ assinou' : 'pendente'}
            </Pill>
            {s.signUrl && (
              <Btn size="sm" variant="ghost"
                onClick={() => {
                  navigator.clipboard?.writeText(s.signUrl)
                    .then(() => alert(`Link de assinatura de ${s.nome} copiado.`))
                    .catch(() => window.prompt('Copie o link de assinatura:', s.signUrl))
                }}>
                ⧉ Copiar link
              </Btn>
            )}
            {i === 0 && s.signUrl && s.status !== 'signed' && (
              <Btn size="sm" variant="ghost" disabled={enviarWhats.isLoading}
                onClick={() => {
                  if (confirm(`Enviar o link de assinatura para ${s.nome} pelo WhatsApp da Atom Tech?`)) {
                    enviarWhats.mutate({ propostaId })
                  }
                }}>
                {enviarWhats.isLoading ? '⏳ Enviando...' : '📲 Enviar por WhatsApp'}
              </Btn>
            )}
          </div>
        ))}
      </div>
      <p style={{ color: C.textDim, fontSize: 11, margin: '10px 0 0' }}>
        Documento criado na ZapSign em {formatDate(String(data.criadoEm).slice(0, 10))}.
        O status atualiza sozinho a cada assinatura.
      </p>
    </Card>
  )
}

// ─── MODAL: FORMA DE PAGAMENTO DO CONTRATO ───────────────────────────────────

// Rótulo de uma parcela da condição de fechamento, do jeito que o contrato vai
// descrevê-la: a forma combinada, o parcelamento junto ao terceiro quando houver
// e o prazo. `descricaoEvento` é chave interna (ex. "fechamento_1_2"), não serve.
function rotuloParcelaFechamento(p: any, i: number) {
  const forma = FORMAS_FECHAMENTO.find(f => f.value === p.formaPagamento)?.label
    ?? p.formaPagamento ?? `Parcela ${i + 1}`
  const n = Number(p.parcelasForma ?? 0)
  const vezes = n > 1 ? ` em até ${n}x junto à operadora` : ''
  const dias = Number(p.prazoDias ?? 0)
  const prazo = dias > 0 ? ` · ${dias} dias` : ' · na assinatura'
  return `${forma}${vezes}${prazo}`
}

const OPCOES_FORMA_PAG_CONTRATO = [
  {
    value: 'padrao',
    icon: '📋',
    label: 'Tabela de Parcelas',
    desc: 'Exibe a tabela padrão com todas as parcelas, valores, prazos e formas de pagamento conforme cadastrado na proposta.',
  },
  {
    value: 'credito',
    icon: '💳',
    label: 'Cartão de Crédito',
    desc: 'O contrato indicará que o pagamento foi realizado via cartão de crédito. A tabela de parcelas não será exibida.',
  },
  {
    value: 'financiamento',
    icon: '🏦',
    label: 'Financiamento Bancário',
    desc: 'O contrato indicará que o pagamento será via financiamento bancário ou CDC. A tabela de parcelas não será exibida.',
  },
  {
    value: 'pix',
    icon: '⚡',
    label: 'PIX / À Vista',
    desc: 'O contrato indicará pagamento à vista via PIX ou transferência bancária. A tabela de parcelas não será exibida.',
  },
]

function ModalFormaPagamentoContrato({
  fechamento, value, onChange, anexarProposta, onChangeAnexar,
  enviarAssinatura, onChangeAssinatura, onConfirm, onClose,
}: {
  fechamento?: any
  value: string
  onChange: (v: string) => void
  anexarProposta: boolean
  onChangeAnexar: (v: boolean) => void
  enviarAssinatura: boolean
  onChangeAssinatura: (v: boolean) => void
  onConfirm: () => void
  onClose: () => void
}) {
  const op = OPCOES_FORMA_PAG_CONTRATO.find(o => o.value === value)

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      zIndex: 1000, padding: 16,
    }}>
      <div style={{
        background: C.darkMid, border: `1px solid ${C.darkBorder}`,
        borderRadius: 14, padding: '24px 28px', width: '100%', maxWidth: 520,
        boxShadow: '0 20px 60px rgba(0,0,0,0.6)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <h3 style={{ color: C.text, fontSize: 16, fontWeight: 700, margin: 0 }}>
            📄 Gerar Contrato
          </h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: C.textMuted, cursor: 'pointer', fontSize: 20, lineHeight: 1 }}>×</button>
        </div>
        <p style={{ color: C.textDim, fontSize: 13, margin: '0 0 16px' }}>
          {fechamento
            ? 'O pagamento negociado já está registrado no fechamento desta proposta — o contrato vai reproduzi-lo exatamente assim:'
            : 'Escolha como o pagamento será apresentado no contrato:'}
        </p>

        {fechamento && (
          <div style={{
            padding: '14px 16px', borderRadius: 10,
            border: `2px solid ${C.success}`,
            background: `${C.success}12`,
          }}>
            <div style={{ color: C.text, fontWeight: 700, fontSize: 14, marginBottom: 8 }}>
              🤝 Pagamento negociado (fechamento)
            </div>
            <div style={{ color: C.text, fontSize: 13, lineHeight: 1.5, marginBottom: 10 }}>
              {fechamento.descricao || 'Condição de fechamento registrada.'}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {(fechamento.parcelas ?? []).map((p: any, i: number) => (
                <div key={i} style={{ color: C.textMuted, fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span>{rotuloParcelaFechamento(p, i)}</span>
                  <span style={{ color: C.text, fontWeight: 600, whiteSpace: 'nowrap' }}>
                    {formatCurrency(Number(p.valor || 0))}
                  </span>
                </div>
              ))}
            </div>
            <div style={{
              marginTop: 10, paddingTop: 8, borderTop: `1px solid ${C.darkBorder}`,
              display: 'flex', justifyContent: 'space-between',
              color: C.text, fontSize: 13, fontWeight: 700,
            }}>
              <span>Total</span>
              <span>{formatCurrency(Number(fechamento.valorTotal || 0))}</span>
            </div>
            <div style={{ color: C.textDim, fontSize: 11.5, lineHeight: 1.4, marginTop: 10 }}>
              Para alterar, feche esta janela e edite o bloco de fechamento na aba
              <strong> Condições Comerciais</strong>.
            </div>
          </div>
        )}

        {!fechamento && <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {OPCOES_FORMA_PAG_CONTRATO.map(o => {
            const sel = value === o.value
            return (
              <div
                key={o.value}
                onClick={() => onChange(o.value)}
                style={{
                  display: 'flex', alignItems: 'flex-start', gap: 12,
                  padding: '11px 14px', borderRadius: 10,
                  border: `2px solid ${sel ? C.accent : C.darkBorder}`,
                  background: sel ? `${C.accent}15` : C.dark,
                  cursor: 'pointer', userSelect: 'none',
                }}
              >
                <div style={{
                  width: 18, height: 18, borderRadius: '50%', flexShrink: 0, marginTop: 2,
                  border: `2px solid ${sel ? C.accent : C.darkBorder}`,
                  background: sel ? C.accent : 'transparent',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  {sel && <div style={{ width: 7, height: 7, borderRadius: '50%', background: '#fff' }} />}
                </div>
                <div>
                  <div style={{ color: sel ? C.text : C.textMuted, fontWeight: sel ? 700 : 500, fontSize: 14, marginBottom: 2 }}>
                    {o.icon} {o.label}
                  </div>
                  <div style={{ color: C.textDim, fontSize: 11.5, lineHeight: 1.4 }}>{o.desc}</div>
                </div>
              </div>
            )
          })}
        </div>}

        {!fechamento && op && (
          <div style={{
            marginTop: 14, padding: '8px 12px', borderRadius: 8,
            background: `${C.accent}10`, border: `1px solid ${C.accent}30`,
            fontSize: 12, color: C.accent,
          }}>
            ✓ Selecionado: <strong>{op.icon} {op.label}</strong>
          </div>
        )}

        <div
          onClick={() => onChangeAssinatura(!enviarAssinatura)}
          style={{
            display: 'flex', alignItems: 'center', gap: 10, marginTop: 14,
            padding: '11px 14px', borderRadius: 10, cursor: 'pointer', userSelect: 'none',
            border: `1px solid ${enviarAssinatura ? C.accent : C.darkBorder}`,
            background: enviarAssinatura ? `${C.accent}10` : C.dark,
          }}
        >
          <div style={{
            width: 18, height: 18, borderRadius: 4, flexShrink: 0,
            border: `2px solid ${enviarAssinatura ? C.accent : C.darkBorder}`,
            background: enviarAssinatura ? C.accent : 'transparent',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            {enviarAssinatura && <span style={{ color: '#fff', fontSize: 12, lineHeight: 1 }}>✓</span>}
          </div>
          <div>
            <div style={{ color: C.text, fontWeight: 600, fontSize: 13.5 }}>✍️ Enviar para assinatura (ZapSign)</div>
            <div style={{ color: C.textDim, fontSize: 11.5, lineHeight: 1.4 }}>
              Além de baixar o PDF, cria o documento na ZapSign para o cliente e os dois sócios
              assinarem. A ZapSign manda o e-mail e os links ficam aqui na proposta.
            </div>
          </div>
        </div>

        <div
          onClick={() => onChangeAnexar(!anexarProposta)}
          style={{
            display: 'flex', alignItems: 'center', gap: 10, marginTop: 14,
            padding: '11px 14px', borderRadius: 10, cursor: 'pointer', userSelect: 'none',
            border: `1px solid ${C.darkBorder}`, background: C.dark,
          }}
        >
          <div style={{
            width: 18, height: 18, borderRadius: 4, flexShrink: 0,
            border: `2px solid ${anexarProposta ? C.accent : C.darkBorder}`,
            background: anexarProposta ? C.accent : 'transparent',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            {anexarProposta && <span style={{ color: '#fff', fontSize: 12, lineHeight: 1 }}>✓</span>}
          </div>
          <div>
            <div style={{ color: C.text, fontWeight: 600, fontSize: 13.5 }}>📎 Anexar a proposta aceita</div>
            <div style={{ color: C.textDim, fontSize: 11.5, lineHeight: 1.4 }}>
              Gera um único PDF: o contrato seguido da proposta, com uma página "ANEXO" entre os dois.
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 16, justifyContent: 'flex-end' }}>
          <Btn size="sm" variant="ghost" onClick={onClose}>Cancelar</Btn>
          <Btn size="sm" onClick={onConfirm}
            style={{ background: C.accent, color: '#fff', border: 'none', fontWeight: 700 }}>
            📄 Gerar Contrato
          </Btn>
        </div>
      </div>
    </div>
  )
}

// ─── MODAL: SELECIONAR CAPA DO PDF ───────────────────────────────────────────
const CAPAS_DISPONIVEIS = [
  { id: 'SOLAR-01',  label: 'Solar 01',        categoria: 'Solar' },
  { id: 'SOLAR-02',  label: 'Solar 02',        categoria: 'Solar' },
  { id: 'ENG-01',    label: 'Engenharia 01',   categoria: 'Engenharia' },
  { id: 'ENG-02',    label: 'Engenharia 02',   categoria: 'Engenharia' },
  { id: 'CFTV-01',   label: 'CFTV 01',         categoria: 'CFTV' },
  { id: 'CFTV-02',   label: 'CFTV 02',         categoria: 'CFTV' },
  { id: 'EV-01',     label: 'Elétrico 01',     categoria: 'Elétrico' },
  { id: 'EV-02',     label: 'Elétrico 02',     categoria: 'Elétrico' },
  { id: 'INSTIT-01', label: 'Institucional',   categoria: 'Institucional' },
]

function ModalSelecionarCapa({
  capaAtual, onChange, onConfirm, onClose,
}: {
  capaAtual: string
  onChange: (id: string) => void
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 1000,
      background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <div style={{
        background: C.darkCard, borderRadius: 16,
        border: `1px solid ${C.darkBorder}`,
        padding: '28px 28px 24px',
        width: 680, maxWidth: '95vw', maxHeight: '90vh',
        overflow: 'auto',
      }}>
        {/* Cabeçalho */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
          <div>
            <h2 style={{ color: C.text, fontSize: 16, fontWeight: 700, margin: '0 0 4px' }}>
              Escolha a Capa do PDF
            </h2>
            <p style={{ color: C.textMuted, fontSize: 12, margin: 0 }}>
              Selecione a imagem de fundo que melhor representa esta proposta
            </p>
          </div>
          <button onClick={onClose} style={{
            background: 'none', border: 'none', color: C.textMuted,
            fontSize: 20, cursor: 'pointer', lineHeight: 1, padding: 4,
          }}>✕</button>
        </div>

        {/* Grid de capas */}
        <div style={{
          display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, marginBottom: 24,
        }}>
          {CAPAS_DISPONIVEIS.map(capa => {
            const selected = capaAtual === capa.id
            return (
              <div
                key={capa.id}
                onClick={() => onChange(capa.id)}
                style={{
                  borderRadius: 10, overflow: 'hidden', cursor: 'pointer',
                  border: `2px solid ${selected ? C.solar : C.darkBorder}`,
                  boxShadow: selected ? `0 0 0 2px ${C.solar}40` : 'none',
                  transition: 'all 0.15s',
                  background: C.dark,
                }}
              >
                {/* Thumbnail da capa */}
                <div style={{ position: 'relative', height: 120, overflow: 'hidden', background: '#06150f' }}>
                  <img
                    src={`/assets/covers/${capa.id}.png`}
                    alt={capa.label}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
                  />
                  {/* Overlay gradiente igual à capa real */}
                  <div style={{
                    position: 'absolute', inset: 0,
                    background: 'linear-gradient(90deg, rgba(3,18,13,0.85) 0%, rgba(4,28,20,0.5) 60%, transparent 100%)',
                  }} />
                  {/* Check de seleção */}
                  {selected && (
                    <div style={{
                      position: 'absolute', top: 8, right: 8,
                      width: 22, height: 22, borderRadius: '50%',
                      background: C.solar, display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 12, color: '#fff', fontWeight: 700,
                    }}>✓</div>
                  )}
                </div>
                {/* Label */}
                <div style={{
                  padding: '8px 10px',
                  background: selected ? C.solar + '18' : 'transparent',
                  borderTop: `1px solid ${selected ? C.solar + '40' : C.darkBorder}`,
                }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: selected ? C.solar : C.text }}>{capa.label}</div>
                  <div style={{ fontSize: 10, color: C.textMuted, marginTop: 1 }}>{capa.categoria}</div>
                </div>
              </div>
            )
          })}
        </div>

        {/* Ações */}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{
            background: 'none', border: `1px solid ${C.darkBorder}`, borderRadius: 8,
            padding: '9px 20px', color: C.textMuted, fontSize: 13, cursor: 'pointer',
          }}>Cancelar</button>
          <button onClick={onConfirm} disabled={!capaAtual} style={{
            background: capaAtual ? C.solar : C.darkBorder,
            border: 'none', borderRadius: 8,
            padding: '9px 24px', color: capaAtual ? '#0E2040' : C.textMuted,
            fontSize: 13, fontWeight: 700, cursor: capaAtual ? 'pointer' : 'not-allowed',
          }}>↯ Gerar PDF</button>
        </div>
      </div>
    </div>
  )
}

// ─── MODAL REUTILIZÁVEL: SELECIONAR CLIENTE ──────────────────────────────────
function ModalSelecionarCliente({
  titulo, subtitulo, descricao,
  clienteAtualId, clienteAtualNome,
  labelManterCliente, labelAcao, loading,
  onConfirm, onClose,
}: {
  titulo: string; subtitulo: string; descricao: string;
  clienteAtualId: number; clienteAtualNome?: string;
  labelManterCliente: string | null;
  labelAcao: string; loading: boolean;
  onConfirm: (clienteId: number) => void;
  onClose: () => void;
}) {
  const [busca, setBusca] = useState('')
  const [clienteEscolhidoId, setClienteEscolhidoId]     = useState<number | null>(null)
  const [clienteEscolhidoNome, setClienteEscolhidoNome] = useState('')
  const [manterMesmo, setManterMesmo] = useState(labelManterCliente !== null)

  const { data: resultados } = (trpc as any).cliente.list.useQuery(
    { busca: busca || undefined, porPagina: 10 },
    { enabled: busca.length >= 2, staleTime: 0 },
  )
  const lista: any[] = resultados?.data ?? []

  const clienteFinal = manterMesmo ? clienteAtualId : clienteEscolhidoId
  const podeConfirmar = clienteFinal !== null && clienteFinal !== undefined

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, backdropFilter: 'blur(4px)' }}>
      <div style={{ background: C.darkCard, borderRadius: 16, border: `1px solid ${C.darkBorder}`, width: 520, maxHeight: '90vh', overflow: 'auto', padding: 28, boxShadow: '0 24px 60px rgba(0,0,0,0.6)' }}>

        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
          <div>
            <h2 style={{ color: C.text, fontSize: 16, fontWeight: 700, margin: '0 0 4px' }}>{titulo}</h2>
            <p style={{ color: C.accent, fontSize: 12, fontFamily: 'monospace', margin: 0 }}>{subtitulo}</p>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: C.textMuted, fontSize: 20, cursor: 'pointer', lineHeight: 1 }}>×</button>
        </div>

        {/* Descrição */}
        <p style={{ color: C.textMuted, fontSize: 12, lineHeight: 1.6, margin: '0 0 20px', padding: '10px 14px', background: `${C.accent}08`, borderRadius: 8, border: `1px solid ${C.darkBorder}` }}>
          {descricao}
        </p>

        {/* Opção: manter mesmo cliente */}
        {labelManterCliente !== null && (
          <div
            onClick={() => setManterMesmo(true)}
            style={{ padding: '12px 16px', borderRadius: 10, marginBottom: 12, cursor: 'pointer', border: `2px solid ${manterMesmo ? C.accent : C.darkBorder}`, background: manterMesmo ? `${C.accent}10` : 'transparent', transition: 'all 0.15s' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ width: 16, height: 16, borderRadius: '50%', border: `2px solid ${manterMesmo ? C.accent : C.textDim}`, background: manterMesmo ? C.accent : 'transparent', flexShrink: 0 }} />
              <div>
                <div style={{ color: C.text, fontSize: 13, fontWeight: 600 }}>{labelManterCliente}</div>
                <div style={{ color: C.textMuted, fontSize: 11 }}>{clienteAtualNome ?? `ID ${clienteAtualId}`}</div>
              </div>
            </div>
          </div>
        )}

        {/* Opção: selecionar outro cliente */}
        <div
          onClick={() => setManterMesmo(false)}
          style={{ padding: '12px 16px', borderRadius: 10, cursor: 'pointer', border: `2px solid ${!manterMesmo ? C.solar : C.darkBorder}`, background: !manterMesmo ? `${C.solar}10` : 'transparent', transition: 'all 0.15s' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: !manterMesmo ? 12 : 0 }}>
            <div style={{ width: 16, height: 16, borderRadius: '50%', border: `2px solid ${!manterMesmo ? C.solar : C.textDim}`, background: !manterMesmo ? C.solar : 'transparent', flexShrink: 0 }} />
            <div style={{ color: C.text, fontSize: 13, fontWeight: 600 }}>
              {labelManterCliente !== null ? 'Selecionar outro cliente' : 'Pesquisar cliente'}
            </div>
          </div>

          {!manterMesmo && (
            <div onClick={e => e.stopPropagation()}>
              {/* Campo de busca */}
              <input
                autoFocus
                value={busca}
                onChange={e => { setBusca(e.target.value); setClienteEscolhidoId(null); setClienteEscolhidoNome('') }}
                placeholder="Digite o nome, CPF/CNPJ..."
                style={{ width: '100%', padding: '8px 12px', borderRadius: 8, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' }}
              />

              {/* Cliente selecionado */}
              {clienteEscolhidoId && (
                <div style={{ marginTop: 8, padding: '8px 12px', background: `${C.solar}12`, border: `1px solid ${C.solar}40`, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ color: C.solar, fontSize: 13, fontWeight: 600 }}>✓ {clienteEscolhidoNome}</span>
                  <button onClick={() => { setClienteEscolhidoId(null); setClienteEscolhidoNome(''); setBusca('') }} style={{ background: 'none', border: 'none', color: C.textDim, cursor: 'pointer', fontSize: 16 }}>×</button>
                </div>
              )}

              {/* Lista de resultados */}
              {lista.length > 0 && !clienteEscolhidoId && (
                <div style={{ marginTop: 6, borderRadius: 8, border: `1px solid ${C.darkBorder}`, overflow: 'hidden', maxHeight: 200, overflowY: 'auto' }}>
                  {lista.map((c: any) => (
                    <div
                      key={c.id}
                      onClick={() => { setClienteEscolhidoId(c.id); setClienteEscolhidoNome(c.nome); setBusca('') }}
                      style={{ padding: '10px 14px', cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30`, background: 'transparent', transition: 'background 0.1s' }}
                      onMouseEnter={e => (e.currentTarget as HTMLDivElement).style.background = `${C.darkBorder}40`}
                      onMouseLeave={e => (e.currentTarget as HTMLDivElement).style.background = 'transparent'}
                    >
                      <div style={{ color: C.text, fontSize: 13, fontWeight: 600 }}>{c.nome}</div>
                      {(c.cpfCnpj || c.cidade) && (
                        <div style={{ color: C.textDim, fontSize: 11, marginTop: 2 }}>
                          {[c.cpfCnpj, c.cidade && c.estado ? `${c.cidade}/${c.estado}` : c.cidade].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {busca.length >= 2 && lista.length === 0 && (
                <p style={{ color: C.textDim, fontSize: 12, margin: '8px 0 0', textAlign: 'center' }}>Nenhum cliente encontrado</p>
              )}
              {busca.length > 0 && busca.length < 2 && (
                <p style={{ color: C.textDim, fontSize: 11, margin: '6px 0 0' }}>Digite ao menos 2 caracteres para buscar</p>
              )}
            </div>
          )}
        </div>

        {/* Botões */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 24 }}>
          <Btn variant="ghost" onClick={onClose} disabled={loading}>Cancelar</Btn>
          <Btn onClick={() => podeConfirmar && onConfirm(clienteFinal!)} disabled={!podeConfirmar || loading}>
            {labelAcao}
          </Btn>
        </div>
      </div>
    </div>
  )
}