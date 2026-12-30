import { useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { DndContext, DragOverlay, useDraggable, useDroppable, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import { trpc } from '../../lib/trpc'
import { formatDate } from '../../lib/utils'
import { Spinner } from '../../components/ui'
import { CadastroRapidoCliente } from '../../components/ui/CadastroRapidoCliente'
import { TecnicoResponsavelPicker } from '../../components/TecnicoResponsavelPicker'
import { useIsMobile } from '../../hooks/useIsMobile'
import { servicoDaOS, contratoDaOS, textoBuscaOS } from '../../lib/osServico'

const STATUS_OS = [
  { id: 'aberta',       label: 'Aberta',       color: '#58A6FF', icon: '📋' },
  { id: 'em_execucao',  label: 'Em Execução',  color: '#F5A623', icon: '🔧' },
  { id: 'pendencia',    label: 'Pendência',    color: '#D97706', icon: '⚠️' },
  { id: 'concluida',    label: 'Concluída',    color: '#3EBB7A', icon: '✅' },
  { id: 'cancelada',    label: 'Cancelada',    color: '#F85149', icon: '✕' },
]

const CORES_ETIQUETA = ['#58A6FF', '#F5A623', '#3EBB7A', '#F85149', '#A371F7', '#39C5CF', '#FF7B72']

function ProgressBar({ feitos, total }: { feitos: number; total: number }) {
  const pct = total > 0 ? Math.round((feitos / total) * 100) : 0
  const color = pct === 100 ? '#3EBB7A' : pct > 50 ? '#F5A623' : '#58A6FF'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <div style={{ flex: 1, height: 3, background: '#1E3050', borderRadius: 2, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 2, transition: 'width 0.3s' }} />
      </div>
      <span style={{ fontSize: 10, color: '#7488A8', fontFamily: 'monospace', flexShrink: 0 }}>{feitos}/{total}</span>
    </div>
  )
}

// ─── Modal Nova OS Avulsa ─────────────────────────────────────────────────────
// OS sem proposta/contrato: pós-venda, visita técnica, manutenção, retorno etc.
function ModalNovaOSAvulsa({ onClose, onSucesso }: { onClose: () => void; onSucesso: (id: number, numero: string) => void }) {
  const isMobile = useIsMobile()
  const [form, setForm] = useState({
    clienteId: '', titulo: '', resumoServico: '', localizacao: '',
    tecnicoResponsavel: '', tecnicoResponsavelId: null as number | null, dataPrevistaInicio: '', dataPrevistaFim: '',
  })
  const [buscaCliente, setBuscaCliente] = useState('')
  const [mostraCadastro, setMostraCadastro] = useState(false)
  const [clienteNomeLocal, setClienteNomeLocal] = useState('') // nome do recém-cadastrado (antes do refetch da lista)
  const [erro, setErro] = useState('')

  const { data: clientesData } = (trpc as any).cliente.list.useQuery({ porPagina: 200 })
  const clientes: any[] = (clientesData?.data ?? []).filter((c: any) => !c.cancelado)

  const criarMut = (trpc as any).os.criar.useMutation({
    onSuccess: (res: any) => onSucesso(res.id, res.numero),
    onError: (e: any) => setErro(e.message ?? 'Erro ao criar OS'),
  })

  const clienteSelecionado = clientes.find(c => String(c.id) === form.clienteId)
  const clientesFiltrados = buscaCliente.trim()
    ? clientes.filter(c => c.nome.toLowerCase().includes(buscaCliente.toLowerCase()))
    : []

  const salvar = () => {
    setErro('')
    if (!form.clienteId) return setErro('Selecione o cliente')
    if (!form.titulo.trim()) return setErro('Informe o título da OS (ex.: Visita técnica, Pós-venda, Manutenção)')
    criarMut.mutate({
      clienteId:          parseInt(form.clienteId),
      titulo:             form.titulo.trim(),
      resumoServico:      form.resumoServico.trim() || undefined,
      localizacao:        form.localizacao.trim() || undefined,
      tecnicoResponsavel: form.tecnicoResponsavel.trim() || undefined,
      tecnicoResponsavelId: form.tecnicoResponsavelId ?? undefined,
      dataPrevistaInicio: form.dataPrevistaInicio || undefined,
      dataPrevistaFim:    form.dataPrevistaFim || undefined,
      temAgendamento:     false,
    })
  }

  const inputSt: React.CSSProperties = {
    width: '100%', padding: '8px 12px', borderRadius: 8, boxSizing: 'border-box',
    border: '1px solid #1E3050', background: '#0C1828', color: '#C8D8EC',
    fontSize: 13, outline: 'none', fontFamily: 'inherit',
  }
  const labelSt: React.CSSProperties = {
    display: 'block', fontSize: 10, color: '#7488A8', fontWeight: 600,
    textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4,
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100, backdropFilter: 'blur(4px)' }}>
      <div style={{ background: '#111D2E', borderRadius: 14, border: '1px solid #1E3050', width: isMobile ? '96vw' : 560, maxHeight: '92vh', overflowY: 'auto', padding: isMobile ? 18 : 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <h2 style={{ color: '#C8D8EC', fontSize: 15, fontWeight: 800, margin: 0 }}>🛠 Nova OS Avulsa</h2>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#7488A8', fontSize: 18, cursor: 'pointer' }}>×</button>
        </div>
        <p style={{ color: '#7488A8', fontSize: 11, margin: '0 0 16px', lineHeight: 1.5 }}>
          Para pós-venda, visita técnica, manutenção ou qualquer serviço sem contrato vinculado.
          OS de instalação continua sendo gerada pela proposta.
        </p>

        {erro && (
          <div style={{ background: '#7F1D1D20', border: '1px solid #B91C1C', borderRadius: 8, padding: '8px 12px', marginBottom: 14, color: '#FCA5A5', fontSize: 12 }}>
            ⚠ {erro}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Cliente */}
          <div>
            <label style={labelSt}>Cliente *</label>
            {form.clienteId ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#3EBB7A12', border: '1px solid #3EBB7A40', borderRadius: 8, padding: '8px 12px' }}>
                <span style={{ fontSize: 13, color: '#C8D8EC', fontWeight: 600 }}>{clienteSelecionado?.nome ?? clienteNomeLocal}</span>
                <button onClick={() => { setForm(f => ({ ...f, clienteId: '' })); setClienteNomeLocal('') }} style={{ background: 'none', border: 'none', color: '#7488A8', cursor: 'pointer', fontSize: 15 }}>×</button>
              </div>
            ) : (
              <>
                <div style={{ position: 'relative' }}>
                  <input value={buscaCliente} onChange={e => { setBuscaCliente(e.target.value); setMostraCadastro(false) }} placeholder="Buscar cliente pelo nome... ou cadastrar novo" style={inputSt} />
                  {buscaCliente.trim() && !mostraCadastro && (
                    <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, background: '#131F30', border: '1px solid #1E3050', borderRadius: 8, marginTop: 4, maxHeight: 220, overflowY: 'auto', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
                      {clientesFiltrados.slice(0, 8).map(c => (
                        <div key={c.id}
                          onClick={() => { setForm(f => ({ ...f, clienteId: String(c.id) })); setBuscaCliente('') }}
                          style={{ padding: '9px 14px', cursor: 'pointer', fontSize: 13, color: '#C8D8EC', borderBottom: '1px solid #1E305040' }}
                          onMouseEnter={e => (e.currentTarget.style.background = '#1A2438')}
                          onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                        >{c.nome}</div>
                      ))}
                      {/* Sempre oferece cadastrar novo — o técnico de campo não tem acesso à tela de Clientes */}
                      <div
                        onClick={() => setMostraCadastro(true)}
                        style={{ padding: '10px 14px', cursor: 'pointer', fontSize: 12, color: '#3EBB7A', fontWeight: 700, borderTop: clientesFiltrados.length > 0 ? '1px solid #1E3050' : 'none' }}
                        onMouseEnter={e => (e.currentTarget.style.background = '#3EBB7A10')}
                        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                      >
                        ＋ Cadastrar "{buscaCliente.trim()}" como novo cliente
                      </div>
                    </div>
                  )}
                </div>
                {mostraCadastro && (
                  <CadastroRapidoCliente
                    nomeInicial={buscaCliente.trim().toUpperCase()}
                    onCriado={c => {
                      setForm(f => ({ ...f, clienteId: String(c.id) }))
                      setClienteNomeLocal(c.nome)
                      setBuscaCliente('')
                      setMostraCadastro(false)
                    }}
                    onCancelar={() => setMostraCadastro(false)}
                  />
                )}
              </>
            )}
          </div>

          <div>
            <label style={labelSt}>Título da OS *</label>
            <input value={form.titulo} onChange={e => setForm(f => ({ ...f, titulo: e.target.value }))}
              placeholder="Ex.: Visita técnica, Pós-venda, Limpeza de painéis..." style={inputSt} />
          </div>

          <div>
            <label style={labelSt}>Resumo do serviço (orientação do técnico)</label>
            <textarea value={form.resumoServico} onChange={e => setForm(f => ({ ...f, resumoServico: e.target.value }))}
              placeholder="O que deve ser feito no local..." style={{ ...inputSt, minHeight: 70, resize: 'vertical' }} />
          </div>

          <div>
            <label style={labelSt}>Localização do serviço</label>
            <input value={form.localizacao} onChange={e => setForm(f => ({ ...f, localizacao: e.target.value }))}
              placeholder="Endereço, coordenadas ou link do Google Maps" style={inputSt} />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr 1fr', gap: 10 }}>
            <TecnicoResponsavelPicker
              nome={form.tecnicoResponsavel}
              usuarioId={form.tecnicoResponsavelId}
              onChange={v => setForm(f => ({ ...f, tecnicoResponsavel: v.nome, tecnicoResponsavelId: v.usuarioId }))}
              labelStyle={labelSt}
              inputStyle={inputSt}
            />
            <div>
              <label style={labelSt}>Previsão início</label>
              <input type="date" value={form.dataPrevistaInicio} onChange={e => setForm(f => ({ ...f, dataPrevistaInicio: e.target.value }))} style={inputSt} />
            </div>
            <div>
              <label style={labelSt}>Previsão fim</label>
              <input type="date" value={form.dataPrevistaFim} onChange={e => setForm(f => ({ ...f, dataPrevistaFim: e.target.value }))} style={inputSt} />
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
          <button onClick={onClose} style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid #1E3050', background: 'transparent', color: '#7488A8', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>Cancelar</button>
          <button onClick={salvar} disabled={criarMut.isLoading}
            style={{ padding: '8px 20px', borderRadius: 8, border: 'none', background: '#F5A623', color: '#0C1421', cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit' }}>
            {criarMut.isLoading ? 'Criando...' : '✓ Criar OS'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Modal Contratos Históricos ──────────────────────────────────────────────

const LINHA_VAZIA = () => ({
  clienteNome: '', valorContrato: '', descricao: '', dataInicio: '',
  dataConclusao: '', status: 'concluida' as const, tecnicoResponsavel: '',
  numeroContratoExterno: '', observacoes: '',
})

function ModalHistorico({ onClose, onSucesso }: { onClose: () => void; onSucesso: () => void }) {
  const isMobile = useIsMobile()
  const [aba, setAba] = useState<'individual' | 'lote'>('individual')
  const [enviando, setEnviando] = useState(false)
  const [resultado, setResultado] = useState<any>(null)
  const [erro, setErro] = useState('')

  // ── Individual ──
  const [form, setForm] = useState({
    clienteNome: '', valorContrato: '', descricao: '', dataInicio: '',
    dataConclusao: '', status: 'em_execucao' as 'aberta' | 'em_execucao' | 'concluida',
    tecnicoResponsavel: '', numeroContratoExterno: '', observacoes: '',
  })

  // ── Lote ──
  const [linhas, setLinhas] = useState([LINHA_VAZIA(), LINHA_VAZIA(), LINHA_VAZIA()])
  const fileRef = useRef<HTMLInputElement>(null)

  const utils = (trpc as any).useUtils()
  const criarHistorico      = (trpc as any).os.criarHistorico.useMutation()
  const importarLote        = (trpc as any).os.importarLoteHistorico.useMutation()

  const fmtValor = (v: string) => v.replace(/[^\d,\.]/g, '').replace(',', '.')
  const parseValor = (v: string) => parseFloat(fmtValor(v)) || 0

  const inputStyle = {
    padding: '7px 10px', borderRadius: 7, border: '1px solid #1E3050',
    background: '#0C1828', color: '#C8D8EC', fontSize: 12, fontFamily: 'inherit',
    outline: 'none', width: '100%', boxSizing: 'border-box' as const,
  }
  const labelStyle = { fontSize: 11, color: '#7488A8', fontWeight: 700, display: 'block' as const, marginBottom: 3 }

  const setLinha = (i: number, field: string, val: string) =>
    setLinhas(prev => prev.map((l, idx) => idx === i ? { ...l, [field]: val } : l))

  const adicionarLinhas = (n = 5) =>
    setLinhas(prev => [...prev, ...Array.from({ length: n }, LINHA_VAZIA)])

  const removerLinha = (i: number) =>
    setLinhas(prev => prev.filter((_, idx) => idx !== i))

  const enviarIndividual = async () => {
    setErro(''); setResultado(null)
    if (!form.clienteNome.trim()) { setErro('Informe o nome do cliente'); return }
    if (!form.dataInicio)         { setErro('Informe a data de início'); return }
    if (!parseValor(form.valorContrato)) { setErro('Informe o valor do contrato'); return }
    setEnviando(true)
    try {
      const res = await criarHistorico.mutateAsync({
        clienteNome:           form.clienteNome.trim(),
        valorContrato:         parseValor(form.valorContrato),
        descricao:             form.descricao || undefined,
        dataInicio:            form.dataInicio,
        dataConclusao:         form.dataConclusao || undefined,
        status:                form.status,
        tecnicoResponsavel:    form.tecnicoResponsavel || undefined,
        numeroContratoExterno: form.numeroContratoExterno || undefined,
        observacoes:           form.observacoes || undefined,
      })
      setResultado({ tipo: 'individual', numero: res.numero })
      utils.os.list.invalidate()
    } catch (e: any) { setErro(e.message) }
    finally { setEnviando(false) }
  }

  const enviarLote = async () => {
    setErro(''); setResultado(null)
    const validas = linhas.filter(l => l.clienteNome.trim() && l.dataInicio && parseValor(l.valorContrato) > 0)
    if (!validas.length) { setErro('Preencha ao menos uma linha completa (cliente, data e valor)'); return }
    setEnviando(true)
    try {
      const res = await importarLote.mutateAsync({
        contratos: validas.map(l => ({
          clienteNome:           l.clienteNome.trim(),
          valorContrato:         parseValor(l.valorContrato),
          descricao:             l.descricao || undefined,
          dataInicio:            l.dataInicio,
          dataConclusao:         l.dataConclusao || undefined,
          status:                l.status,
          tecnicoResponsavel:    l.tecnicoResponsavel || undefined,
          numeroContratoExterno: l.numeroContratoExterno || undefined,
          observacoes:           l.observacoes || undefined,
        })),
      })
      setResultado({ tipo: 'lote', ...res })
      utils.os.list.invalidate()
    } catch (e: any) { setErro(e.message) }
    finally { setEnviando(false) }
  }

  const S = { // estilos reutilizados
    overlay: { position: 'fixed' as const, inset: 0, background: '#000000CC', zIndex: 3000, display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', padding: isMobile ? 0 : 24 },
    box:     { background: '#0F1A29', border: '1px solid #1E3050', borderRadius: isMobile ? '16px 16px 0 0' : 14, width: '100%', maxWidth: isMobile ? '100%' : 860, maxHeight: isMobile ? '92vh' : '90vh', display: 'flex', flexDirection: 'column' as const, overflow: 'hidden' },
    header:  { padding: isMobile ? '16px 18px' : '18px 24px', borderBottom: '1px solid #1E3050', display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
    body:    { padding: isMobile ? '16px 14px' : '20px 24px', overflowY: 'auto' as const, flex: 1 },
    footer:  { padding: isMobile ? '12px 14px' : '14px 24px', borderTop: '1px solid #1E3050', display: 'flex', justifyContent: 'flex-end', gap: 8 },
  }

  return (
    <div style={S.overlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={S.box}>
        {/* Header */}
        <div style={S.header}>
          <div>
            <h2 style={{ color: '#C8D8EC', fontSize: 15, fontWeight: 800, margin: 0 }}>📦 Registrar Contratos Históricos</h2>
            <p style={{ color: '#7488A8', fontSize: 11, margin: '2px 0 0' }}>Contratos firmados antes da plataforma — serão geradas OS automaticamente</p>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#7488A8', fontSize: 18, cursor: 'pointer' }}>✕</button>
        </div>

        {/* Abas */}
        <div style={{ display: 'flex', borderBottom: '1px solid #1E3050', padding: '0 24px' }}>
          {([['individual', '📝 Cadastro Individual'], ['lote', '📋 Importação em Lote']] as const).map(([id, label]) => (
            <button key={id} onClick={() => { setAba(id); setErro(''); setResultado(null) }}
              style={{ padding: '10px 16px', border: 'none', borderBottom: `2px solid ${aba === id ? '#F5A623' : 'transparent'}`, background: 'none', color: aba === id ? '#F5A623' : '#7488A8', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
              {label}
            </button>
          ))}
        </div>

        <div style={S.body}>
          {/* ── Resultado ── */}
          {resultado && (
            <div style={{ background: '#3EBB7A18', border: '1px solid #3EBB7A40', borderRadius: 10, padding: '14px 18px', marginBottom: 16 }}>
              {resultado.tipo === 'individual' ? (
                <div style={{ color: '#3EBB7A', fontSize: 13, fontWeight: 700 }}>
                  ✅ OS <span style={{ fontFamily: 'monospace' }}>{resultado.numero}</span> criada com sucesso!
                  <button onClick={onSucesso} style={{ marginLeft: 12, padding: '4px 12px', borderRadius: 6, background: '#3EBB7A', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit' }}>Ver na lista</button>
                </div>
              ) : (
                <div>
                  <div style={{ color: '#3EBB7A', fontSize: 13, fontWeight: 700 }}>✅ {resultado.importados} contrato(s) importado(s) com sucesso!</div>
                  {resultado.erros > 0 && <div style={{ color: '#F5A623', fontSize: 12, marginTop: 4 }}>⚠️ {resultado.erros} linha(s) com erro</div>}
                  {resultado.resultados?.filter((r: any) => !r.ok).map((r: any) => (
                    <div key={r.linha} style={{ color: '#F85149', fontSize: 11, marginTop: 2 }}>Linha {r.linha}: {r.erro}</div>
                  ))}
                  <button onClick={onSucesso} style={{ marginTop: 8, padding: '4px 12px', borderRadius: 6, background: '#3EBB7A', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit' }}>Ver na lista</button>
                </div>
              )}
            </div>
          )}

          {erro && (
            <div style={{ background: '#F8514912', border: '1px solid #F8514940', borderRadius: 8, padding: '10px 14px', marginBottom: 14, color: '#F85149', fontSize: 12 }}>{erro}</div>
          )}

          {/* ── ABA: Individual ── */}
          {aba === 'individual' && (
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 14 }}>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={labelStyle}>Cliente *</label>
                <input style={inputStyle} placeholder="Nome do cliente" value={form.clienteNome} onChange={e => setForm(f => ({ ...f, clienteNome: e.target.value }))} />
              </div>
              <div>
                <label style={labelStyle}>Valor do Contrato (R$) *</label>
                <input style={inputStyle} placeholder="Ex: 25000" value={form.valorContrato} onChange={e => setForm(f => ({ ...f, valorContrato: e.target.value }))} />
              </div>
              <div>
                <label style={labelStyle}>Nº Contrato Externo</label>
                <input style={inputStyle} placeholder="Ex: CT-2024-001" value={form.numeroContratoExterno} onChange={e => setForm(f => ({ ...f, numeroContratoExterno: e.target.value }))} />
              </div>
              <div>
                <label style={labelStyle}>Data de Início *</label>
                <input type="date" style={inputStyle} value={form.dataInicio} onChange={e => setForm(f => ({ ...f, dataInicio: e.target.value }))} />
              </div>
              <div>
                <label style={labelStyle}>Data de Conclusão</label>
                <input type="date" style={inputStyle} value={form.dataConclusao} onChange={e => setForm(f => ({ ...f, dataConclusao: e.target.value }))} />
              </div>
              <div>
                <label style={labelStyle}>Status Atual *</label>
                <select style={inputStyle} value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value as any }))}>
                  <option value="em_execucao">🔧 Em Execução</option>
                  <option value="concluida">✅ Concluído</option>
                  <option value="aberta">📋 Aberto (aguardando início)</option>
                </select>
              </div>
              <div>
                <label style={labelStyle}>Técnico Responsável</label>
                <input style={inputStyle} placeholder="Nome do técnico" value={form.tecnicoResponsavel} onChange={e => setForm(f => ({ ...f, tecnicoResponsavel: e.target.value }))} />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={labelStyle}>Descrição do Serviço</label>
                <textarea style={{ ...inputStyle, height: 70, resize: 'vertical' }} placeholder="Ex: Instalação de sistema fotovoltaico 8,25 kWp" value={form.descricao} onChange={e => setForm(f => ({ ...f, descricao: e.target.value }))} />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={labelStyle}>Observações</label>
                <textarea style={{ ...inputStyle, height: 55, resize: 'vertical' }} placeholder="Informações adicionais, pendências, garantias..." value={form.observacoes} onChange={e => setForm(f => ({ ...f, observacoes: e.target.value }))} />
              </div>
            </div>
          )}

          {/* ── ABA: Lote ── */}
          {aba === 'lote' && (
            <div>
              <div style={{ background: '#58A6FF10', border: '1px solid #58A6FF30', borderRadius: 8, padding: '10px 14px', marginBottom: 14, fontSize: 11, color: '#58A6FF' }}>
                💡 Preencha uma linha por contrato. Campos obrigatórios: <strong>Cliente</strong>, <strong>Data Início</strong> e <strong>Valor</strong>. Linhas em branco são ignoradas.
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #1E3050' }}>
                      {['#', 'Cliente *', 'Nº Contrato', 'Valor R$ *', 'Data Início *', 'Data Conclusão', 'Status', 'Técnico', ''].map(h => (
                        <th key={h} style={{ padding: '6px 8px', textAlign: 'left', color: '#7488A8', fontWeight: 700, whiteSpace: 'nowrap', fontSize: 10 }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {linhas.map((l, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid #1E305030' }}>
                        <td style={{ padding: '4px 8px', color: '#7488A8', fontSize: 10 }}>{i + 1}</td>
                        <td style={{ padding: '3px 4px' }}><input style={{ ...inputStyle, minWidth: 150 }} placeholder="Nome" value={l.clienteNome} onChange={e => setLinha(i, 'clienteNome', e.target.value)} /></td>
                        <td style={{ padding: '3px 4px' }}><input style={{ ...inputStyle, minWidth: 100 }} placeholder="CT-0001" value={l.numeroContratoExterno} onChange={e => setLinha(i, 'numeroContratoExterno', e.target.value)} /></td>
                        <td style={{ padding: '3px 4px' }}><input style={{ ...inputStyle, minWidth: 90 }} placeholder="25000" value={l.valorContrato} onChange={e => setLinha(i, 'valorContrato', e.target.value)} /></td>
                        <td style={{ padding: '3px 4px' }}><input type="date" style={{ ...inputStyle, minWidth: 130 }} value={l.dataInicio} onChange={e => setLinha(i, 'dataInicio', e.target.value)} /></td>
                        <td style={{ padding: '3px 4px' }}><input type="date" style={{ ...inputStyle, minWidth: 130 }} value={l.dataConclusao} onChange={e => setLinha(i, 'dataConclusao', e.target.value)} /></td>
                        <td style={{ padding: '3px 4px' }}>
                          <select style={{ ...inputStyle, minWidth: 110 }} value={l.status} onChange={e => setLinha(i, 'status', e.target.value)}>
                            <option value="em_execucao">Em Execução</option>
                            <option value="concluida">Concluído</option>
                            <option value="aberta">Aberto</option>
                          </select>
                        </td>
                        <td style={{ padding: '3px 4px' }}><input style={{ ...inputStyle, minWidth: 110 }} placeholder="Técnico" value={l.tecnicoResponsavel} onChange={e => setLinha(i, 'tecnicoResponsavel', e.target.value)} /></td>
                        <td style={{ padding: '3px 4px' }}>
                          <button onClick={() => removerLinha(i)} style={{ background: 'none', border: 'none', color: '#F85149', cursor: 'pointer', fontSize: 14, padding: '2px 6px' }}>✕</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button onClick={() => adicionarLinhas(5)} style={{ padding: '6px 14px', borderRadius: 7, border: '1px solid #1E3050', background: 'transparent', color: '#9FB0C9', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit' }}>
                  + 5 linhas
                </button>
                <button onClick={() => adicionarLinhas(10)} style={{ padding: '6px 14px', borderRadius: 7, border: '1px solid #1E3050', background: 'transparent', color: '#9FB0C9', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit' }}>
                  + 10 linhas
                </button>
                <span style={{ fontSize: 11, color: '#7488A8', alignSelf: 'center', marginLeft: 4 }}>
                  {linhas.filter(l => l.clienteNome.trim() && l.dataInicio && parseValor(l.valorContrato) > 0).length} linha(s) válida(s)
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={S.footer}>
          <button onClick={onClose} style={{ padding: '8px 18px', borderRadius: 8, border: '1px solid #1E3050', background: 'transparent', color: '#9FB0C9', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
            Fechar
          </button>
          <button
            onClick={aba === 'individual' ? enviarIndividual : enviarLote}
            disabled={enviando}
            style={{ padding: '8px 20px', borderRadius: 8, border: 'none', background: enviando ? '#F5A62360' : '#F5A623', color: '#0C1421', cursor: enviando ? 'default' : 'pointer', fontSize: 12, fontWeight: 800, fontFamily: 'inherit' }}
          >
            {enviando ? '⏳ Processando...' : aba === 'individual' ? '✅ Registrar Contrato' : '📦 Importar Lote'}
          </button>
        </div>
        <input ref={fileRef} type="file" style={{ display: 'none' }} />
      </div>
    </div>
  )
}

// ─── Modal de Etiquetas ──────────────────────────────────────────────────────

function ModalEtiquetasOS({ os, onClose }: { os: any; onClose: () => void }) {
  const isMobile = useIsMobile()
  const [aba, setAba] = useState<'aplicar' | 'gerenciar'>('aplicar')
  const [novoNome, setNovoNome] = useState('')
  const [novaCor, setNovaCor] = useState(CORES_ETIQUETA[0])
  const [editandoId, setEditandoId] = useState<number | null>(null)
  const [editNome, setEditNome] = useState('')
  const [editCor, setEditCor] = useState('')

  const utils = (trpc as any).useUtils()
  const { data: etiquetas = [] } = (trpc as any).os.etiqueta.list.useQuery()
  const criar       = (trpc as any).os.etiqueta.criar.useMutation({ onSuccess: () => utils.os.etiqueta.list.invalidate() })
  const atualizar   = (trpc as any).os.etiqueta.atualizar.useMutation({ onSuccess: () => utils.os.etiqueta.list.invalidate() })
  const excluir     = (trpc as any).os.etiqueta.excluir.useMutation({ onSuccess: () => { utils.os.etiqueta.list.invalidate(); utils.os.list.invalidate() } })
  const vincular    = (trpc as any).os.etiqueta.vincular.useMutation({ onSuccess: () => utils.os.list.invalidate() })
  const desvincular = (trpc as any).os.etiqueta.desvincular.useMutation({ onSuccess: () => utils.os.list.invalidate() })

  const idsAtuais: number[] = (os.etiquetas ?? []).map((e: any) => e.id)

  const toggleEtiqueta = (etId: number) => {
    if (idsAtuais.includes(etId)) desvincular.mutate({ ordemServicoId: os.id, etiquetaId: etId })
    else vincular.mutate({ ordemServicoId: os.id, etiquetaId: etId })
  }

  const criarEtiqueta = () => {
    if (!novoNome.trim()) return
    criar.mutate({ nome: novoNome.trim(), cor: novaCor })
    setNovoNome('')
  }

  const salvarEdicao = () => {
    if (editandoId == null) return
    atualizar.mutate({ id: editandoId, nome: editNome.trim(), cor: editCor })
    setEditandoId(null)
  }

  const inputStyle = {
    padding: '7px 10px', borderRadius: 7, border: '1px solid #1E3050',
    background: '#0C1828', color: '#C8D8EC', fontSize: 12, fontFamily: 'inherit',
    outline: 'none', width: '100%', boxSizing: 'border-box' as const,
  }

  const ColorPicker = ({ value, onChange }: { value: string; onChange: (c: string) => void }) => (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {CORES_ETIQUETA.map(c => (
        <button key={c} onClick={() => onChange(c)} type="button"
          style={{ width: 22, height: 22, borderRadius: 6, background: c, border: value === c ? '2px solid #fff' : '2px solid transparent', cursor: 'pointer', boxShadow: value === c ? '0 0 0 1px #1E3050' : 'none' }} />
      ))}
      <input type="color" value={value} onChange={e => onChange(e.target.value)}
        style={{ width: 22, height: 22, borderRadius: 6, border: '1px solid #1E3050', padding: 0, cursor: 'pointer', background: 'transparent' }} />
    </div>
  )

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#000000CC', zIndex: 3000, display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', padding: isMobile ? 0 : 24 }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{ background: '#0F1A29', border: '1px solid #1E3050', borderRadius: isMobile ? '16px 16px 0 0' : 14, width: '100%', maxWidth: isMobile ? '100%' : 420, maxHeight: isMobile ? '85vh' : '80vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: isMobile ? '14px 16px' : '16px 20px', borderBottom: '1px solid #1E3050', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ color: '#C8D8EC', fontSize: 14, fontWeight: 800, margin: 0 }}>🏷️ Etiquetas — {os.numero}</h2>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#7488A8', fontSize: 18, cursor: 'pointer' }}>✕</button>
        </div>

        <div style={{ display: 'flex', borderBottom: '1px solid #1E3050', padding: '0 20px' }}>
          {([['aplicar', 'Aplicar'], ['gerenciar', 'Gerenciar']] as const).map(([id, label]) => (
            <button key={id} onClick={() => setAba(id)}
              style={{ padding: '9px 14px', border: 'none', borderBottom: `2px solid ${aba === id ? '#F5A623' : 'transparent'}`, background: 'none', color: aba === id ? '#F5A623' : '#7488A8', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
              {label}
            </button>
          ))}
        </div>

        <div style={{ padding: isMobile ? '14px 16px' : '16px 20px', overflowY: 'auto', flex: 1 }}>
          {aba === 'aplicar' && (
            <div>
              {etiquetas.length === 0 && (
                <div style={{ color: '#7488A8', fontSize: 12, textAlign: 'center', padding: '20px 0' }}>Nenhuma etiqueta criada. Vá em "Gerenciar" para criar uma.</div>
              )}
              {etiquetas.map((et: any) => {
                const ativa = idsAtuais.includes(et.id)
                return (
                  <label key={et.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 4px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={ativa} onChange={() => toggleEtiqueta(et.id)} />
                    <span style={{ flex: 1, padding: '5px 10px', borderRadius: 6, background: et.cor + '30', color: et.cor, fontSize: 12, fontWeight: 700, border: `1px solid ${et.cor}60` }}>{et.nome}</span>
                  </label>
                )
              })}
            </div>
          )}

          {aba === 'gerenciar' && (
            <div>
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 11, color: '#7488A8', fontWeight: 700, marginBottom: 6 }}>Nova etiqueta</div>
                <input style={{ ...inputStyle, marginBottom: 8 }} placeholder="Nome da etiqueta" value={novoNome} onChange={e => setNovoNome(e.target.value)} />
                <div style={{ marginBottom: 8 }}><ColorPicker value={novaCor} onChange={setNovaCor} /></div>
                <button onClick={criarEtiqueta} disabled={!novoNome.trim()}
                  style={{ padding: '6px 14px', borderRadius: 7, border: 'none', background: novoNome.trim() ? '#F5A623' : '#F5A62360', color: '#0C1421', cursor: novoNome.trim() ? 'pointer' : 'default', fontSize: 11, fontWeight: 800, fontFamily: 'inherit' }}>
                  + Criar etiqueta
                </button>
              </div>

              <div style={{ borderTop: '1px solid #1E3050', paddingTop: 12 }}>
                {etiquetas.map((et: any) => (
                  <div key={et.id} style={{ marginBottom: 10 }}>
                    {editandoId === et.id ? (
                      <div style={{ background: '#0C1828', border: '1px solid #1E3050', borderRadius: 8, padding: 10 }}>
                        <input style={{ ...inputStyle, marginBottom: 8 }} value={editNome} onChange={e => setEditNome(e.target.value)} />
                        <div style={{ marginBottom: 8 }}><ColorPicker value={editCor} onChange={setEditCor} /></div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button onClick={salvarEdicao} style={{ padding: '5px 12px', borderRadius: 6, border: 'none', background: '#3EBB7A', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 700, fontFamily: 'inherit' }}>Salvar</button>
                          <button onClick={() => setEditandoId(null)} style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid #1E3050', background: 'transparent', color: '#9FB0C9', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit' }}>Cancelar</button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ flex: 1, padding: '5px 10px', borderRadius: 6, background: et.cor + '30', color: et.cor, fontSize: 12, fontWeight: 700, border: `1px solid ${et.cor}60` }}>{et.nome}</span>
                        <button onClick={() => { setEditandoId(et.id); setEditNome(et.nome); setEditCor(et.cor) }} style={{ background: 'none', border: 'none', color: '#7488A8', cursor: 'pointer', fontSize: 13 }}>✏️</button>
                        <button onClick={() => excluir.mutate({ id: et.id })} style={{ background: 'none', border: 'none', color: '#F85149', cursor: 'pointer', fontSize: 13 }}>🗑️</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function EtiquetaChips({ etiquetas }: { etiquetas: { id: number; nome: string; cor: string }[] }) {
  if (!etiquetas?.length) return null
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
      {etiquetas.map(et => (
        <span key={et.id} style={{ fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 5, background: et.cor + '30', color: et.cor, border: `1px solid ${et.cor}60` }}>{et.nome}</span>
      ))}
    </div>
  )
}

function OSCard({ os, onClick, onAbrirEtiquetas, dragHandleProps, isDragging }: {
  os: any
  onClick: () => void
  onAbrirEtiquetas?: () => void
  dragHandleProps?: any
  isDragging?: boolean
}) {
  const status = STATUS_OS.find(s => s.id === os.status) ?? STATUS_OS[0]
  const isHistorico = os.origem === 'historico'
  const isAvulsa    = os.origem === 'avulsa'
  return (
    <div
      {...dragHandleProps}
      onClick={onClick}
      style={{
        background: '#111D2E', border: '1px solid #1E3050', borderRadius: 10,
        padding: '12px 14px', cursor: dragHandleProps ? 'grab' : 'pointer', marginBottom: 8,
        borderLeft: `3px solid ${status.color}`,
        transition: 'all 0.15s',
        opacity: isDragging ? 0.4 : 1,
      }}
      onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.borderColor = status.color; (e.currentTarget as HTMLDivElement).style.background = '#131F30' }}
      onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.borderColor = '#1E3050'; (e.currentTarget as HTMLDivElement).style.borderLeftColor = status.color; (e.currentTarget as HTMLDivElement).style.background = '#111D2E' }}
    >
      <EtiquetaChips etiquetas={os.etiquetas ?? []} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span style={{ fontSize: 11, fontFamily: 'monospace', color: status.color, fontWeight: 700 }}>{os.numero}</span>
          {isHistorico && (
            <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 10, background: '#9FB0C920', color: '#9FB0C9', border: '1px solid #9FB0C940' }}>HIST</span>
          )}
          {isAvulsa && (
            <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 10, background: '#A371F720', color: '#A371F7', border: '1px solid #A371F740' }}>AVULSA</span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {os.totalAgendamentos > 0 && (
            <span style={{ fontSize: 10, color: '#58A6FF' }}>📅 {os.totalAgendamentos}</span>
          )}
          {onAbrirEtiquetas && (
            <button onClick={e => { e.stopPropagation(); onAbrirEtiquetas() }}
              style={{ background: 'none', border: 'none', color: '#7488A8', cursor: 'pointer', fontSize: 12, padding: 0 }}
              title="Gerenciar etiquetas">🏷️</button>
          )}
        </div>
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, color: '#C8D8EC', marginBottom: 4, lineHeight: 1.3 }}>
        {os.clienteNome ?? '—'}
      </div>
      {(servicoDaOS(os) || contratoDaOS(os)) && (
        <div style={{ fontSize: 11, color: '#9FB0C9', marginBottom: 6, lineHeight: 1.35 }} title={[contratoDaOS(os), servicoDaOS(os)].filter(Boolean).join(' · ')}>
          {contratoDaOS(os) && (
            <span style={{ fontFamily: 'monospace', fontSize: 10, color: '#58A6FF', marginRight: 6 }}>📄 {contratoDaOS(os)}</span>
          )}
          {servicoDaOS(os)}
        </div>
      )}
      {os.resumoServico && (
        <div style={{
          fontSize: 11, color: '#9FB0C9', marginBottom: 6, lineHeight: 1.4,
          background: '#F5A62310', border: '1px solid #F5A62325', borderRadius: 6,
          padding: '5px 8px',
          display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' as const,
          overflow: 'hidden',
        }} title={os.resumoServico}>
          🛠 {os.resumoServico}
        </div>
      )}
      {os.localizacao && (
        <a
          href={/^https?:\/\//i.test(os.localizacao) ? os.localizacao : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(os.localizacao)}`}
          target="_blank"
          rel="noreferrer"
          onClick={e => e.stopPropagation()}
          style={{ display: 'inline-block', fontSize: 10, color: '#3EBB7A', textDecoration: 'none', marginBottom: 6 }}
          title={os.localizacao}
        >
          📍 Abrir rota no Maps
        </a>
      )}
      {(os.totalMarcos ?? 0) > 0 && (
        <ProgressBar feitos={os.marcosFeitos ?? 0} total={os.totalMarcos ?? 0} />
      )}
      {(os.dataPrevistaFim || os.tecnicoResponsavel) && (
        <div style={{ display: 'flex', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
          {os.tecnicoResponsavel && (
            <span style={{ fontSize: 10, color: '#7488A8' }}>👤 {os.tecnicoResponsavel}</span>
          )}
          {os.dataPrevistaFim && (
            <span style={{ fontSize: 10, color: '#7488A8' }}>🗓 {formatDate(String(os.dataPrevistaFim).slice(0, 10))}</span>
          )}
        </div>
      )}
    </div>
  )
}

function DraggableOSCard({ os, onClick, onAbrirEtiquetas }: { os: any; onClick: () => void; onAbrirEtiquetas: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: String(os.id), data: { os } })
  return (
    <div ref={setNodeRef}>
      <OSCard os={os} onClick={onClick} onAbrirEtiquetas={onAbrirEtiquetas} dragHandleProps={{ ...attributes, ...listeners }} isDragging={isDragging} />
    </div>
  )
}

function DroppableColuna({ id, children }: { id: string; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <div ref={setNodeRef} style={{ minHeight: 60, background: isOver ? '#F5A62310' : 'transparent', borderRadius: 10, transition: 'background 0.15s' }}>
      {children}
    </div>
  )
}

export function OrdensServicoPage() {
  const navigate  = useNavigate()
  const isMobile  = useIsMobile()
  const [busca, setBusca] = useState('')
  const [view, setView]   = useState<'kanban' | 'lista'>(isMobile ? 'lista' : 'kanban')
  const [mostrarHistCanceladas, setMostrarHistCanceladas] = useState(false)
  const [kanbanCol, setKanbanCol] = useState(0) // coluna ativa no kanban mobile
  const [showModalHistorico, setShowModalHistorico] = useState(false)
  const [showModalNovaOS, setShowModalNovaOS] = useState(false)
  const [osEtiquetas, setOsEtiquetas] = useState<any | null>(null) // OS aberta no modal de etiquetas
  const [draggingOs, setDraggingOs] = useState<any | null>(null)
  // Lista do celular agrupada por status, na mesma ordem das colunas do Kanban
  // do computador. Concluídas/canceladas começam recolhidas — é o que mais
  // atrapalhava achar a OS do dia. Preferência lembrada por aparelho.
  const [gruposAbertos, setGruposAbertos] = useState<Record<string, boolean>>(() => {
    const padrao = { aberta: true, em_execucao: true, pendencia: true, concluida: false, cancelada: false }
    try { return { ...padrao, ...JSON.parse(localStorage.getItem('os_grupos_abertos') || '{}') } } catch { return padrao }
  })
  const irParaGrupo = (id: string) => {
    alternarGrupo(id, true)
    // Rola o contêiner da lista (não a página) até o cabeçalho do grupo —
    // a lista é position: relative, então offsetTop já é relativo a ela.
    setTimeout(() => {
      const lista = document.getElementById('lista-os-mobile')
      const grupo = document.getElementById(`grupo-os-${id}`)
      if (lista && grupo) lista.scrollTo({ top: grupo.offsetTop, behavior: 'smooth' })
    }, 50)
  }
  const alternarGrupo = (id: string, abrir?: boolean) => setGruposAbertos(g => {
    const novo = { ...g, [id]: abrir ?? !g[id] }
    try { localStorage.setItem('os_grupos_abertos', JSON.stringify(novo)) } catch { /* sem storage: só não lembra */ }
    return novo
  })

  const utils = (trpc as any).useUtils()
  const { data, isLoading } = (trpc as any).os.list.useQuery(
    { porPagina: 200 },
    { staleTime: 0 },
  )
  // Badge de manutenções vencidas/vencendo (próximos 15 dias)
  const { data: manutCount } = (trpc as any).os.manutencao.count.useQuery(undefined, { staleTime: 60_000 })
  const totalManut = Number(manutCount?.total ?? 0)
  const updateStatus = (trpc as any).os.updateStatus.useMutation({ onSuccess: () => utils.os.list.invalidate() })
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  const lista: any[] = data?.data ?? []

  const handleDragStart = (e: DragStartEvent) => setDraggingOs(e.active.data.current?.os ?? null)
  const handleDragEnd = (e: DragEndEvent) => {
    setDraggingOs(null)
    const novoStatus = e.over?.id as string | undefined
    const os = e.active.data.current?.os
    if (!novoStatus || !os || os.status === novoStatus) return
    updateStatus.mutate({ id: os.id, status: novoStatus })
  }

  // OS históricas canceladas poluem o Kanban — ocultas por padrão (toggle abaixo)
  const histCanceladas = lista.filter((o: any) => o.origem === 'historico' && o.status === 'cancelada').length

  const filtradas = lista.filter((o: any) =>
    (mostrarHistCanceladas || !(o.origem === 'historico' && o.status === 'cancelada'))
    && (!busca || textoBuscaOS(o).includes(busca.toLowerCase()))
  )

  const colunas = STATUS_OS.map(s => ({
    ...s,
    itens: filtradas.filter((o: any) => o.status === s.id),
  }))

  const total = filtradas.length
  const resumo = STATUS_OS.map(s => ({
    ...s,
    count: filtradas.filter((o: any) => o.status === s.id).length,
  }))

  if (isLoading) return (
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 300 }}>
      <Spinner />
    </div>
  )

  return (
    <div style={{ padding: isMobile ? '16px 14px' : '24px 28px', height: '100%', display: 'flex', flexDirection: 'column' }}>

      {/* ── Header ── */}
      <div style={{ marginBottom: 16 }}>
        {/* Linha 1: título + ações principais */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: isMobile ? 10 : 0 }}>
          <div>
            <h1 style={{ color: '#E2EAF5', fontSize: isMobile ? 17 : 20, fontWeight: 800, margin: 0 }}>Operacional</h1>
            <p style={{ color: '#7488A8', fontSize: 11, margin: '2px 0 0' }}>
              {total} ordem{total !== 1 ? 's' : ''} de serviço
              {histCanceladas > 0 && (
                <button onClick={() => setMostrarHistCanceladas(v => !v)}
                  style={{ marginLeft: 10, padding: '1px 8px', borderRadius: 6, border: '1px solid #7488A840', background: mostrarHistCanceladas ? '#7488A825' : 'transparent', color: '#7488A8', cursor: 'pointer', fontSize: 10, fontWeight: 600, fontFamily: 'inherit' }}>
                  {mostrarHistCanceladas ? '− ocultar' : `+ ${histCanceladas} históricas canceladas`}
                </button>
              )}
            </p>
          </div>
          {/* Botões lado direito — desktop */}
          {!isMobile && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button onClick={() => setShowModalNovaOS(true)} style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#F5A623', color: '#0C1421', cursor: 'pointer', fontSize: 11, fontWeight: 700, fontFamily: 'inherit' }}>+ Nova OS</button>
              <button onClick={() => navigate('/manutencoes')} style={{ position: 'relative', padding: '7px 14px', borderRadius: 8, border: '1px solid #39C5CF40', background: '#39C5CF10', color: '#39C5CF', cursor: 'pointer', fontSize: 11, fontWeight: 700, fontFamily: 'inherit' }}>
                🔁 Manutenções
                {totalManut > 0 && (
                  <span style={{ position: 'absolute', top: -6, right: -6, minWidth: 16, height: 16, borderRadius: 8, background: '#F85149', color: '#fff', fontSize: 9, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>{totalManut}</span>
                )}
              </button>
              <button onClick={() => setShowModalHistorico(true)} style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #9FB0C940', background: '#9FB0C910', color: '#9FB0C9', cursor: 'pointer', fontSize: 11, fontWeight: 700, fontFamily: 'inherit' }}>📦 Contratos Históricos</button>
              <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar OS, cliente..."
                style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #1E3050', background: '#0C1828', color: '#C8D8EC', fontSize: 13, outline: 'none', width: 220, fontFamily: 'inherit' }} />
              <div style={{ display: 'flex', border: '1px solid #1E3050', borderRadius: 8, overflow: 'hidden' }}>
                {[{ id: 'kanban', label: '⊞ Kanban' }, { id: 'lista', label: '☰ Lista' }].map(v => (
                  <button key={v.id} onClick={() => setView(v.id as any)}
                    style={{ padding: '6px 12px', border: 'none', cursor: 'pointer', background: view === v.id ? '#F5A623' : 'transparent', color: view === v.id ? '#0C1421' : '#7488A8', fontSize: 11, fontWeight: 700, fontFamily: 'inherit' }}
                  >{v.label}</button>
                ))}
              </div>
            </div>
          )}
          {/* Mobile: só o botão histórico como ícone */}
          {isMobile && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button onClick={() => setShowModalNovaOS(true)} style={{ padding: '8px 12px', borderRadius: 8, border: 'none', background: '#F5A623', color: '#0C1421', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>+ OS</button>
              <button onClick={() => navigate('/manutencoes')} style={{ position: 'relative', padding: '8px 12px', borderRadius: 8, border: '1px solid #39C5CF40', background: '#39C5CF10', color: '#39C5CF', cursor: 'pointer', fontSize: 16, fontFamily: 'inherit' }}>
                🔁
                {totalManut > 0 && (
                  <span style={{ position: 'absolute', top: -5, right: -5, minWidth: 15, height: 15, borderRadius: 8, background: '#F85149', color: '#fff', fontSize: 9, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px' }}>{totalManut}</span>
                )}
              </button>
              <button onClick={() => setShowModalHistorico(true)} style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #9FB0C940', background: '#9FB0C910', color: '#9FB0C9', cursor: 'pointer', fontSize: 16, fontFamily: 'inherit' }}>📦</button>
            </div>
          )}
        </div>

        {/* Linha 2 mobile: busca + toggle */}
        {isMobile && (
          <div style={{ display: 'flex', gap: 8 }}>
            <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar OS ou cliente..."
              style={{ flex: 1, padding: '8px 12px', borderRadius: 8, border: '1px solid #1E3050', background: '#0C1828', color: '#C8D8EC', fontSize: 13, outline: 'none', fontFamily: 'inherit' }} />
            <div style={{ display: 'flex', border: '1px solid #1E3050', borderRadius: 8, overflow: 'hidden', flexShrink: 0 }}>
              {[{ id: 'kanban', label: '⊞' }, { id: 'lista', label: '☰' }].map(v => (
                <button key={v.id} onClick={() => setView(v.id as any)}
                  style={{ padding: '8px 12px', border: 'none', cursor: 'pointer', background: view === v.id ? '#F5A623' : 'transparent', color: view === v.id ? '#0C1421' : '#7488A8', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}
                >{v.label}</button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ── Resumo KPIs ── */}
      {/* No celular os cards viram uma faixa compacta de uma linha — em grade
          2x3 ocupavam metade da tela e sobrava pouco espaço para as OS. Na
          lista, tocar num card abre o grupo e rola até ele. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: isMobile ? 5 : 10, marginBottom: isMobile ? 12 : 20 }}>
        {resumo.map(s => (
          <div key={s.id}
            onClick={isMobile && view === 'lista' ? () => irParaGrupo(s.id) : undefined}
            style={{ background: '#111D2E', border: `1px solid ${s.color}30`, borderRadius: isMobile ? 8 : 10, padding: isMobile ? '5px 4px' : '10px 14px', borderTop: `2px solid ${s.color}`, cursor: isMobile && view === 'lista' ? 'pointer' : 'default', textAlign: isMobile ? 'center' : 'left', minWidth: 0 }}>
            <div style={{ fontSize: isMobile ? 9 : 11, color: '#7488A8', fontWeight: 700, marginBottom: isMobile ? 0 : 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{isMobile ? s.label.replace('Em Execução', 'Execução') : `${s.icon} ${s.label}`}</div>
            <div style={{ fontSize: isMobile ? 16 : 22, fontWeight: 800, color: s.color }}>{s.count}</div>
          </div>
        ))}
      </div>

      {/* ── KANBAN ── */}
      {view === 'kanban' && !isMobile && (
        <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 14, flex: 1, overflowY: 'auto', alignItems: 'flex-start' }}>
            {colunas.map(col => (
              <div key={col.id}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, padding: '8px 12px', borderRadius: 8, background: col.color + '12', border: `1px solid ${col.color}30` }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: col.color }}>{col.icon} {col.label}</span>
                  <span style={{ fontSize: 11, fontWeight: 800, color: col.color, background: col.color + '20', borderRadius: 12, padding: '1px 8px' }}>{col.itens.length}</span>
                </div>
                <DroppableColuna id={col.id}>
                  {col.itens.length === 0 ? (
                    <div style={{ border: `1px dashed ${col.color}30`, borderRadius: 10, padding: '20px', textAlign: 'center', color: '#2A3F55', fontSize: 12 }}>Nenhuma OS</div>
                  ) : (
                    col.itens.map((os: any) => (
                      <DraggableOSCard key={os.id} os={os} onClick={() => navigate(`/ordens-servico/${os.id}`)} onAbrirEtiquetas={() => setOsEtiquetas(os)} />
                    ))
                  )}
                </DroppableColuna>
              </div>
            ))}
          </div>
          <DragOverlay>
            {draggingOs ? <div style={{ width: 260 }}><OSCard os={draggingOs} onClick={() => {}} /></div> : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* ── KANBAN MOBILE — abas por coluna ── */}
      {view === 'kanban' && isMobile && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Seletor de colunas */}
          <div style={{ display: 'flex', gap: 6, marginBottom: 12, overflowX: 'auto', paddingBottom: 4 }}>
            {colunas.map((col, i) => (
              <button key={col.id} onClick={() => setKanbanCol(i)}
                style={{ padding: '6px 14px', borderRadius: 20, border: `1px solid ${col.color}${kanbanCol === i ? 'AA' : '30'}`, background: kanbanCol === i ? col.color + '20' : 'transparent', color: kanbanCol === i ? col.color : '#7488A8', fontSize: 11, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', flexShrink: 0 }}>
                {col.icon} {col.label} <span style={{ background: col.color + '30', borderRadius: 10, padding: '0 6px', marginLeft: 3 }}>{col.itens.length}</span>
              </button>
            ))}
          </div>
          {/* Cards da coluna ativa */}
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {colunas[kanbanCol]?.itens.length === 0 ? (
              <div style={{ border: `1px dashed ${colunas[kanbanCol].color}30`, borderRadius: 10, padding: '32px', textAlign: 'center', color: '#2A3F55', fontSize: 13 }}>Nenhuma OS nesta etapa</div>
            ) : (
              colunas[kanbanCol]?.itens.map((os: any) => <OSCard key={os.id} os={os} onClick={() => navigate(`/ordens-servico/${os.id}`)} onAbrirEtiquetas={() => setOsEtiquetas(os)} />)
            )}
          </div>
        </div>
      )}

      {/* ── LISTA desktop ── */}
      {view === 'lista' && !isMobile && (
        <div style={{ flex: 1, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #1E3050' }}>
                {['Número', 'Cliente', 'Serviço / Contrato', 'Técnico', 'Status', 'Progresso', 'Previsão'].map(h => (
                  <th key={h} style={{ padding: '8px 12px', textAlign: 'left', fontSize: 10, color: '#7488A8', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtradas.map((os: any) => {
                const status = STATUS_OS.find(s => s.id === os.status) ?? STATUS_OS[0]
                return (
                  <tr key={os.id} onClick={() => navigate(`/ordens-servico/${os.id}`)}
                    style={{ borderBottom: '1px solid #1E305050', cursor: 'pointer', transition: 'background 0.1s' }}
                    onMouseEnter={e => (e.currentTarget as HTMLTableRowElement).style.background = '#131F30'}
                    onMouseLeave={e => (e.currentTarget as HTMLTableRowElement).style.background = 'transparent'}>
                    <td style={{ padding: '10px 12px', fontFamily: 'monospace', fontSize: 12, color: status.color, fontWeight: 700 }}>{os.numero}</td>
                    <td style={{ padding: '10px 12px', fontSize: 13, color: '#C8D8EC' }}>{os.clienteNome ?? '—'}</td>
                    <td style={{ padding: '10px 12px', fontSize: 12, color: '#9FB0C9' }}>
                      <div>{servicoDaOS(os) ?? '—'}</div>
                      {contratoDaOS(os) && <div style={{ fontFamily: 'monospace', fontSize: 10, color: '#58A6FF' }}>{contratoDaOS(os)}</div>}
                    </td>
                    <td style={{ padding: '10px 12px', fontSize: 12, color: '#7488A8' }}>{os.tecnicoResponsavel ?? '—'}</td>
                    <td style={{ padding: '10px 12px' }}><span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 12, background: status.color + '18', color: status.color }}>{status.icon} {status.label}</span></td>
                    <td style={{ padding: '10px 12px', width: 120 }}><ProgressBar feitos={os.marcosFeitos ?? 0} total={os.totalMarcos ?? 0} /></td>
                    <td style={{ padding: '10px 12px', fontSize: 12, color: '#7488A8' }}>{os.dataPrevistaFim ? formatDate(String(os.dataPrevistaFim).slice(0, 10)) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ── LISTA mobile — grupos por status, mesma ordem do Kanban ── */}
      {view === 'lista' && isMobile && (
        <div id="lista-os-mobile" style={{ flex: 1, overflowY: 'auto', position: 'relative' }}>
          {filtradas.length === 0 ? (
            <div style={{ textAlign: 'center', color: '#7488A8', padding: 40, fontSize: 13 }}>Nenhuma OS encontrada</div>
          ) : (
            colunas.filter(col => col.itens.length > 0).map(col => {
              // Buscando, mostra tudo o que achou — senão a OS procurada podia
              // estar escondida num grupo recolhido.
              const aberto = !!busca || gruposAbertos[col.id]
              return (
                <div key={col.id} id={`grupo-os-${col.id}`} style={{ marginBottom: 12 }}>
                  <button onClick={() => alternarGrupo(col.id)}
                    style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: aberto ? 8 : 0, padding: '9px 12px', borderRadius: 8, background: col.color + '12', border: `1px solid ${col.color}30`, cursor: 'pointer', fontFamily: 'inherit' }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: col.color }}>{col.icon} {col.label}</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 11, fontWeight: 800, color: col.color, background: col.color + '20', borderRadius: 12, padding: '1px 8px' }}>{col.itens.length}</span>
                      <span style={{ fontSize: 11, color: col.color }}>{aberto ? '▾' : '▸'}</span>
                    </span>
                  </button>
                  {aberto && col.itens.map((os: any) => <OSCard key={os.id} os={os} onClick={() => navigate(`/ordens-servico/${os.id}`)} onAbrirEtiquetas={() => setOsEtiquetas(os)} />)}
                </div>
              )
            })
          )}
        </div>
      )}

      {/* ── Modal Histórico ── */}
      {showModalHistorico && (
        <ModalHistorico
          onClose={() => setShowModalHistorico(false)}
          onSucesso={() => setShowModalHistorico(false)}
        />
      )}

      {/* ── Modal Nova OS Avulsa ── */}
      {showModalNovaOS && (
        <ModalNovaOSAvulsa
          onClose={() => setShowModalNovaOS(false)}
          onSucesso={(id, numero) => {
            setShowModalNovaOS(false)
            utils.os.list.invalidate()
            if (window.confirm(`OS ${numero} criada com sucesso!\n\nDeseja abrir a Ordem de Serviço agora?`)) {
              navigate(`/ordens-servico/${id}`)
            }
          }}
        />
      )}

      {/* ── Modal Etiquetas ── */}
      {osEtiquetas && (
        <ModalEtiquetasOS
          os={lista.find((o: any) => o.id === osEtiquetas.id) ?? osEtiquetas}
          onClose={() => setOsEtiquetas(null)}
        />
      )}
    </div>
  )
}
