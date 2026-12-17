import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { ResponsavelPropostaSelect } from '../../components/ResponsavelPropostaSelect'
import { trpc } from '../../lib/trpc'
import { formatCurrency } from '../../lib/utils'
import { Btn, Input, Select, Card, Spinner, C, PageWrapper } from '../../components/ui'
import { useIsMobile } from '../../hooks/useIsMobile'

// ─── AUTOCOMPLETE DE CLIENTE ────────────────────────────────────────
// A lista inicial (clientesIniciais) só cobre os primeiros N clientes por
// ordem alfabética — usada apenas para o estado "selecionado". A busca em
// si é sempre feita no servidor (com debounce) para não perder clientes
// que ficaram fora desse corte inicial.
function ClienteAutocomplete({ clientes: clientesIniciais, value, onChange }: {
  clientes: { id: number; nome: string; cpfCnpj?: string; cidade?: string; estado?: string }[]
  value: string
  onChange: (id: string) => void
}) {
  const [busca, setBusca] = useState('')
  const [buscaDebounced, setBuscaDebounced] = useState('')
  const [aberto, setAberto] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setBuscaDebounced(busca), 250)
    return () => clearTimeout(t)
  }, [busca])

  const { data: resultadoBusca } = trpc.cliente.list.useQuery(
    { busca: buscaDebounced, porPagina: 20 },
    { enabled: buscaDebounced.length >= 1, staleTime: 0 },
  )

  const clientes = buscaDebounced.length >= 1 ? (resultadoBusca?.data ?? []) : clientesIniciais
  const selecionado = clientesIniciais.find(c => String(c.id) === value) ?? resultadoBusca?.data.find((c: any) => String(c.id) === value)
  const filtrados = clientes.slice(0, 8)
  const selecionar = (c: typeof clientes[0]) => { onChange(String(c.id)); setBusca(''); setAberto(false) }
  const limpar = () => { onChange(''); setBusca(''); setAberto(false) }

  return (
    <div style={{ position: 'relative' }}>
      <label style={{ display: 'block', color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>Cliente *</label>
      {selecionado && !aberto ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderRadius: 9, background: C.dark, border: `2px solid ${C.solar}50`, cursor: 'pointer' }} onClick={() => setAberto(true)}>
          <div>
            <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: 0 }}>{selecionado.nome}</p>
            {(selecionado.cidade || selecionado.cpfCnpj) && <p style={{ color: C.textDim, fontSize: 11, margin: '2px 0 0' }}>{[selecionado.cpfCnpj, selecionado.cidade && selecionado.estado ? `${selecionado.cidade}/${selecionado.estado}` : null].filter(Boolean).join(' · ')}</p>}
          </div>
          <button onClick={e => { e.stopPropagation(); limpar() }} style={{ background: 'none', border: 'none', color: C.textMuted, cursor: 'pointer', fontSize: 18 }}>×</button>
        </div>
      ) : (
        <div style={{ position: 'relative' }}>
          <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: C.textMuted, fontSize: 13, pointerEvents: 'none' }}>🔍</span>
          <input autoFocus={aberto} value={busca} onChange={e => { setBusca(e.target.value); setAberto(true) }} onFocus={() => setAberto(true)} onBlur={() => setTimeout(() => setAberto(false), 150)} placeholder="Digite o nome do cliente..."
            style={{ width: '100%', padding: '10px 14px 10px 36px', borderRadius: 9, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none', boxSizing: 'border-box' }} />
        </div>
      )}
      {aberto && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, background: C.darkCard, border: `1px solid ${C.darkBorder}`, borderRadius: 10, marginTop: 4, overflow: 'hidden', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
          {filtrados.length === 0 ? <div style={{ padding: '12px 16px', color: C.textDim, fontSize: 13 }}>Nenhum cliente encontrado</div>
            : filtrados.map(c => (
              <div key={c.id} onMouseDown={() => selecionar(c)} style={{ padding: '10px 16px', cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}30` }}
                onMouseEnter={e => (e.currentTarget.style.background = `${C.solar}10`)} onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: '0 0 2px' }}>{c.nome}</p>
                <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>{[c.cpfCnpj, c.cidade && c.estado ? `${c.cidade}/${c.estado}` : null].filter(Boolean).join(' · ')}</p>
              </div>
            ))}
        </div>
      )}
    </div>
  )
}

// ─── SELETOR DO CATÁLOGO ─────────────────────────────────────────────
function CatalogoSelect({ label, itens, onSelect, cor }: {
  label: string
  itens: { id: number; fabricante: string; modelo: string; potenciaWp?: number; potenciaW?: number; tipo?: string; garantiaAnos?: number }[]
  onSelect: (item: any) => void
  cor?: string
}) {
  const [busca, setBusca] = useState('')
  const [aberto, setAberto] = useState(false)
  const c = cor ?? C.accent

  const filtrados = busca.length >= 1
    ? itens.filter(i => `${i.fabricante} ${i.modelo}`.toLowerCase().includes(busca.toLowerCase())).slice(0, 6)
    : itens.slice(0, 6)

  if (itens.length === 0) return null

  return (
    <div style={{ position: 'relative', marginBottom: 10 }}>
      <label style={{ display: 'block', color: C.textDim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>
        📦 {label} <span style={{ color: c, fontWeight: 700 }}>— selecionar do catálogo</span>
      </label>
      <div style={{ position: 'relative' }}>
        <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: C.textMuted, fontSize: 12, pointerEvents: 'none' }}>🔍</span>
        <input
          value={busca}
          onChange={e => { setBusca(e.target.value); setAberto(true) }}
          onFocus={() => setAberto(true)}
          onBlur={() => setTimeout(() => setAberto(false), 150)}
          placeholder={`Buscar ${label.toLowerCase()} cadastrado...`}
          style={{ width: '100%', padding: '8px 12px 8px 30px', borderRadius: 8, background: `${c}08`, border: `1px solid ${c}30`, color: C.text, fontSize: 12, outline: 'none', boxSizing: 'border-box' }}
        />
      </div>
      {aberto && filtrados.length > 0 && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 60, background: C.darkCard, border: `1px solid ${C.darkBorder}`, borderRadius: 10, marginTop: 3, overflow: 'hidden', boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }}>
          {filtrados.map(item => (
            <div key={item.id} onMouseDown={() => { onSelect(item); setBusca(''); setAberto(false) }}
              style={{ padding: '9px 14px', cursor: 'pointer', borderBottom: `1px solid ${C.darkBorder}20`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              onMouseEnter={e => (e.currentTarget.style.background = `${c}10`)}
              onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
              <div>
                <p style={{ color: C.text, fontSize: 13, fontWeight: 600, margin: '0 0 1px' }}>{item.modelo}</p>
                <p style={{ color: C.textMuted, fontSize: 11, margin: 0 }}>{item.fabricante}</p>
              </div>
              <div style={{ textAlign: 'right' }}>
                <p style={{ color: c, fontSize: 12, fontWeight: 700, margin: '0 0 1px' }}>
                  {item.potenciaWp ? `${item.potenciaWp} Wp` : item.potenciaW ? `${item.potenciaW >= 1000 ? `${(item.potenciaW/1000).toFixed(1)} kW` : `${item.potenciaW} W`}` : ''}
                </p>
                {item.tipo && <p style={{ color: C.textDim, fontSize: 10, margin: 0 }}>{item.tipo}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── CONSTANTES ─────────────────────────────────────────────────────
const TOPOLOGIA_OPTIONS = [
  { value: 'microinversor', label: 'Microinversor (recomendado)' },
  { value: 'tradicional',   label: 'Tradicional (String)'        },
  { value: 'otimizador',    label: 'Otimizador de Potência'       },
]
// Off-grid e híbrido são os arranjos que comportam banco de baterias; a
// bateria em si entra como item do kit na aba Dimensionamento da proposta.
const TIPO_SISTEMA_OPTIONS = [
  { value: 'on_grid',  label: 'On-Grid (conectado à rede)' },
  { value: 'hibrido',  label: 'Híbrido (rede + baterias)'  },
  { value: 'off_grid', label: 'Off-Grid (isolado)'         },
]
const TELHADO_OPTIONS = [
  { value: 'ceramico',     label: 'Cerâmico'              },
  { value: 'fibrocimento', label: 'Fibrocimento'           },
  { value: 'metalico',     label: 'Metálico'               },
  { value: 'laje',         label: 'Laje'                   },
  { value: 'shingle',      label: 'Shingle'                },
  { value: 'carport',      label: 'Carport'                },
  { value: 'zipado',       label: 'Zipado (Standing Seam)' },
  { value: 'solo',         label: 'Solo'                   },
]

const hoje     = new Date().toISOString().split('T')[0]
const validade = new Date(Date.now() + 5 * 86400000).toISOString().split('T')[0]

// 2026-10-06: deixou de ser o default silencioso (ver nota em FORM_INICIAL)
// — agora só entra se o usuário clicar em "Preencher com padrão Atom Tech",
// como ponto de partida que ainda precisa ser revisado/editado antes de criar.
const MARCOES_PADRAO = [
  { descricao: 'Entrada — assinatura do contrato',      percentual: 50, prazoDias: 2,  tipoPrazo: 'uteis'    },
  { descricao: '2ª parcela — entrega dos equipamentos', percentual: 20, prazoDias: 2,  tipoPrazo: 'uteis'    },
  { descricao: '3ª parcela — conclusão dos serviços',   percentual: 20, prazoDias: 2,  tipoPrazo: 'uteis'    },
  { descricao: '4ª parcela — 28 dias corridos após 3ª', percentual: 10, prazoDias: 28, tipoPrazo: 'corridos' },
]
const MARCO_VAZIO = { descricao: '', percentual: 0, prazoDias: 2, tipoPrazo: 'uteis' as const }

const FORM_INICIAL = {
  clienteId: '', dataEmissao: hoje, dataValidade: validade, responsavelId: null as number | null,
  modoCalculo: 'kwh', potenciaKwpManual: 0, consumoMensalKwh: 0,
  sobredimensionamento: 50, topologia: 'microinversor', tipoSistema: 'on_grid', tipoTelhado: 'ceramico',
  desvioAzimutal: 0, inclinacaoGraus: 20, pctSimultaneidade: '',
  fabricanteModulo: '', modeloModulo: '', potenciaModuloWp: 620, quantidadeModulosManual: 0,
  fabricanteInversor: '', modeloInversor: '', potenciaInversorKw: 0,
  overloadInversor: 0, entradasPorMicro: 1, quantidadeInversoresManual: 0,
  custoKitFotovoltaico: 0, comissao: 0, descontoAvista: 0,
  // Condições de pagamento: desde 2026-10-06 preenchidas na mão, sem valor
  // padrão aplicado em silêncio — era isso que gerava inconsistência com o
  // fluxo de caixa previsto (ninguém revisava o que o sistema já gravava).
  condicoesAvista: '',
  marcoParcelas: [{ ...MARCO_VAZIO }] as typeof MARCOES_PADRAO,
  incluirFinanciamento: false,
  incluirCartao: false,
  observacoes: '',
  titulo: '',
  propostaRapida: false,
  modeloProposta: 'classico' as 'classico' | 'direto_ao_ponto',
}

const STEPS = ['Cliente', 'Dados Técnicos', 'Precificação']

function estimarCustosInstalacao(qtdModulos: number, qtdInversores: number) {
  const maoObraModulo = 70; const maoObraInversor = 150; const projeto = 800
  return { instModulos: qtdModulos * maoObraModulo, instInversor: qtdInversores * maoObraInversor, projeto, total: qtdModulos * maoObraModulo + qtdInversores * maoObraInversor + projeto }
}

export function NovaPropostaPage() {
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const [step, setStep] = useState(1)
  // Pré-seleciona o cliente quando aberto a partir da página do cliente (?clienteId=N)
  const clienteIdParam = new URLSearchParams(window.location.search).get('clienteId') ?? ''
  const [form, setForm] = useState({ ...FORM_INICIAL, clienteId: clienteIdParam })
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }))

  const { data: clientes }   = trpc.cliente.list.useQuery({ porPagina: 200 }, { staleTime: 0 })
  const { data: catModulos } = trpc.equipamento.listModulos.useQuery({ apenasAtivos: true }, { enabled: step === 2 })
  const { data: catInversores } = trpc.equipamento.listInversores.useQuery({ apenasAtivos: true }, { enabled: step === 2 })

  const { data: sizingPreview, isLoading: loadingSizing } = trpc.calculo.sizing.useQuery(
    { consumoMedioMensalKwh: form.modoCalculo === 'kwh' ? form.consumoMensalKwh : undefined, potenciaFinalKwpManual: form.modoCalculo === 'kwp' ? form.potenciaKwpManual : undefined, topologia: form.topologia, tipoTelhado: form.tipoTelhado, desvioAzimutal: form.desvioAzimutal, inclinacaoGraus: form.inclinacaoGraus, sobredimensionamento: form.sobredimensionamento, potenciaModuloWp: form.potenciaModuloWp || undefined, quantidadeModulosManual: form.quantidadeModulosManual || undefined, empresaId: 1 },
    { enabled: step >= 2 && ((form.modoCalculo === 'kwh' && form.consumoMensalKwh > 0) || (form.modoCalculo === 'kwp' && form.potenciaKwpManual > 0)) }
  )

  const [confirmarDupli, setConfirmarDupli] = useState(false)
  const createMutation = trpc.proposta.create.useMutation({ onSuccess: (data: any) => navigate(`/propostas/${data.propostaId}`) })

  const { data: propostasCliente } = trpc.proposta.list.useQuery(
    { clienteId: Number(form.clienteId), porPagina: 10 },
    { enabled: !!form.clienteId && Number(form.clienteId) > 0 }
  )
  const propostasExistentes = (propostasCliente?.data ?? []).filter((p: any) => !p.isTemplate)

  const handleCreate = () => {
    if (!form.clienteId || !form.responsavelId || form.custoKitFotovoltaico <= 0 || !pagamentoValido) return
    createMutation.mutate({
      clienteId: Number(form.clienteId), responsavelId: form.responsavelId,
      consumoMedioMensalKwh: form.modoCalculo === 'kwh' ? form.consumoMensalKwh : undefined,
      potenciaFinalKwpManual: form.modoCalculo === 'kwp' ? form.potenciaKwpManual : undefined,
      topologia: form.topologia, tipoTelhado: form.tipoTelhado,
      desvioAzimutal: form.desvioAzimutal, inclinacaoGraus: form.inclinacaoGraus,
      pctSimultaneidade: form.pctSimultaneidade === '' ? undefined : Math.min(100, Math.max(0, Number(form.pctSimultaneidade))),
      sobredimensionamento: form.sobredimensionamento,
      custoKitFotovoltaico: form.custoKitFotovoltaico, comissao: form.comissao,
      dataEmissao: form.dataEmissao, dataValidade: form.dataValidade,
      fabricanteModulo: form.fabricanteModulo || undefined, modeloModulo: form.modeloModulo || undefined,
      potenciaModuloWp: form.potenciaModuloWp,
      quantidadeModulosManual: form.quantidadeModulosManual || undefined,
      fabricanteInversor: form.fabricanteInversor || undefined, modeloInversor: form.modeloInversor || undefined,
      potenciaInversorKw: form.potenciaInversorKw || undefined,
      overloadInversor: form.overloadInversor || 0, entradasPorMicro: form.entradasPorMicro || 1,
      quantidadeInversoresManual: form.quantidadeInversoresManual || undefined,
      observacoesInternas: form.observacoes || undefined, tituloServico: form.titulo || undefined,
      propostaRapida: form.propostaRapida || undefined,
      modeloProposta: form.modeloProposta,
      descontoAvista: form.descontoAvista || undefined,
      condicoesAvista: form.condicoesAvista.trim(),
      marcoParcelas: form.marcoParcelas,
      incluirFinanciamento: form.incluirFinanciamento,
      incluirCartao: form.incluirCartao,
    } as any)
  }

  const qtdModulos    = (sizingPreview as any)?.quantidadeModulosAproximada ?? 0
  const qtdInversores = form.topologia === 'microinversor' ? Math.ceil(qtdModulos / (form.entradasPorMicro || 1)) : sizingPreview ? 1 : 0
  const instEstimativa     = qtdModulos > 0 ? estimarCustosInstalacao(qtdModulos, qtdInversores) : null
  const custoTotalEstimado = form.custoKitFotovoltaico + (instEstimativa?.total ?? 0)
  const MARGEM_PADRAO      = 33
  const precoVendaEstimado = custoTotalEstimado * (1 + MARGEM_PADRAO / 100)
  const comissaoEstimada   = precoVendaEstimado * (form.comissao / 100)
  const precoFinalEstimado = precoVendaEstimado + comissaoEstimada

  // Gate de condições de pagamento: nada de avançar com a soma errada ou
  // com a descrição à vista em branco — era isso que o sistema deixava
  // passar em silêncio antes.
  const totalMarcos    = form.marcoParcelas.reduce((s: number, p: any) => s + Number(p.percentual || 0), 0)
  const marcosValidos  = form.marcoParcelas.length > 0 && form.marcoParcelas.every((p: any) => p.descricao.trim().length > 0) && Math.abs(totalMarcos - 100) < 0.5
  const avistaValido   = form.condicoesAvista.trim().length > 0
  const pagamentoValido = marcosValidos && avistaValido

  const StepBar = () => (
    <div style={{ display: 'flex', alignItems: 'center', marginBottom: 28 }}>
      {STEPS.map((s, i) => {
        const n = i + 1, done = step > n, active = step === n
        return (
          <div key={s} style={{ display: 'flex', alignItems: 'center', flex: i < STEPS.length - 1 ? 1 : 'none' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ width: 28, height: 28, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, background: done ? C.green : active ? C.solar : C.darkBorder, color: done || active ? '#fff' : C.textDim }}>{done ? '✓' : n}</div>
              <span style={{ fontSize: 13, fontWeight: active ? 600 : 400, color: active ? C.text : C.textMuted }}>{s}</span>
            </div>
            {i < STEPS.length - 1 && <div style={{ flex: 1, height: 2, background: done ? C.green : C.darkBorder, margin: '0 12px' }} />}
          </div>
        )
      })}
    </div>
  )

  return (
    <PageWrapper>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
        <button onClick={() => navigate(-1)} style={{ background: 'none', border: 'none', color: C.textMuted, cursor: 'pointer', fontSize: 20 }}>←</button>
        <h2 style={{ color: C.text, fontSize: 16, fontWeight: 600, margin: 0 }}>Nova Proposta</h2>
      </div>

      <Card style={{ padding: isMobile ? '18px 16px' : '28px 32px', maxWidth: isMobile ? '100%' : 820 }}>
        <StepBar />

        {/* ── STEP 1 ── */}
        {step === 1 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <h3 style={{ color: C.text, fontSize: 15, fontWeight: 600, margin: '0 0 4px' }}>Selecione o Cliente</h3>
            <ClienteAutocomplete clientes={clientes?.data ?? []} value={form.clienteId} onChange={id => { set('clienteId', id); setConfirmarDupli(false) }} />
            {form.clienteId && propostasExistentes.length > 0 && !confirmarDupli && (
              <div style={{ background: `${C.warning}12`, border: `1px solid ${C.warning}40`, borderRadius: 10, padding: '12px 16px' }}>
                <p style={{ color: C.warning, fontSize: 13, fontWeight: 700, margin: '0 0 6px' }}>
                  ⚠️ Este cliente já possui {propostasExistentes.length} proposta{propostasExistentes.length > 1 ? 's' : ''} cadastrada{propostasExistentes.length > 1 ? 's' : ''}
                </p>
                <p style={{ color: C.warning, fontSize: 12, margin: '0 0 10px', opacity: 0.85 }}>
                  {propostasExistentes.map((p: any) => p.numero).join(', ')}
                </p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Btn variant="ghost" size="sm" onClick={() => set('clienteId', '')}>Desistir</Btn>
                  <Btn size="sm" onClick={() => setConfirmarDupli(true)}>Continuar mesmo assim</Btn>
                </div>
              </div>
            )}
            {form.clienteId && (
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 14 }}>
                <Input label="Data de Emissão"  type="date" value={form.dataEmissao}  onChange={(e: any) => set('dataEmissao',  e.target.value)} />
                <Input label="Data de Validade" type="date" value={form.dataValidade} onChange={(e: any) => set('dataValidade', e.target.value)} />
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
              <Btn disabled={!form.clienteId || (propostasExistentes.length > 0 && !confirmarDupli)} onClick={() => setStep(2)}>Próximo →</Btn>
            </div>
          </div>
        )}

        {/* ── STEP 2 ── */}
        {step === 2 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <h3 style={{ color: C.text, fontSize: 15, fontWeight: 600, margin: '0 0 4px' }}>Dados Técnicos do Sistema</h3>

            <div>
              <p style={{ color: C.textMuted, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', margin: '0 0 10px' }}>Como dimensionar?</p>
              <div style={{ display: 'flex', gap: 10 }}>
                {[{ value: 'kwh', label: '⚡ Por Consumo (kWh/mês)', desc: 'Informa o consumo médio e o sistema calcula a potência' }, { value: 'kwp', label: '☀️ Por Potência (kWp)', desc: 'Informa diretamente a potência desejada do sistema' }].map(opt => (
                  <div key={opt.value} onClick={() => set('modoCalculo', opt.value)} style={{ flex: 1, padding: '14px 16px', borderRadius: 10, cursor: 'pointer', border: `2px solid ${form.modoCalculo === opt.value ? C.solar : C.darkBorder}`, background: form.modoCalculo === opt.value ? `${C.solar}10` : C.dark }}>
                    <p style={{ color: form.modoCalculo === opt.value ? C.solar : C.text, fontWeight: 600, fontSize: 13, margin: '0 0 4px' }}>{opt.label}</p>
                    <p style={{ color: C.textDim, fontSize: 11, margin: 0 }}>{opt.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            {form.modoCalculo === 'kwh' ? (
              <div>
                <Input label="Consumo Médio Mensal (kWh) *" type="number" value={form.consumoMensalKwh || ''} onChange={(e: any) => set('consumoMensalKwh', Number(e.target.value))} placeholder="Ex: 1500" />
                <p style={{ color: C.textDim, fontSize: 11, marginTop: 4 }}>Consumo médio dos últimos 12 meses ou valor atual da conta de energia</p>
              </div>
            ) : (
              <div>
                <Input label="Potência do Sistema (kWp) *" type="number" value={form.potenciaKwpManual || ''} onChange={(e: any) => set('potenciaKwpManual', Number(e.target.value))} placeholder="Ex: 10.5" />
                <p style={{ color: C.textDim, fontSize: 11, marginTop: 4 }}>Potência total desejada para o sistema fotovoltaico</p>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 14 }}>
              <Select label="Topologia"       options={TOPOLOGIA_OPTIONS} value={form.topologia}   onChange={(e: any) => set('topologia',   e.target.value)} />
              <Select label="Tipo de Sistema" options={TIPO_SISTEMA_OPTIONS} value={form.tipoSistema} onChange={(e: any) => set('tipoSistema', e.target.value)} />
              <Select label="Tipo de Telhado" options={TELHADO_OPTIONS}   value={form.tipoTelhado} onChange={(e: any) => set('tipoTelhado', e.target.value)} />
              <Input label="Desvio Azimutal (°)" type="number" value={form.desvioAzimutal}  onChange={(e: any) => set('desvioAzimutal',  Number(e.target.value))} suffix="°" />
              <Input label="Inclinação (°)"       type="number" value={form.inclinacaoGraus} onChange={(e: any) => set('inclinacaoGraus', Number(e.target.value))} suffix="°" />
              <div>
                <Input label="Consumo simultâneo (%)" type="number" value={form.pctSimultaneidade} onChange={(e: any) => set('pctSimultaneidade', e.target.value)} placeholder="Padrão da empresa" suffix="%" />
                <p style={{ color: C.textDim, fontSize: 10.5, margin: '4px 0 0', lineHeight: 1.4 }}>Parte da geração usada na hora em que é produzida (não paga Fio B nem ECR). Casa vazia de dia: 15–25%; comércio diurno: 40–60%. Vazio = padrão da empresa.</p>
              </div>
            </div>

            <div>
              <label style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', display: 'block', marginBottom: 8 }}>Sobredimensionamento (50% a 80%)</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <input type="range" min={50} max={80} step={5} value={form.sobredimensionamento} onChange={(e: any) => set('sobredimensionamento', Number(e.target.value))} style={{ flex: 1 }} />
                <span style={{ color: C.solar, fontWeight: 700, fontSize: 16, minWidth: 40, fontFamily: 'monospace' }}>{form.sobredimensionamento}%</span>
              </div>
            </div>

            {loadingSizing && <div style={{ textAlign: 'center', padding: 20 }}><Spinner /></div>}
            {sizingPreview && !loadingSizing && (
              <div style={{ background: `${C.green}10`, borderRadius: 10, padding: '14px 18px', border: `1px solid ${C.green}30` }}>
                <p style={{ color: C.green, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', margin: '0 0 10px' }}>Preview do Dimensionamento</p>
                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)', gap: 10 }}>
                  {[{ label: 'Potência Final', value: `${Number((sizingPreview as any).potenciaFinalKwp).toFixed(2)} kWp`, color: C.solar }, { label: 'Geração Anual', value: `${Number((sizingPreview as any).geracaoAnualKwh).toLocaleString('pt-BR')} kWh`, color: C.green }, { label: 'Área Estimada', value: `${Number((sizingPreview as any).areaEstimadaM2).toFixed(0)} m²`, color: C.text }, { label: 'Cobertura do Consumo', value: `${Number((sizingPreview as any).percentualCompensacao).toFixed(0)}%`, color: C.accent }].map((k: any) => (
                    <div key={k.label} style={{ textAlign: 'center' }}>
                      <p style={{ color: C.textDim, fontSize: 10, textTransform: 'uppercase', margin: '0 0 2px' }}>{k.label}</p>
                      <p style={{ color: k.color, fontSize: 15, fontWeight: 700, margin: 0, fontFamily: 'monospace' }}>{k.value}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ── MÓDULOS ── */}
            <div style={{ borderTop: `1px solid ${C.darkBorder}`, paddingTop: 16 }}>
              <p style={{ color: C.textMuted, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', margin: '0 0 12px' }}>Módulos Fotovoltaicos</p>

              <CatalogoSelect
                label="Módulo"
                itens={catModulos ?? []}
                cor={C.solar}
                onSelect={m => setForm(f => ({ ...f, fabricanteModulo: m.fabricante, modeloModulo: m.modelo, potenciaModuloWp: m.potenciaWp ?? f.potenciaModuloWp }))}
              />

              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 1fr 110px 110px', gap: 12, marginBottom: 16 }}>
                <Input label="Fabricante"    value={form.fabricanteModulo}        onChange={(e: any) => set('fabricanteModulo',       e.target.value)} placeholder="Ex: JA Solar" />
                <Input label="Modelo"        value={form.modeloModulo}            onChange={(e: any) => set('modeloModulo',           e.target.value)} placeholder="Ex: JAM72S30-620" />
                <Input label="Potência (Wp)" type="number" value={form.potenciaModuloWp || ''}        onChange={(e: any) => set('potenciaModuloWp',       Number(e.target.value))} placeholder="620" />
                <Input label="Qtd. Manual"   type="number" value={form.quantidadeModulosManual || ''} onChange={(e: any) => set('quantidadeModulosManual', Number(e.target.value))} placeholder="Auto" />
              </div>

              {/* ── INVERSORES ── */}
              <p style={{ color: C.textMuted, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', margin: '0 0 12px' }}>
                {form.topologia === 'microinversor' ? 'Microinversores' : 'Inversores'}
              </p>

              <CatalogoSelect
                label={form.topologia === 'microinversor' ? 'Microinversor' : 'Inversor'}
                itens={(catInversores ?? []).filter((i: any) => form.topologia === 'microinversor' ? i.tipo === 'microinversor' : i.tipo !== 'microinversor')}
                cor={C.accent}
                onSelect={inv => setForm(f => ({ ...f, fabricanteInversor: inv.fabricante, modeloInversor: inv.modelo, potenciaInversorKw: inv.potenciaW ? (form.topologia === 'microinversor' ? inv.potenciaW : inv.potenciaW / 1000) : f.potenciaInversorKw }))}
              />

              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 1fr 110px 110px', gap: 12 }}>
                <Input label="Fabricante" value={form.fabricanteInversor} onChange={(e: any) => set('fabricanteInversor', e.target.value)} placeholder="Ex: Sungrow" />
                <Input label="Modelo"     value={form.modeloInversor}     onChange={(e: any) => set('modeloInversor',     e.target.value)} placeholder="Ex: SG5.0RT" />
                <Input label={form.topologia === 'microinversor' ? 'Potência (Wp)' : 'Potência (kW)'} type="number" value={form.potenciaInversorKw || ''} onChange={(e: any) => set('potenciaInversorKw', Number(e.target.value))} placeholder={form.topologia === 'microinversor' ? '2000' : '12'} />
                {form.topologia === 'microinversor' ? (
                  <div>
                    <Input label="Entradas/Micro" type="number" value={form.entradasPorMicro || ''} onChange={(e: any) => set('entradasPorMicro', Number(e.target.value))} placeholder="1" />
                    {sizingPreview && form.entradasPorMicro > 0 && <p style={{ color: C.textDim, fontSize: 11, margin: '2px 0 0' }}>Auto: {Math.ceil((sizingPreview as any).quantidadeModulosAproximada / form.entradasPorMicro)}</p>}
                  </div>
                ) : (
                  <div>
                    <Input label="Overload (%)" type="number" value={form.overloadInversor || ''} onChange={(e: any) => set('overloadInversor', Number(e.target.value))} placeholder="Ex: 80" />
                    {form.potenciaInversorKw > 0 && form.overloadInversor > 0 && <p style={{ color: C.green, fontSize: 11, margin: '2px 0 0' }}>Cap: {(form.potenciaInversorKw * (1 + form.overloadInversor / 100)).toFixed(1)} kW</p>}
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
              <Btn variant="ghost" onClick={() => setStep(1)}>← Voltar</Btn>
              <Btn disabled={(form.modoCalculo === 'kwh' && form.consumoMensalKwh <= 0) || (form.modoCalculo === 'kwp' && form.potenciaKwpManual <= 0)} onClick={() => setStep(3)}>Próximo →</Btn>
            </div>
          </div>
        )}

        {/* ── STEP 3 ── */}
        {step === 3 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <h3 style={{ color: C.text, fontSize: 15, fontWeight: 600, margin: '0 0 4px' }}>Precificação e Condições</h3>
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 14 }}>
              <div>
                <Input label="Custo do Kit Fotovoltaico (R$) *" type="number" value={form.custoKitFotovoltaico || ''} onChange={(e: any) => set('custoKitFotovoltaico', Number(e.target.value))} placeholder="Ex: 18500" />
                <p style={{ color: C.textDim, fontSize: 11, marginTop: 4 }}>Custo dos equipamentos (kit). Instalação e projeto são calculados automaticamente.</p>
              </div>
              <div>
                <Input label="Comissão do Vendedor (%)" type="number" value={form.comissao || ''} onChange={(e: any) => set('comissao', Number(e.target.value))} placeholder="0" suffix="%" />
                <p style={{ color: C.textDim, fontSize: 11, marginTop: 4 }}>Adicionada ao preço de venda. Deixe 0 se não houver comissão.</p>
              </div>
            </div>

            {form.custoKitFotovoltaico > 0 && (
              <div style={{ background: `${C.solar}10`, borderRadius: 10, padding: '16px 18px', border: `1px solid ${C.solar}30` }}>
                <p style={{ color: C.solar, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', margin: '0 0 12px' }}>Estimativa de Preço — Margem padrão de {MARGEM_PADRAO}%</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: C.textDim, fontSize: 12 }}>Custo do Kit</span><span style={{ color: C.text, fontSize: 12, fontFamily: 'monospace' }}>{formatCurrency(form.custoKitFotovoltaico)}</span></div>
                  {instEstimativa && (<>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: C.textDim, fontSize: 12 }}>Instalação estimada ({qtdModulos} mód. + {qtdInversores} inv.)</span><span style={{ color: C.textDim, fontSize: 12, fontFamily: 'monospace' }}>{formatCurrency(instEstimativa.instModulos + instEstimativa.instInversor)}</span></div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: C.textDim, fontSize: 12 }}>Projeto de engenharia</span><span style={{ color: C.textDim, fontSize: 12, fontFamily: 'monospace' }}>{formatCurrency(instEstimativa.projeto)}</span></div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: `1px solid ${C.darkBorder}40`, paddingTop: 6 }}><span style={{ color: C.text, fontSize: 12, fontWeight: 600 }}>Custo Total Estimado</span><span style={{ color: C.text, fontSize: 12, fontWeight: 700, fontFamily: 'monospace' }}>{formatCurrency(custoTotalEstimado)}</span></div>
                  </>)}
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: C.textDim, fontSize: 12 }}>Markup {MARGEM_PADRAO}%</span><span style={{ color: C.textDim, fontSize: 12, fontFamily: 'monospace' }}>+{formatCurrency(custoTotalEstimado * MARGEM_PADRAO / 100)}</span></div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: C.textDim, fontSize: 12 }}>Preço de Venda</span><span style={{ color: C.text, fontSize: 12, fontFamily: 'monospace' }}>{formatCurrency(precoVendaEstimado)}</span></div>
                  {form.comissao > 0 && <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: C.textDim, fontSize: 12 }}>Comissão {form.comissao}%</span><span style={{ color: C.textDim, fontSize: 12, fontFamily: 'monospace' }}>+{formatCurrency(comissaoEstimada)}</span></div>}
                  <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: `1px solid ${C.solar}40`, paddingTop: 6, marginTop: 2 }}><span style={{ color: C.solar, fontSize: 14, fontWeight: 700 }}>Preço Final Estimado</span><span style={{ color: C.solar, fontSize: 16, fontWeight: 800, fontFamily: 'monospace' }}>{formatCurrency(precoFinalEstimado)}</span></div>
                  <p style={{ color: C.textDim, fontSize: 10, margin: '4px 0 0', fontStyle: 'italic' }}>* Estimativa. A margem definitiva pode ser ajustada após criar a proposta.</p>
                </div>
              </div>
            )}

            <div style={{ background: C.dark, borderRadius: 10, padding: '14px 16px', border: `1px solid ${C.darkBorder}` }}>
              <p style={{ color: C.text, fontSize: 13, fontWeight: 700, margin: '0 0 2px' }}>💳 Condições de Pagamento *</p>
              <p style={{ color: C.textDim, fontSize: 11, margin: '0 0 12px' }}>
                Preenchimento manual — nada aqui vem pronto. É isso que evita a proposta sair com uma condição
                que ninguém revisou e que não bate com o que foi combinado.
              </p>

              {/* À Vista — sempre oferecida */}
              <div style={{ marginBottom: 14 }}>
                <p style={{ color: C.text, fontSize: 12.5, fontWeight: 600, margin: '0 0 8px' }}>💰 À Vista</p>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input type="number" min={0} max={30} value={form.descontoAvista || ''} onChange={(e: any) => set('descontoAvista', Number(e.target.value))} placeholder="0" style={{ width: 70, padding: '8px 10px', borderRadius: 7, background: C.darkCard, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none' }} />
                    <span style={{ color: C.textMuted, fontSize: 12 }}>% de desconto</span>
                  </div>
                  {form.descontoAvista > 0 && form.custoKitFotovoltaico > 0 && <span style={{ color: C.green, fontSize: 13, fontWeight: 600 }}>À vista: {formatCurrency(precoFinalEstimado * (1 - form.descontoAvista / 100))}</span>}
                </div>
                <input
                  value={form.condicoesAvista}
                  onChange={(e: any) => set('condicoesAvista', e.target.value)}
                  placeholder="Condições — ex.: pagamento integral via PIX em até 2 dias úteis após a assinatura do contrato"
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 7, background: C.darkCard, border: `1px solid ${!avistaValido ? `${C.danger}60` : C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none', boxSizing: 'border-box' }}
                />
              </div>

              {/* Parcelado por Marcos */}
              <div style={{ borderTop: `1px solid ${C.darkBorder}`, paddingTop: 12, marginBottom: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <p style={{ color: C.text, fontSize: 12.5, fontWeight: 600, margin: 0 }}>📋 Parcelado por Marcos</p>
                  <button type="button" onClick={() => set('marcoParcelas', MARCOES_PADRAO.map(m => ({ ...m })))} style={{ background: 'none', border: 'none', color: C.textMuted, fontSize: 11, cursor: 'pointer', textDecoration: 'underline' }}>
                    Preencher com padrão Atom Tech (ainda editável)
                  </button>
                </div>
                {form.marcoParcelas.map((p: any, i: number) => (
                  <div key={i} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 50px 50px 26px' : '1fr 60px 60px 90px 26px', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                    <input value={p.descricao} placeholder="Ex.: Entrada — assinatura do contrato" onChange={(e: any) => { const n = [...form.marcoParcelas]; (n[i] as any) = { ...n[i], descricao: e.target.value }; set('marcoParcelas', n) }} style={{ padding: '6px 10px', borderRadius: 7, background: C.darkCard, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none' }} />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}><input type="number" min={0} max={100} value={p.percentual || ''} onChange={(e: any) => { const n = [...form.marcoParcelas]; (n[i] as any) = { ...n[i], percentual: Number(e.target.value) }; set('marcoParcelas', n) }} style={{ width: '100%', padding: '6px', borderRadius: 7, background: C.darkCard, border: `1px solid ${C.darkBorder}`, color: C.solar, fontSize: 13, fontWeight: 700, outline: 'none' }} /><span style={{ color: C.textDim, fontSize: 10 }}>%</span></div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}><input type="number" min={0} value={p.prazoDias} onChange={(e: any) => { const n = [...form.marcoParcelas]; (n[i] as any) = { ...n[i], prazoDias: Number(e.target.value) }; set('marcoParcelas', n) }} style={{ width: '100%', padding: '6px', borderRadius: 7, background: C.darkCard, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 12, outline: 'none' }} /><span style={{ color: C.textDim, fontSize: 10 }}>d</span></div>
                    <select value={p.tipoPrazo} onChange={(e: any) => { const n = [...form.marcoParcelas]; (n[i] as any) = { ...n[i], tipoPrazo: e.target.value }; set('marcoParcelas', n) }} style={{ padding: '6px', borderRadius: 7, background: C.darkCard, border: `1px solid ${C.darkBorder}`, color: C.textMuted, fontSize: 11, outline: 'none' }}><option value="uteis">úteis</option><option value="corridos">corridos</option></select>
                    <button type="button" onClick={() => set('marcoParcelas', form.marcoParcelas.length > 1 ? form.marcoParcelas.filter((_: any, j: number) => j !== i) : form.marcoParcelas)} disabled={form.marcoParcelas.length === 1} style={{ padding: '6px 0', borderRadius: 7, border: `1px solid ${C.danger}40`, background: `${C.danger}10`, color: form.marcoParcelas.length === 1 ? C.textDim : C.danger, cursor: form.marcoParcelas.length === 1 ? 'default' : 'pointer', fontSize: 11 }}>✕</button>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTop: `1px solid ${C.darkBorder}` }}>
                  <button type="button" onClick={() => set('marcoParcelas', [...form.marcoParcelas, { ...MARCO_VAZIO }])} style={{ background: 'none', border: 'none', color: C.accent, fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>+ Adicionar marco</button>
                  <span style={{ fontSize: 12, fontWeight: 700, color: Math.abs(totalMarcos - 100) < 0.5 ? C.green : C.danger }}>Total: {totalMarcos}% {Math.abs(totalMarcos - 100) >= 0.5 ? '⚠ deve ser 100%' : '✓'}</span>
                </div>
              </div>

              {/* Financiamento e Cartão — opcionais conforme o tipo de proposta */}
              <div style={{ borderTop: `1px solid ${C.darkBorder}`, paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label onClick={() => set('incluirFinanciamento', !form.incluirFinanciamento)} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input type="checkbox" checked={form.incluirFinanciamento} readOnly style={{ accentColor: C.solar, cursor: 'pointer' }} />
                  <span style={{ color: C.text, fontSize: 12.5 }}>🏦 Incluir Financiamento Bancário <span style={{ color: C.textDim }}>(até 72 meses)</span></span>
                </label>
                <label onClick={() => set('incluirCartao', !form.incluirCartao)} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input type="checkbox" checked={form.incluirCartao} readOnly style={{ accentColor: C.solar, cursor: 'pointer' }} />
                  <span style={{ color: C.text, fontSize: 12.5 }}>💳 Incluir Cartão de Crédito <span style={{ color: C.textDim }}>(até 18 parcelas)</span></span>
                </label>
              </div>
            </div>

            <div>
              <div style={{ marginBottom: 12 }}>
                <ResponsavelPropostaSelect
                  value={form.responsavelId}
                  onChange={id => set('responsavelId', id)}
                  labelStyle={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', display: 'block', marginBottom: 6 }}
                  selectStyle={{ width: '100%', padding: '10px 14px', borderRadius: 9, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none', boxSizing: 'border-box' }}
                />
              </div>
              <label style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', display: 'block', marginBottom: 6 }}>Título da Proposta</label>
              <input value={form.titulo} onChange={(e: any) => set('titulo', e.target.value)} placeholder="Opcional — ex: Sistema 12 kWp — Casa de Praia (aparece na listagem)" style={{ width: '100%', padding: '10px 14px', borderRadius: 9, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, outline: 'none', boxSizing: 'border-box', marginBottom: 12 }} />
              <label style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', display: 'block', marginBottom: 6 }}>Observações</label>
              <textarea value={form.observacoes} onChange={(e: any) => set('observacoes', e.target.value)} rows={2} placeholder="Informações adicionais ou peculiaridades da instalação..." style={{ width: '100%', padding: '10px 14px', borderRadius: 9, background: C.dark, border: `1px solid ${C.darkBorder}`, color: C.text, fontSize: 13, resize: 'vertical', outline: 'none', boxSizing: 'border-box', marginBottom: 12 }} />
              <label style={{ color: C.textDim, fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', display: 'block', marginBottom: 6 }}>Modelo da Proposta</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div onClick={() => set('modeloProposta', 'classico')} style={{ cursor: 'pointer', padding: '12px 14px', borderRadius: 9, background: form.modeloProposta === 'classico' ? '#F5A62312' : C.dark, border: `1px solid ${form.modeloProposta === 'classico' ? '#F5A62360' : C.darkBorder}` }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: C.text, fontSize: 13, fontWeight: 700 }}>
                    <span style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${form.modeloProposta === 'classico' ? C.solar : C.textDim}`, background: form.modeloProposta === 'classico' ? C.solar : 'transparent', flexShrink: 0 }} />
                    📄 Clássico
                  </span>
                  <span style={{ display: 'block', color: C.textMuted, fontSize: 11, marginTop: 4 }}>Apresentação institucional e técnica primeiro; condições comerciais e análise financeira (com payback) no meio/fim.</span>
                </div>
                <div onClick={() => set('modeloProposta', 'direto_ao_ponto')} style={{ cursor: 'pointer', padding: '12px 14px', borderRadius: 9, background: form.modeloProposta === 'direto_ao_ponto' ? '#F5A62312' : C.dark, border: `1px solid ${form.modeloProposta === 'direto_ao_ponto' ? '#F5A62360' : C.darkBorder}` }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: C.text, fontSize: 13, fontWeight: 700 }}>
                    <span style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${form.modeloProposta === 'direto_ao_ponto' ? C.solar : C.textDim}`, background: form.modeloProposta === 'direto_ao_ponto' ? C.solar : 'transparent', flexShrink: 0 }} />
                    🎯 Direto ao Ponto
                  </span>
                  <span style={{ display: 'block', color: C.textMuted, fontSize: 11, marginTop: 4 }}>Cliente, oferta, investimento e pagamento logo no início. Sem payback na abertura — institucional e financeiro viram material de apoio no final. Tudo reativável/reordenável depois em "Blocos da Proposta".</span>
                </div>
              </div>
              {form.modeloProposta === 'classico' && (
                <label onClick={() => set('propostaRapida', !form.propostaRapida)} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', padding: '12px 14px', borderRadius: 9, marginTop: 10, background: form.propostaRapida ? '#F5A62312' : C.dark, border: `1px solid ${form.propostaRapida ? '#F5A62360' : C.darkBorder}` }}>
                  <input type="checkbox" checked={form.propostaRapida} readOnly style={{ marginTop: 2, accentColor: '#F5A623', cursor: 'pointer' }} />
                  <span>
                    <span style={{ display: 'block', color: C.text, fontSize: 13, fontWeight: 700 }}>⚡ Proposta Rápida</span>
                    <span style={{ display: 'block', color: C.textMuted, fontSize: 11, marginTop: 2 }}>PDF enxuto: capa, dimensionamento, equipamentos, análise financeira, condições de pagamento e aceite — sem os blocos institucionais. Reativáveis depois em "Blocos da Proposta".</span>
                  </span>
                </label>
              )}
            </div>

            {!pagamentoValido && (
              <p style={{ color: C.danger, fontSize: 11.5, margin: 0 }}>
                ⚠ Preencha as condições de pagamento acima (à vista + marcos somando 100%) para poder criar a proposta.
              </p>
            )}

            {createMutation.error && <div style={{ background: '#3A1A1A', border: `1px solid ${C.danger}`, borderRadius: 8, padding: '10px 14px', color: C.danger, fontSize: 13 }}>{(createMutation.error as any).message}</div>}

            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
              <Btn variant="ghost" onClick={() => setStep(2)}>← Voltar</Btn>
              <Btn onClick={handleCreate} disabled={!form.responsavelId || form.custoKitFotovoltaico <= 0 || !pagamentoValido || createMutation.isLoading}>{createMutation.isLoading ? '⏳ Criando...' : '✓ Criar Proposta'}</Btn>
            </div>
          </div>
        )}
      </Card>
    </PageWrapper>
  )
}