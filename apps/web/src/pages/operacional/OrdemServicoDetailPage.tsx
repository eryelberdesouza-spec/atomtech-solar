import { useState, useRef, useEffect } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import { trpc } from '../../lib/trpc'
import { formatDate } from '../../lib/utils'
import { Btn, Spinner, C } from '../../components/ui'
import { useIsMobile } from '../../hooks/useIsMobile'
import { servicoDaOS } from '../../lib/osServico'
import { gerarHtmlEncerramento } from '../../lib/gerarDocumentoEncerramentoBrowser'
import { gerarPdfBase64DoServidor } from '../../lib/baixarPdfServidor'
import { TecnicoResponsavelPicker } from '../../components/TecnicoResponsavelPicker'
import { AbaChecklist, obrigatoriosPendentes, type ItemChecklist } from './ChecklistOS'

const STATUS_COLOR: Record<string, string> = {
  aberta:      '#58A6FF',
  em_execucao: '#F5A623',
  pendencia:   '#D97706',
  concluida:   '#3EBB7A',
  cancelada:   '#F85149',
}

const STATUS_LABEL: Record<string, string> = {
  aberta:      'Aberta',
  em_execucao: 'Em Execução',
  pendencia:   'Pendência',
  concluida:   'Concluída',
  cancelada:   'Cancelada',
}

const AG_STATUS_COLOR: Record<string, string> = {
  agendado:   '#58A6FF',
  confirmado: '#3EBB7A',
  realizado:  '#10B981',
  cancelado:  '#F85149',
}

const AG_STATUS_LABEL: Record<string, string> = {
  agendado:   'Agendado',
  confirmado: 'Confirmado',
  realizado:  'Realizado',
  cancelado:  'Cancelado',
}

const TIPO_AG_LABEL: Record<string, string> = {
  vistoria:    '🔍 Vistoria',
  instalacao:  '🔧 Instalação',
  manutencao:  '🛠 Manutenção',
  revisao:     '📋 Revisão',
  entrega:     '📦 Entrega',
}

// ─── Shared styles ────────────────────────────────────────────────────────────
const inputStyle: React.CSSProperties = {
  width: '100%', background: '#0C1828', border: '1px solid #1E3050',
  borderRadius: 7, padding: '7px 10px', color: '#C8D8EC',
  fontSize: 13, outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit',
}
const labelStyle: React.CSSProperties = {
  display: 'block', fontSize: 10, color: '#7488A8',
  fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4,
}
const cancelBtnStyle: React.CSSProperties = {
  padding: '7px 16px', borderRadius: 7, border: '1px solid #1E3050',
  background: 'transparent', color: '#7488A8', cursor: 'pointer',
  fontSize: 12, fontFamily: 'inherit',
}
const saveBtnStyle: React.CSSProperties = {
  padding: '7px 18px', borderRadius: 7, border: 'none',
  background: '#F5A623', color: '#0C1421', cursor: 'pointer',
  fontSize: 12, fontWeight: 700, fontFamily: 'inherit',
}
const microBtnStyle: React.CSSProperties = {
  padding: '3px 8px', borderRadius: 5, border: '1px solid',
  background: 'transparent', cursor: 'pointer',
  fontSize: 10, fontWeight: 600, fontFamily: 'inherit',
}
const sectionActionStyle: React.CSSProperties = {
  padding: '4px 10px', borderRadius: 6, border: '1px solid #F5A62360',
  background: '#F5A62318', color: '#F5A623', cursor: 'pointer',
  fontSize: 11, fontWeight: 700, fontFamily: 'inherit',
}

// ─── Modal: Novo Agendamento ──────────────────────────────────────────────────
function ModalAgendamento({ osId, onClose, onSuccess }: { osId: number; onClose: () => void; onSuccess: () => void }) {
  const [form, setForm] = useState({ dataAgendada: '', horaInicio: '', horaFim: '', tipo: 'instalacao', tecnico: '', endereco: '', observacoes: '' })
  const [salvando, setSalvando] = useState(false)

  const criarMut = (trpc as any).os.agendamento.criar.useMutation({
    onSuccess: () => { onSuccess(); onClose() },
    onError:   (e: any) => alert('Erro: ' + e.message),
    onSettled: () => setSalvando(false),
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.dataAgendada) return alert('Informe a data do agendamento')
    setSalvando(true)
    criarMut.mutate({ ordemServicoId: osId, dataAgendada: form.dataAgendada, horaInicio: form.horaInicio || undefined, horaFim: form.horaFim || undefined, tipo: form.tipo as any, tecnico: form.tecnico || undefined, endereco: form.endereco || undefined, observacoes: form.observacoes || undefined })
  }
  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#00000088', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={e => e.target === e.currentTarget && onClose()}>
      <form onSubmit={handleSubmit} style={{ background: '#131F30', border: '1px solid #1E3050', borderRadius: 14, padding: 28, width: 440, maxWidth: '90vw', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h3 style={{ color: '#E2EAF5', fontSize: 16, fontWeight: 700, margin: 0 }}>📅 Novo Agendamento</h3>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div><label style={labelStyle}>Tipo *</label>
            <select value={form.tipo} onChange={e => set('tipo', e.target.value)} style={inputStyle}>
              {Object.entries(TIPO_AG_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
          <div><label style={labelStyle}>Data *</label><input type="date" value={form.dataAgendada} onChange={e => set('dataAgendada', e.target.value)} style={inputStyle} required /></div>
          <div><label style={labelStyle}>Hora início</label><input type="time" value={form.horaInicio} onChange={e => set('horaInicio', e.target.value)} style={inputStyle} /></div>
          <div><label style={labelStyle}>Hora fim</label><input type="time" value={form.horaFim} onChange={e => set('horaFim', e.target.value)} style={inputStyle} /></div>
        </div>
        <div><label style={labelStyle}>Técnico</label><input value={form.tecnico} onChange={e => set('tecnico', e.target.value)} placeholder="Nome do técnico" style={inputStyle} /></div>
        <div><label style={labelStyle}>Endereço / Local</label><input value={form.endereco} onChange={e => set('endereco', e.target.value)} placeholder="Local da visita" style={inputStyle} /></div>
        <div><label style={labelStyle}>Observações</label><textarea value={form.observacoes} onChange={e => set('observacoes', e.target.value)} rows={2} style={{ ...inputStyle, resize: 'vertical' }} /></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} style={cancelBtnStyle}>Cancelar</button>
          <button type="submit" disabled={salvando} style={saveBtnStyle}>{salvando ? '⏳...' : '📅 Agendar'}</button>
        </div>
      </form>
    </div>
  )
}

// ─── Modal: Adicionar Marco ───────────────────────────────────────────────────
function ModalMarco({ osId, onClose, onSuccess }: { osId: number; onClose: () => void; onSuccess: () => void }) {
  const [form, setForm] = useState({ titulo: '', descricao: '', dataPrevista: '', responsavel: '' })
  const [salvando, setSalvando] = useState(false)

  const criarMut = (trpc as any).os.marco.criar.useMutation({
    onSuccess: () => { onSuccess(); onClose() },
    onError:   (e: any) => alert('Erro: ' + e.message),
    onSettled: () => setSalvando(false),
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.titulo.trim()) return alert('Informe o título')
    setSalvando(true)
    criarMut.mutate({ ordemServicoId: osId, titulo: form.titulo, descricao: form.descricao || undefined, dataPrevista: form.dataPrevista || undefined, responsavel: form.responsavel || undefined })
  }
  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#00000088', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={e => e.target === e.currentTarget && onClose()}>
      <form onSubmit={handleSubmit} style={{ background: '#131F30', border: '1px solid #1E3050', borderRadius: 14, padding: 28, width: 400, maxWidth: '90vw', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h3 style={{ color: '#E2EAF5', fontSize: 16, fontWeight: 700, margin: 0 }}>✦ Novo Marco / Etapa</h3>
        <div><label style={labelStyle}>Título *</label><input value={form.titulo} onChange={e => set('titulo', e.target.value)} placeholder="Ex: Documentação entregue" style={inputStyle} required /></div>
        <div><label style={labelStyle}>Descrição</label><textarea value={form.descricao} onChange={e => set('descricao', e.target.value)} rows={2} style={{ ...inputStyle, resize: 'vertical' }} /></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div><label style={labelStyle}>Data prevista</label><input type="date" value={form.dataPrevista} onChange={e => set('dataPrevista', e.target.value)} style={inputStyle} /></div>
          <div><label style={labelStyle}>Responsável</label><input value={form.responsavel} onChange={e => set('responsavel', e.target.value)} style={inputStyle} /></div>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} style={cancelBtnStyle}>Cancelar</button>
          <button type="submit" disabled={salvando} style={saveBtnStyle}>{salvando ? '⏳...' : '✦ Adicionar'}</button>
        </div>
      </form>
    </div>
  )
}

// ─── Canvas de assinatura (mouse + toque, sem lib externa) ────────────────────
function SignatureCanvas({ onChange }: { onChange: (dataUrl: string | null) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawingRef = useRef(false)
  const hasInkRef  = useRef(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    const rect = canvas.getBoundingClientRect()
    canvas.width  = rect.width * dpr
    canvas.height = rect.height * dpr
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)
    ctx.lineWidth = 2.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#0E2040'
  }, [])

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const ctx = e.currentTarget.getContext('2d')
    if (!ctx) return
    drawingRef.current = true
    const { x, y } = point(e)
    ctx.beginPath()
    ctx.moveTo(x, y)
  }
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return
    const ctx = e.currentTarget.getContext('2d')
    if (!ctx) return
    const { x, y } = point(e)
    ctx.lineTo(x, y)
    ctx.stroke()
    hasInkRef.current = true
  }
  const end = () => {
    if (!drawingRef.current) return
    drawingRef.current = false
    if (hasInkRef.current && canvasRef.current) onChange(canvasRef.current.toDataURL('image/png'))
  }

  const limpar = () => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
    hasInkRef.current = false
    onChange(null)
  }

  return (
    <div>
      <canvas
        ref={canvasRef}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={end}
        style={{ width: '100%', height: 160, background: '#fff', borderRadius: 8, border: '1px solid #1E3050', touchAction: 'none', cursor: 'crosshair' }}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
        <span style={{ fontSize: 10, color: '#7488A8' }}>Assine com o dedo ou o mouse</span>
        <button type="button" onClick={limpar} style={{ ...microBtnStyle, color: '#7488A8', borderColor: '#1E3050' }}>Limpar</button>
      </div>
    </div>
  )
}

// ─── Modal: Encerrar OS (assinatura ou motivo) ────────────────────────────────
const MOTIVO_OPCOES = [
  { value: 'cliente_ausente', label: 'Cliente ausente no momento' },
  { value: 'cliente_recusou', label: 'Cliente se recusou a assinar' },
  { value: 'outro',           label: 'Outro motivo' },
]

function ModalEncerramento({ os, osId, checklist, onIrChecklist, onClose, onSuccess }: { os: any; osId: number; checklist: ItemChecklist[]; onIrChecklist: () => void; onClose: () => void; onSuccess: () => void }) {
  // Obrigatórios em aberto travam o encerramento (o servidor também recusa).
  const pendentesObr = obrigatoriosPendentes(checklist)
  const [modo, setModo] = useState<'assinar' | 'sem_assinatura'>('assinar')
  const [assinaturaDataUrl, setAssinaturaDataUrl] = useState<string | null>(null)
  const [nomeSignatario, setNomeSignatario] = useState(os.clienteNome ?? '')
  const [motivo, setMotivo] = useState('cliente_ausente')
  const [observacao, setObservacao] = useState('')
  const [processando, setProcessando] = useState(false)
  const [erro, setErro] = useState('')

  const criarEncerramentoMut = (trpc as any).os.encerramento.criar.useMutation()
  const updateStatusMut      = (trpc as any).os.updateStatus.useMutation()

  const handleConfirmar = async () => {
    setErro('')
    if (modo === 'assinar' && !assinaturaDataUrl) return setErro('Colete a assinatura no quadro acima.')
    if (modo === 'sem_assinatura' && !observacao.trim()) return setErro('Descreva rapidamente o que houve (obrigatório sem assinatura).')

    setProcessando(true)
    try {
      // Data local do navegador — toISOString() daria o dia seguinte depois das 21h.
      const dataConclusao = new Date().toLocaleDateString('en-CA')
      const html = gerarHtmlEncerramento({
        osNumero: os.numero,
        clienteNome: os.clienteNome ?? '—',
        tecnicoResponsavel: os.tecnicoResponsavel,
        tituloServico: os.tituloServico ?? os.titulo,
        resumoServico: os.resumoServico,
        dataConclusao,
        assinado: modo === 'assinar',
        assinaturaImagemDataUrl: assinaturaDataUrl ?? undefined,
        nomeSignatario: nomeSignatario || undefined,
        motivoSemAssinatura: modo === 'sem_assinatura' ? motivo : undefined,
        observacao: observacao || undefined,
        checklist,
      })
      const pdfBase64 = await gerarPdfBase64DoServidor(html, `Encerramento-${os.numero}.pdf`)
      const assinaturaBase64 = assinaturaDataUrl ? assinaturaDataUrl.split(',')[1] : undefined

      await criarEncerramentoMut.mutateAsync({
        ordemServicoId: osId,
        assinado: modo === 'assinar',
        assinaturaImagemBase64: assinaturaBase64,
        motivoSemAssinatura: modo === 'sem_assinatura' ? (motivo as any) : undefined,
        observacao: observacao || undefined,
        nomeSignatario: nomeSignatario || undefined,
        documentoPdfBase64: pdfBase64,
      })
      await updateStatusMut.mutateAsync({ id: osId, status: 'concluida' })
      onSuccess()
      onClose()
    } catch (e: any) {
      setErro(e.message || 'Erro ao encerrar a OS')
    } finally {
      setProcessando(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#00000088', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={e => e.target === e.currentTarget && !processando && onClose()}>
      <div style={{ background: '#131F30', border: '1px solid #1E3050', borderRadius: 14, padding: 24, width: 480, maxWidth: '92vw', maxHeight: '90vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h3 style={{ color: '#E2EAF5', fontSize: 16, fontWeight: 700, margin: 0 }}>✔ Encerrar OS {os.numero}</h3>
        <p style={{ color: '#7488A8', fontSize: 12, margin: 0 }}>Gera o termo de encerramento e conclui a OS.</p>

        {pendentesObr.length > 0 && (
          <div style={{ background: '#F5A62312', border: '1px solid #F5A62350', borderRadius: 8, padding: '10px 12px', fontSize: 12, color: '#F5A623' }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>⚠ {pendentesObr.length} item(ns) obrigatório(s) do checklist em aberto</div>
            <ul style={{ margin: '0 0 6px', paddingLeft: 18, color: '#C8D8EC' }}>
              {pendentesObr.slice(0, 6).map(i => <li key={i.id}>{i.descricao}</li>)}
              {pendentesObr.length > 6 && <li>… e mais {pendentesObr.length - 6}</li>}
            </ul>
            <div style={{ color: '#9FB0C9' }}>Marque como feito ou "não se aplica" (com justificativa) antes de encerrar.</div>
            <button type="button" onClick={onIrChecklist} style={{ ...sectionActionStyle, marginTop: 8 }}>Ir para o checklist →</button>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={() => setModo('assinar')} style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: `1px solid ${modo === 'assinar' ? '#3EBB7A' : '#1E3050'}`, background: modo === 'assinar' ? '#3EBB7A18' : 'transparent', color: modo === 'assinar' ? '#3EBB7A' : '#7488A8', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
            ✍ Cliente assina agora
          </button>
          <button type="button" onClick={() => setModo('sem_assinatura')} style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: `1px solid ${modo === 'sem_assinatura' ? '#D9822B' : '#1E3050'}`, background: modo === 'sem_assinatura' ? '#D9822B18' : 'transparent', color: modo === 'sem_assinatura' ? '#D9822B' : '#7488A8', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
            ⚠ Sem assinatura
          </button>
        </div>

        {modo === 'assinar' ? (
          <>
            <div>
              <label style={labelStyle}>Nome de quem assina</label>
              <input value={nomeSignatario} onChange={e => setNomeSignatario(e.target.value)} placeholder="Nome do cliente ou responsável" style={inputStyle} />
            </div>
            <SignatureCanvas onChange={setAssinaturaDataUrl} />
          </>
        ) : (
          <>
            <div>
              <label style={labelStyle}>Motivo *</label>
              <select value={motivo} onChange={e => setMotivo(e.target.value)} style={inputStyle}>
                {MOTIVO_OPCOES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Observação *</label>
              <textarea value={observacao} onChange={e => setObservacao(e.target.value)} rows={3} placeholder="Descreva o que houve" style={{ ...inputStyle, resize: 'vertical' }} />
            </div>
          </>
        )}

        {erro && (
          <div style={{ background: '#F8514912', border: '1px solid #F8514940', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: '#F85149' }}>{erro}</div>
        )}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} disabled={processando} style={cancelBtnStyle}>Cancelar</button>
          <button type="button" onClick={handleConfirmar} disabled={processando || pendentesObr.length > 0} style={{ ...saveBtnStyle, opacity: pendentesObr.length > 0 ? 0.5 : 1, cursor: pendentesObr.length > 0 ? 'not-allowed' : 'pointer' }}>
            {processando ? '⏳ Gerando documento...' : '✔ Confirmar e concluir OS'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Sub-componentes ──────────────────────────────────────────────────────────
function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div style={{ background: '#111D2E', border: '1px solid #1E3050', borderRadius: 12, overflow: 'hidden', marginBottom: 14 }}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid #1E3050', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ color: '#C8D8EC', fontSize: 13, fontWeight: 700, margin: 0 }}>{title}</h3>
        {action}
      </div>
      <div style={{ padding: '14px 16px' }}>{children}</div>
    </div>
  )
}

// A proposta comercial (valores, condições, margem) não é para o técnico em
// campo — o link para ela só aparece para administrador. A equipe de campo vê o
// número do contrato e o quadro "O que vamos entregar", que vem sem preço.
function podeVerProposta(): boolean {
  try { return JSON.parse(localStorage.getItem('atomtech_usuario') || '{}')?.role === 'admin' } catch { return false }
}

function EscopoEntrega({ escopo }: { escopo?: { origem: string; texto: string } | null }) {
  if (!escopo?.texto) return null
  // Mesmo formato do PDF: uma linha por item; "- " no começo vira marcador e
  // **negrito** é respeitado.
  const linhas = escopo.texto.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const negrito = (t: string) => t.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    /^\*\*[^*]+\*\*$/.test(p) ? <strong key={i} style={{ color: '#C8D8EC' }}>{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>)
  return (
    <div style={{ background: '#111D2E', border: '1px solid #3EBB7A40', borderRadius: 12, padding: '12px 16px', marginBottom: 14 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#3EBB7A', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 8 }}>
        📋 O que vamos entregar{escopo.origem === 'equipamentos' ? ' — equipamentos do contrato' : ''}
      </div>
      <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 5 }}>
        {linhas.map((l, i) => (
          <li key={i} style={{ fontSize: 13, color: '#9FB0C9', lineHeight: 1.45 }}>{negrito(l.replace(/^[-•]\s*/, ''))}</li>
        ))}
      </ul>
    </div>
  )
}

function InfoRow({ label, value, mono }: { label: string; value?: string | null; mono?: boolean }) {
  if (!value) return null
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
      <span style={{ fontSize: 11, color: '#7488A8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</span>
      <span style={{ fontSize: 13, color: '#C8D8EC', fontWeight: 500, fontFamily: mono ? 'monospace' : 'inherit', maxWidth: '65%', textAlign: 'right' }}>{value}</span>
    </div>
  )
}

// Monta o link do Google Maps a partir do texto de localização
// (aceita endereço, coordenadas ou um link já pronto)
function linkMaps(localizacao: string): string {
  if (/^https?:\/\//i.test(localizacao)) return localizacao
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(localizacao)}`
}

// ─── Técnico responsável: agora editável aqui ────────────────────────────────
// Antes era só leitura — trocar o técnico exigia recriar a OS. E como é dele
// que sai o telefone do alerta de WhatsApp, precisa ser ajustável.
function LinhaTecnicoResponsavel({ os, osId, onRefresh }: any) {
  const [editando, setEditando] = useState(false)
  const [nome, setNome] = useState('')
  const [usuarioId, setUsuarioId] = useState<number | null>(null)

  const updateMut = (trpc as any).os.update.useMutation({
    onSuccess: () => { setEditando(false); onRefresh() },
    onError: (e: any) => alert('Erro ao salvar: ' + e.message),
  })

  const abrir = () => {
    setNome(os.tecnicoResponsavel ?? '')
    setUsuarioId(os.tecnicoResponsavelId ?? null)
    setEditando(true)
  }

  if (!editando) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <InfoRow label="Técnico responsável" value={os.tecnicoResponsavel || '—'} />
        </div>
        {os.status !== 'cancelada' && (
          <button onClick={abrir} title="Trocar técnico responsável"
            style={{ background: 'none', border: 'none', color: '#7488A8', cursor: 'pointer', fontSize: 12 }}>
            ✏️
          </button>
        )}
      </div>
    )
  }

  const inputSt: React.CSSProperties = {
    width: '100%', padding: '7px 10px', borderRadius: 7,
    background: '#0E1726', border: '1px solid #26334A', color: '#E6EDF7', fontSize: 13,
    outline: 'none', boxSizing: 'border-box',
  }
  const labelSt: React.CSSProperties = {
    display: 'block', fontSize: 10, color: '#7488A8', fontWeight: 600,
    textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4,
  }

  return (
    <div style={{ padding: '8px 0' }}>
      <TecnicoResponsavelPicker
        nome={nome}
        usuarioId={usuarioId}
        onChange={v => { setNome(v.nome); setUsuarioId(v.usuarioId) }}
        labelStyle={labelSt}
        inputStyle={inputSt}
      />
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
        <button onClick={() => setEditando(false)}
          style={{ background: 'none', border: '1px solid #26334A', color: '#9FB0C9', borderRadius: 7, padding: '6px 12px', cursor: 'pointer', fontSize: 12 }}>
          Cancelar
        </button>
        <button
          disabled={updateMut.isLoading}
          onClick={() => updateMut.mutate({ id: osId, tecnicoResponsavel: nome, tecnicoResponsavelId: usuarioId })}
          style={{ background: '#F5A623', border: 'none', color: '#0E1726', borderRadius: 7, padding: '6px 12px', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
          {updateMut.isLoading ? 'Salvando...' : 'Salvar'}
        </button>
      </div>
    </div>
  )
}

// ─── Bloco: Resumo do Serviço + Localização (orientação da equipe em campo) ───
function BlocoServicoCampo({ os, osId, onRefresh }: any) {
  const [editando, setEditando] = useState(false)
  const [resumo, setResumo] = useState('')
  const [localizacao, setLocalizacao] = useState('')

  const updateMut = (trpc as any).os.update.useMutation({
    onSuccess: () => { setEditando(false); onRefresh() },
    onError: (e: any) => alert('Erro ao salvar: ' + e.message),
  })

  const abrirEdicao = () => {
    setResumo(os.resumoServico ?? '')
    setLocalizacao(os.localizacao ?? '')
    setEditando(true)
  }

  const salvar = () => updateMut.mutate({ id: osId, resumoServico: resumo, localizacao })

  const podeEditar = os.status !== 'cancelada'

  return (
    <div style={{
      background: 'linear-gradient(135deg, #1A2438 0%, #131D30 100%)',
      border: '1px solid #F5A62340', borderLeft: '3px solid #F5A623',
      borderRadius: 12, padding: '16px 18px', marginBottom: 16,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: '#F5A623', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          🛠 Serviço em Campo
        </span>
        {podeEditar && !editando && (
          <button onClick={abrirEdicao} style={sectionActionStyle}>✏ Editar</button>
        )}
      </div>

      {editando ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <label style={labelStyle}>Resumo do serviço a ser realizado</label>
            <textarea
              value={resumo}
              onChange={e => setResumo(e.target.value)}
              placeholder="Ex.: Instalar 12 módulos de 550Wp no telhado cerâmico, inversor de 5kW na garagem, aterramento novo. Cliente estará presente após as 9h."
              style={{ ...inputStyle, minHeight: 80, resize: 'vertical' }}
              autoFocus
            />
          </div>
          <div>
            <label style={labelStyle}>Localização do serviço</label>
            <input
              value={localizacao}
              onChange={e => setLocalizacao(e.target.value)}
              placeholder="Endereço completo, coordenadas ou link do Google Maps"
              style={inputStyle}
            />
            <p style={{ fontSize: 10, color: '#7488A8', margin: '4px 0 0' }}>
              Cole um link do Maps ou digite o endereço — a equipe abre a rota com um toque.
            </p>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button onClick={() => setEditando(false)} style={cancelBtnStyle}>Cancelar</button>
            <button onClick={salvar} disabled={updateMut.isLoading} style={saveBtnStyle}>
              {updateMut.isLoading ? 'Salvando...' : 'Salvar'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {os.resumoServico ? (
            <p style={{ color: '#C8D8EC', fontSize: 14, margin: '0 0 10px', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
              {os.resumoServico}
            </p>
          ) : (
            <p style={{ color: '#7488A8', fontSize: 12, margin: '0 0 10px', fontStyle: 'italic' }}>
              Nenhum resumo do serviço ainda — clique em Editar para orientar o técnico.
            </p>
          )}

          {os.localizacao ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: '#9FB0C9' }}>📍 {os.localizacao}</span>
              <a
                href={linkMaps(os.localizacao)}
                target="_blank"
                rel="noreferrer"
                onClick={e => e.stopPropagation()}
                style={{
                  padding: '4px 12px', borderRadius: 6, fontSize: 11, fontWeight: 700,
                  background: '#3EBB7A18', border: '1px solid #3EBB7A60', color: '#3EBB7A',
                  textDecoration: 'none',
                }}
              >
                🗺 Abrir rota no Maps
              </a>
            </div>
          ) : (
            <span style={{ fontSize: 11, color: '#7488A8', fontStyle: 'italic' }}>📍 Sem localização cadastrada</span>
          )}
        </>
      )}
    </div>
  )
}

// ─── Aba: Visão Geral ─────────────────────────────────────────────────────────
function AbaVisaoGeral({ os, osId, onRefresh, onShowModalMarco }: any) {
  const totalMarcos  = os.marcos?.length ?? 0
  const marcosFeitos = os.marcos?.filter((m: any) => Number(m.concluido) === 1).length ?? 0
  const progresso    = totalMarcos > 0 ? Math.round((marcosFeitos / totalMarcos) * 100) : 0

  const marcoUpdateMut = (trpc as any).os.marco.update.useMutation({
    onSuccess: onRefresh,
    onError: (e: any) => alert('Erro ao atualizar marco: ' + e.message),
  })

  const toggleMarco = (marco: any) => {
    if (os.status === 'cancelada') return
    const novoConcluido = Number(marco.concluido) !== 1
    marcoUpdateMut.mutate({ id: marco.id, concluido: novoConcluido, dataRealizada: novoConcluido ? new Date().toISOString().slice(0, 10) : undefined })
  }

  return (
    <>
    <BlocoServicoCampo os={os} osId={osId} onRefresh={onRefresh} />
    <EscopoEntrega escopo={os.escopoEntrega} />
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
      {/* Coluna esquerda: Informações */}
      <div>
        <Section title="Informações da OS">
          {os.propostaId && os.propostaNome && !podeVerProposta() && <InfoRow label="Contrato" value={os.propostaNome} mono />}
          {os.propostaId && os.propostaNome && podeVerProposta() && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
              <span style={{ fontSize: 11, color: '#7488A8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Contrato</span>
              <Link to={`/propostas/${os.propostaId}`} style={{ fontSize: 13, color: '#58A6FF', fontWeight: 500, fontFamily: 'monospace', textDecoration: 'none' }}
                title="Abrir a proposta/contrato vinculado">{os.propostaNome} ↗</Link>
            </div>
          )}
          <InfoRow label="Serviço" value={servicoDaOS(os)} />
          <InfoRow label="Cliente" value={os.clienteNome} />
          {os.clienteTelefone && <InfoRow label="Telefone" value={os.clienteTelefone} />}
          {os.clienteEmail && <InfoRow label="E-mail" value={os.clienteEmail} />}
          {os.clienteEndereco && <InfoRow label="Endereço" value={os.clienteEndereco} />}
          <LinhaTecnicoResponsavel os={os} osId={osId} onRefresh={onRefresh} />
          <InfoRow label="Criada em" value={formatDate(String(os.createdAt).slice(0, 10))} />
          {os.dataInicio && <InfoRow label="Início" value={formatDate(String(os.dataInicio).slice(0, 10))} />}
          {os.dataConclusao && <InfoRow label="Conclusão" value={formatDate(String(os.dataConclusao).slice(0, 10))} />}
          {os.dataPrevistaInicio && <InfoRow label="Previsão início" value={formatDate(String(os.dataPrevistaInicio).slice(0, 10))} />}
          {os.dataPrevistaFim && <InfoRow label="Previsão fim" value={formatDate(String(os.dataPrevistaFim).slice(0, 10))} />}
          {os.descricao && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 10, color: '#7488A8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>Descrição</div>
              <p style={{ color: '#9FB0C9', fontSize: 13, margin: 0, lineHeight: 1.5 }}>{os.descricao}</p>
            </div>
          )}
        </Section>
      </div>

      {/* Coluna direita: Marcos */}
      <div>
        <Section
          title={`Marcos / Etapas (${marcosFeitos}/${totalMarcos})`}
          action={
            os.status !== 'concluida' && os.status !== 'cancelada' ? (
              <button onClick={onShowModalMarco} style={sectionActionStyle}>+ Etapa</button>
            ) : undefined
          }
        >
          {/* Barra de progresso */}
          <div style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: 11, color: '#7488A8', fontWeight: 600 }}>Progresso</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: progresso === 100 ? '#3EBB7A' : '#F5A623' }}>{progresso}%</span>
            </div>
            <div style={{ height: 6, background: '#1E3050', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ width: `${progresso}%`, height: '100%', borderRadius: 3, background: progresso === 100 ? '#3EBB7A' : '#F5A623', transition: 'width 0.4s' }} />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(os.marcos ?? []).map((marco: any, idx: number) => {
              const feito = Number(marco.concluido) === 1
              return (
                <div
                  key={marco.id}
                  onClick={() => toggleMarco(marco)}
                  style={{
                    display: 'flex', alignItems: 'flex-start', gap: 10,
                    background: feito ? '#3EBB7A08' : '#0C1828', borderRadius: 8, padding: '10px 12px',
                    border: `1px solid ${feito ? '#3EBB7A30' : '#1E3050'}`,
                    cursor: os.status === 'cancelada' ? 'default' : 'pointer', transition: 'all 0.15s',
                  }}
                >
                  <div style={{ width: 20, height: 20, borderRadius: 5, flexShrink: 0, border: `2px solid ${feito ? '#3EBB7A' : '#2A3F55'}`, background: feito ? '#3EBB7A' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 1, fontSize: 12, color: '#fff' }}>
                    {feito && '✓'}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: feito ? 400 : 600, color: feito ? '#7488A8' : '#C8D8EC', textDecoration: feito ? 'line-through' : 'none' }}>
                      <span style={{ color: '#7488A8', fontFamily: 'monospace', marginRight: 6 }}>{String(idx + 1).padStart(2, '0')}.</span>
                      {marco.titulo}
                    </div>
                    {marco.descricao && <div style={{ fontSize: 11, color: '#7488A8', marginTop: 2 }}>{marco.descricao}</div>}
                    <div style={{ display: 'flex', gap: 10, marginTop: 3, flexWrap: 'wrap' }}>
                      {marco.dataPrevista && <span style={{ fontSize: 10, color: '#7488A8' }}>📅 Previsto: {formatDate(String(marco.dataPrevista).slice(0, 10))}</span>}
                      {feito && marco.dataRealizada && <span style={{ fontSize: 10, color: '#3EBB7A' }}>✔ Concluído: {formatDate(String(marco.dataRealizada).slice(0, 10))}</span>}
                      {marco.responsavel && <span style={{ fontSize: 10, color: '#7488A8' }}>👤 {marco.responsavel}</span>}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </Section>
      </div>
    </div>
    </>
  )
}

// ─── Aba: Agendamentos ────────────────────────────────────────────────────────
function AbaAgendamentos({ os, osId, onRefresh, onShowModal }: any) {
  const agStatusMut = (trpc as any).os.agendamento.updateStatus.useMutation({ onSuccess: onRefresh, onError: (e: any) => alert('Erro: ' + e.message) })
  const agDeletarMut = (trpc as any).os.agendamento.deletar.useMutation({ onSuccess: onRefresh, onError: (e: any) => alert('Erro: ' + e.message) })

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ color: '#C8D8EC', fontSize: 14, fontWeight: 700, margin: 0 }}>Agendamentos</h3>
          <p style={{ color: '#7488A8', fontSize: 12, margin: '3px 0 0' }}>{(os.agendamentos ?? []).length} agendamento(s) registrado(s)</p>
        </div>
        {(os.status === 'aberta' || os.status === 'em_execucao' || os.status === 'pendencia') && (
          <button onClick={onShowModal} style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid #58A6FF60', background: '#58A6FF18', color: '#58A6FF', cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit' }}>
            📅 + Novo Agendamento
          </button>
        )}
      </div>

      {(!os.agendamentos || os.agendamentos.length === 0) ? (
        <div style={{ background: '#111D2E', border: '1px dashed #1E3050', borderRadius: 12, padding: '40px', textAlign: 'center' }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>📅</div>
          <div style={{ color: '#7488A8', fontSize: 13 }}>Nenhum agendamento ainda.</div>
          {(os.status === 'aberta' || os.status === 'em_execucao' || os.status === 'pendencia') && (
            <button onClick={onShowModal} style={{ marginTop: 12, padding: '8px 20px', borderRadius: 8, border: '1px solid #58A6FF60', background: '#58A6FF18', color: '#58A6FF', cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit' }}>
              + Criar primeiro agendamento
            </button>
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {os.agendamentos.map((ag: any) => {
            const agCor = AG_STATUS_COLOR[ag.status] ?? '#9FB0C9'
            return (
              <div key={ag.id} style={{ background: '#111D2E', borderRadius: 10, padding: '14px 16px', border: `1px solid ${agCor}30`, borderLeft: `3px solid ${agCor}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: '#C8D8EC' }}>{TIPO_AG_LABEL[ag.tipo] ?? ag.tipo}</span>
                  <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 12, background: agCor + '18', color: agCor }}>{AG_STATUS_LABEL[ag.status] ?? ag.status}</span>
                </div>
                <div style={{ fontSize: 13, color: '#9FB0C9', marginBottom: 4 }}>
                  📅 {formatDate(String(ag.dataAgendada).slice(0, 10))}
                  {ag.horaInicio && ` · ${ag.horaInicio}`}
                  {ag.horaFim    && ` – ${ag.horaFim}`}
                </div>
                {ag.tecnico  && <div style={{ fontSize: 12, color: '#7488A8', marginBottom: 2 }}>👤 {ag.tecnico}</div>}
                {ag.endereco && <div style={{ fontSize: 12, color: '#7488A8', marginBottom: 2 }}>📍 {ag.endereco}</div>}
                {ag.observacoes && <div style={{ fontSize: 12, color: '#7488A8', marginTop: 4, fontStyle: 'italic' }}>{ag.observacoes}</div>}
                {ag.status !== 'cancelado' && ag.status !== 'realizado' && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                    {ag.status === 'agendado' && (
                      <button onClick={() => agStatusMut.mutate({ id: ag.id, status: 'confirmado' })} style={{ ...microBtnStyle, color: '#3EBB7A', borderColor: '#3EBB7A40' }}>✔ Confirmar</button>
                    )}
                    {(ag.status === 'agendado' || ag.status === 'confirmado') && (
                      <button onClick={() => agStatusMut.mutate({ id: ag.id, status: 'realizado' })} style={{ ...microBtnStyle, color: '#10B981', borderColor: '#10B98140' }}>✅ Realizado</button>
                    )}
                    <button onClick={() => window.confirm('Excluir este agendamento?') && agDeletarMut.mutate({ id: ag.id })} style={{ ...microBtnStyle, color: '#F85149', borderColor: '#F8514940' }}>✕ Excluir</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ─── Aba: Diário de Campo ─────────────────────────────────────────────────────
function AbaDiarioCampo({ os, osId, onRefresh }: any) {
  const [texto, setTexto] = useState('')
  const [salvando, setSalvando] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const usuario: any = (() => { try { return JSON.parse(localStorage.getItem('atomtech_usuario') || '{}') } catch { return {} } })()

  const criarNota = (trpc as any).os.nota.criar.useMutation({
    onSuccess: () => { setTexto(''); setSalvando(false); onRefresh() },
    onError: (e: any) => { alert('Erro: ' + e.message); setSalvando(false) },
  })

  const deletarNota = (trpc as any).os.nota.deletar.useMutation({
    onSuccess: onRefresh,
    onError: (e: any) => alert('Erro: ' + e.message),
  })

  const handleSalvar = () => {
    if (!texto.trim()) return
    setSalvando(true)
    criarNota.mutate({ ordemServicoId: osId, texto: texto.trim(), autor: usuario?.nome || undefined })
  }

  const notas: any[] = os.notas ?? []

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ color: '#C8D8EC', fontSize: 14, fontWeight: 700, margin: 0 }}>📓 Diário de Campo</h3>
          <p style={{ color: '#7488A8', fontSize: 12, margin: '3px 0 0' }}>Registro cronológico de atividades, observações e eventos em campo</p>
        </div>
      </div>

      {/* Formulário de nova nota */}
      {os.status !== 'cancelada' && (
        <div style={{ background: '#111D2E', border: '1px solid #1E3050', borderRadius: 12, padding: 16, marginBottom: 20 }}>
          <label style={{ ...labelStyle, marginBottom: 8 }}>Nova entrada no diário</label>
          <textarea
            ref={textareaRef}
            value={texto}
            onChange={e => setTexto(e.target.value)}
            placeholder="Descreva o que foi realizado, observado ou qualquer informação relevante da visita de campo..."
            rows={4}
            style={{
              width: '100%', background: '#0C1828', border: '1px solid #1E3050',
              borderRadius: 8, padding: '10px 14px', color: '#C8D8EC',
              fontSize: 13, outline: 'none', resize: 'vertical',
              fontFamily: 'inherit', boxSizing: 'border-box', lineHeight: 1.5,
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && e.ctrlKey) handleSalvar()
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
            <span style={{ fontSize: 11, color: '#2A3F55' }}>Ctrl+Enter para salvar</span>
            <button
              onClick={handleSalvar}
              disabled={salvando || !texto.trim()}
              style={{
                padding: '8px 20px', borderRadius: 8, border: 'none',
                background: texto.trim() ? '#F5A623' : '#1E3050',
                color: texto.trim() ? '#0C1421' : '#2A3F55',
                cursor: texto.trim() ? 'pointer' : 'default',
                fontSize: 12, fontWeight: 700, fontFamily: 'inherit',
                transition: 'all 0.15s',
              }}
            >
              {salvando ? '⏳ Salvando...' : '📝 Registrar'}
            </button>
          </div>
        </div>
      )}

      {/* Timeline de notas */}
      {notas.length === 0 ? (
        <div style={{ background: '#111D2E', border: '1px dashed #1E3050', borderRadius: 12, padding: '40px', textAlign: 'center' }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>📓</div>
          <div style={{ color: '#7488A8', fontSize: 13 }}>Nenhuma entrada no diário ainda.</div>
          <div style={{ color: '#2A3F55', fontSize: 12, marginTop: 4 }}>Use o campo acima para registrar atividades de campo.</div>
        </div>
      ) : (
        <div style={{ position: 'relative' }}>
          {/* Linha da timeline */}
          <div style={{ position: 'absolute', left: 20, top: 0, bottom: 0, width: 2, background: '#1E3050' }} />

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {[...notas].reverse().map((nota: any) => {
              const dt = new Date(nota.createdAt)
              const dataStr = `${dt.toLocaleDateString('pt-BR')} às ${dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
              return (
                <div key={nota.id} style={{ display: 'flex', gap: 14, paddingLeft: 8 }}>
                  {/* Ponto da timeline */}
                  <div style={{ width: 24, height: 24, borderRadius: '50%', background: '#F5A62318', border: '2px solid #F5A623', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, zIndex: 1 }}>
                    ✎
                  </div>
                  <div style={{ flex: 1, background: '#111D2E', border: '1px solid #1E3050', borderRadius: 10, padding: '12px 14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <div>
                        {nota.autor && <span style={{ fontSize: 12, fontWeight: 700, color: '#F5A623', marginRight: 8 }}>👤 {nota.autor}</span>}
                        <span style={{ fontSize: 11, color: '#7488A8' }}>{dataStr}</span>
                      </div>
                      {os.status !== 'cancelada' && (
                        <button
                          onClick={() => window.confirm('Excluir esta entrada?') && deletarNota.mutate({ id: nota.id })}
                          style={{ background: 'none', border: 'none', color: '#2A3F55', cursor: 'pointer', fontSize: 12, padding: '2px 6px', borderRadius: 4 }}
                          title="Excluir"
                        >✕</button>
                      )}
                    </div>
                    <p style={{ color: '#C8D8EC', fontSize: 13, margin: 0, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{nota.texto}</p>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Aba: Anexos ─────────────────────────────────────────────────────────────
const API_BASE = typeof window !== 'undefined' && window.location.hostname !== 'localhost'
  ? 'https://atomtech-solar-production.up.railway.app'
  : 'http://localhost:3001'

function getToken() {
  return localStorage.getItem('atomtech_token') || ''
}

function fmtTamanho(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function AbaAnexos({ osId, osStatus }: { osId: number; osStatus: string }) {
  const isMobile = useIsMobile()
  const [uploading,    setUploading]    = useState(false)
  const [erro,         setErro]         = useState('')
  const [previewIdx,   setPreviewIdx]   = useState<number | null>(null)
  const [dragOver,     setDragOver]     = useState(false)
  const [hoveredId,    setHoveredId]    = useState<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const utils  = (trpc as any).useUtils()
  const refresh = () => utils.os.anexo.list.invalidate({ ordemServicoId: osId })

  const { data: anexos = [], isLoading } = (trpc as any).os.anexo.list.useQuery(
    { ordemServicoId: osId },
    { staleTime: 30_000 },
  )

  const deletarAnexo = (trpc as any).os.anexo.deletar.useMutation({
    onSuccess: refresh,
    onError: (e: any) => alert('Erro: ' + e.message),
  })

  useEffect(() => {
    if (previewIdx === null) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft')  setPreviewIdx(i => (i! > 0 ? i! - 1 : i))
      if (e.key === 'ArrowRight') setPreviewIdx(i => (i! < (anexos as any[]).length - 1 ? i! + 1 : i))
      if (e.key === 'Escape')     setPreviewIdx(null)
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [previewIdx, anexos])

  const uploadFile = async (file: File) => {
    setErro('')
    setUploading(true)
    try {
      const form = new FormData()
      form.append('arquivo', file)
      const resp = await fetch(`${API_BASE}/os/${osId}/anexo`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getToken()}` },
        body: form,
      })
      const data = await resp.json()
      if (!data.ok) throw new Error(data.error || 'Erro ao enviar arquivo')
      refresh()
    } catch (e: any) {
      setErro(e.message || 'Erro ao enviar arquivo')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const handleFiles = (files: FileList | null) => {
    if (!files?.length) return
    Array.from(files).forEach(f => uploadFile(f))
  }

  const fileUrl = (id: number) =>
    `${API_BASE}/os-anexo/${id}?token=${encodeURIComponent(getToken())}`

  const downloadUrl = (id: number) =>
    `${API_BASE}/os-anexo/${id}?token=${encodeURIComponent(getToken())}&download=1`

  const isImage = (mime: string) => mime.startsWith('image/')
  const isPDF   = (mime: string) => mime === 'application/pdf'

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ color: '#C8D8EC', fontSize: 14, fontWeight: 700, margin: 0 }}>📎 Anexos</h3>
          <p style={{ color: '#7488A8', fontSize: 12, margin: '3px 0 0' }}>{anexos.length} arquivo(s) — fotos e PDFs do serviço</p>
        </div>
        {osStatus !== 'cancelada' && (
          <button
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid #F5A62360', background: '#F5A62318', color: '#F5A623', cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit' }}
          >
            {uploading ? '⏳ Enviando...' : '📎 + Anexar arquivo'}
          </button>
        )}
      </div>

      <input ref={fileRef} type="file" multiple accept="image/*,application/pdf" style={{ display: 'none' }} onChange={e => handleFiles(e.target.files)} />

      {erro && (
        <div style={{ background: '#F8514912', border: '1px solid #F8514940', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#F85149', marginBottom: 12 }}>{erro}</div>
      )}

      {/* Drop zone */}
      {osStatus !== 'cancelada' && (
        <div
          onDragOver={e => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => { e.preventDefault(); setDragOver(false); handleFiles(e.dataTransfer.files) }}
          onClick={() => fileRef.current?.click()}
          style={{
            border: `2px dashed ${dragOver ? '#F5A623' : '#1E3050'}`,
            borderRadius: 10, padding: '16px', textAlign: 'center',
            cursor: 'pointer', marginBottom: 16, transition: 'all 0.15s',
            background: dragOver ? '#F5A62308' : 'transparent',
          }}
        >
          <span style={{ fontSize: 11, color: dragOver ? '#F5A623' : '#2A3F55' }}>
            {uploading ? '⏳ Enviando arquivos...' : '📂 Arraste fotos ou PDFs aqui, ou clique para selecionar'}
          </span>
        </div>
      )}

      {/* Grid de anexos */}
      {isLoading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}><Spinner /></div>
      ) : anexos.length === 0 ? (
        <div style={{ background: '#111D2E', border: '1px dashed #1E3050', borderRadius: 12, padding: '40px', textAlign: 'center' }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>📎</div>
          <div style={{ color: '#7488A8', fontSize: 13 }}>Nenhum anexo ainda.</div>
          <div style={{ color: '#2A3F55', fontSize: 12, marginTop: 4 }}>Adicione fotos ou PDFs do serviço.</div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(160px, 1fr))', gap: isMobile ? 10 : 12 }}>
          {(anexos as any[]).map((a: any, idx: number) => (
            <div
              key={a.id}
              style={{
                background: '#111D2E', border: `1px solid ${hoveredId === a.id ? '#F5A623' : '#1E3050'}`, borderRadius: 10,
                overflow: 'hidden', cursor: 'pointer', transition: 'all 0.15s', position: 'relative',
              }}
              onMouseEnter={() => setHoveredId(a.id)}
              onMouseLeave={() => setHoveredId(null)}
            >
              {/* Thumbnail / preview */}
              <div
                onClick={() => setPreviewIdx(idx)}
                style={{ height: 130, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', background: '#0C1828', position: 'relative' }}
              >
                {isImage(a.tipoMime) ? (
                  <>
                    <img
                      src={fileUrl(a.id)}
                      alt={a.nome}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      loading="lazy"
                    />
                    {/* Overlay de download no hover */}
                    {hoveredId === a.id && (
                      <a
                        href={downloadUrl(a.id)}
                        download={a.nome}
                        onClick={e => e.stopPropagation()}
                        title="Baixar"
                        style={{
                          position: 'absolute', top: 6, right: 6,
                          background: '#000000BB', borderRadius: 6, padding: '4px 8px',
                          color: '#fff', fontSize: 14, textDecoration: 'none',
                          lineHeight: 1, display: 'flex', alignItems: 'center', gap: 4,
                        }}
                      >⬇</a>
                    )}
                  </>
                ) : isPDF(a.tipoMime) ? (
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: 48 }}>📄</div>
                    <div style={{ fontSize: 10, color: '#7488A8', marginTop: 4 }}>PDF</div>
                  </div>
                ) : (
                  <div style={{ fontSize: 40 }}>📎</div>
                )}
              </div>

              {/* Info + ações */}
              <div style={{ padding: '8px 10px' }}>
                <div style={{ fontSize: 11, color: '#C8D8EC', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.nome}>
                  {a.nome}
                </div>
                <div style={{ fontSize: 10, color: '#7488A8', marginTop: 2 }}>{fmtTamanho(a.tamanho)}</div>
                <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                  <button
                    onClick={() => setPreviewIdx(idx)}
                    style={{ flex: 1, padding: '4px', borderRadius: 5, border: '1px solid #1E3050', background: '#0C1828', color: '#9FB0C9', cursor: 'pointer', fontSize: 10, fontFamily: 'inherit' }}
                  >👁 Ver</button>
                  <a
                    href={downloadUrl(a.id)}
                    download={a.nome}
                    style={{ flex: 1, padding: '4px', borderRadius: 5, border: '1px solid #1E3050', background: '#0C1828', color: '#9FB0C9', cursor: 'pointer', fontSize: 10, fontFamily: 'inherit', textDecoration: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  >⬇</a>
                  {osStatus !== 'cancelada' && (
                    <button
                      onClick={() => window.confirm(`Excluir "${a.nome}"?`) && deletarAnexo.mutate({ id: a.id })}
                      style={{ padding: '4px 6px', borderRadius: 5, border: '1px solid #F8514940', background: 'transparent', color: '#F85149', cursor: 'pointer', fontSize: 10, fontFamily: 'inherit' }}
                    >✕</button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal de Preview */}
      {previewIdx !== null && (() => {
        const allAnexos = anexos as any[]
        const cur = allAnexos[previewIdx]
        if (!cur) return null
        const canPrev = previewIdx > 0
        const canNext = previewIdx < allAnexos.length - 1
        const navBtn = (disabled: boolean, onClick: () => void, label: string) => (
          <button
            onClick={onClick}
            disabled={disabled}
            style={{
              position: 'absolute', top: '50%', transform: 'translateY(-50%)',
              background: disabled ? '#1E305060' : '#1E3050EE',
              border: 'none', borderRadius: 8, color: disabled ? '#7488A8' : '#C8D8EC',
              fontSize: isMobile ? 28 : 22, fontWeight: 700, cursor: disabled ? 'default' : 'pointer',
              padding: isMobile ? '14px 18px' : '12px 16px', zIndex: 10, fontFamily: 'inherit', lineHeight: 1,
              ...(label === '‹' ? { left: isMobile ? 4 : 12 } : { right: isMobile ? 4 : 12 }),
            }}
          >{label}</button>
        )
        return (
          <div
            style={{ position: 'fixed', inset: 0, background: '#000000CC', zIndex: 2000, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}
            onClick={e => e.target === e.currentTarget && setPreviewIdx(null)}
          >
            {/* Barra de controles */}
            <div style={{ position: 'absolute', top: 12, right: 12, display: 'flex', gap: 6 }}>
              <a href={downloadUrl(cur.id)} download={cur.nome} style={{ padding: isMobile ? '8px 10px' : '8px 14px', borderRadius: 8, background: '#1E3050', color: '#C8D8EC', fontSize: isMobile ? 14 : 12, fontWeight: 700, textDecoration: 'none' }}>{isMobile ? '⬇' : '⬇ Baixar'}</a>
              {!isMobile && <a href={fileUrl(cur.id)} target="_blank" rel="noreferrer" style={{ padding: '8px 14px', borderRadius: 8, background: '#1E3050', color: '#C8D8EC', fontSize: 12, fontWeight: 700, textDecoration: 'none' }}>↗ Abrir</a>}
              <button onClick={() => setPreviewIdx(null)} style={{ padding: isMobile ? '8px 12px' : '8px 14px', borderRadius: 8, background: '#F85149', color: '#fff', fontSize: isMobile ? 14 : 12, fontWeight: 700, border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>✕</button>
            </div>

            {/* Nome do arquivo + contador */}
            <div style={{ position: 'absolute', top: 16, left: 16, color: '#C8D8EC', fontSize: 13, fontWeight: 600, maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              📎 {cur.nome}
            </div>
            <div style={{ position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', color: '#7488A8', fontSize: 12 }}>
              {previewIdx + 1} / {allAnexos.length}
            </div>

            {/* Setas de navegação */}
            {navBtn(!canPrev, () => setPreviewIdx(i => i! - 1), '‹')}
            {navBtn(!canNext, () => setPreviewIdx(i => i! + 1), '›')}

            {/* Conteúdo */}
            <div style={{ maxWidth: isMobile ? '100vw' : '80vw', maxHeight: isMobile ? '75vh' : '80vh', marginTop: isMobile ? 52 : 60, display: 'flex', alignItems: 'center', justifyContent: 'center', width: isMobile ? '100%' : undefined }}>
              {isImage(cur.tipoMime) ? (
                <img
                  key={cur.id}
                  src={fileUrl(cur.id)}
                  alt={cur.nome}
                  style={{ maxWidth: isMobile ? '100vw' : '80vw', maxHeight: isMobile ? '75vh' : '80vh', borderRadius: isMobile ? 0 : 8, boxShadow: '0 8px 40px rgba(0,0,0,0.8)', objectFit: 'contain', width: isMobile ? '100%' : undefined }}
                />
              ) : isPDF(cur.tipoMime) ? (
                <iframe
                  src={fileUrl(cur.id)}
                  style={{ width: '80vw', height: '78vh', borderRadius: 8, border: 'none', background: '#fff' }}
                  title={cur.nome}
                />
              ) : (
                <div style={{ color: '#C8D8EC', textAlign: 'center' }}>
                  <div style={{ fontSize: 64, marginBottom: 16 }}>📎</div>
                  <div>{cur.nome}</div>
                  <a href={downloadUrl(cur.id)} download={cur.nome} style={{ color: '#F5A623', marginTop: 12, display: 'block', textDecoration: 'none' }}>Baixar arquivo</a>
                </div>
              )}
            </div>
          </div>
        )
      })()}
    </div>
  )
}

// ─── Aba: Encerramento ─────────────────────────────────────────────────────────
function AbaEncerramento({ osId, osNumero }: { osId: number; osNumero: string }) {
  const { data: enc, isLoading } = (trpc as any).os.encerramento.get.useQuery(
    { ordemServicoId: osId },
    { staleTime: 30_000 },
  )

  if (isLoading) return <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}><Spinner /></div>

  if (!enc) {
    return (
      <div style={{ background: '#111D2E', border: '1px dashed #1E3050', borderRadius: 12, padding: '40px', textAlign: 'center' }}>
        <div style={{ fontSize: 32, marginBottom: 8 }}>📄</div>
        <div style={{ color: '#7488A8', fontSize: 13 }}>Ainda não há termo de encerramento.</div>
        <div style={{ color: '#2A3F55', fontSize: 12, marginTop: 4 }}>Ele é gerado ao concluir a OS.</div>
      </div>
    )
  }

  const downloadUrl = `${API_BASE}/os-encerramento/${enc.id}/pdf?token=${encodeURIComponent(getToken())}&download=1`

  return (
    <div>
      <h3 style={{ color: '#C8D8EC', fontSize: 14, fontWeight: 700, margin: '0 0 12px' }}>📄 Encerramento</h3>
      <div style={{
        background: '#111D2E', border: `1px solid ${enc.assinado ? '#3EBB7A40' : '#D9822B40'}`,
        borderLeft: `3px solid ${enc.assinado ? '#3EBB7A' : '#D9822B'}`, borderRadius: 10, padding: '16px 18px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <span style={{
            fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 20,
            background: (enc.assinado ? '#3EBB7A' : '#D9822B') + '18',
            color: enc.assinado ? '#3EBB7A' : '#D9822B',
          }}>
            {enc.assinado ? '✍ Assinado' : '⚠ Sem assinatura'}
          </span>
          <span style={{ fontSize: 11, color: '#7488A8' }}>{formatDate(enc.createdAt)}</span>
        </div>
        {enc.assinado ? (
          <InfoRow label="Assinado por" value={enc.nomeSignatario} />
        ) : (
          <>
            <InfoRow label="Motivo" value={MOTIVO_LABEL_UI[enc.motivoSemAssinatura] ?? enc.motivoSemAssinatura} />
            <InfoRow label="Observação" value={enc.observacao} />
          </>
        )}
        <InfoRow label="Registrado por" value={enc.usuarioNome} />
        <a href={downloadUrl} download={`Encerramento-${osNumero}.pdf`} style={{ display: 'inline-block', marginTop: 10, padding: '7px 14px', borderRadius: 8, border: '1px solid #1E3050', background: '#0C1828', color: '#9FB0C9', fontSize: 12, textDecoration: 'none' }}>
          ⬇ Baixar termo (PDF)
        </a>
      </div>
    </div>
  )
}

const MOTIVO_LABEL_UI: Record<string, string> = {
  cliente_ausente: 'Cliente ausente no momento',
  cliente_recusou: 'Cliente se recusou a assinar',
  outro: 'Outro motivo',
}

// ─── PÁGINA PRINCIPAL ─────────────────────────────────────────────────────────
export function OrdemServicoDetailPage() {
  const { id } = useParams<{ id: string }>()
  const osId = Number(id)
  const navigate  = useNavigate()
  const isMobile  = useIsMobile()
  const usuario: any = (() => { try { return JSON.parse(localStorage.getItem('atomtech_usuario') || '{}') } catch { return {} } })()
  const isAdmin   = usuario?.role === 'admin'

  const utils = (trpc as any).useUtils()
  const refresh = () => utils.os.byId.invalidate({ id: osId })

  const { data: os, isLoading } = (trpc as any).os.byId.useQuery({ id: osId }, { enabled: !!osId, staleTime: 0 })

  const [aba, setAba] = useState<'geral' | 'agendamentos' | 'diario' | 'checklist' | 'anexos' | 'encerramento'>('geral')
  const [showModalAg, setShowModalAg]               = useState(false)
  const [showModalMarco, setShowModalMarco]         = useState(false)
  const [showModalEncerramento, setShowModalEncerramento] = useState(false)
  const [mudandoStatus, setMudandoStatus]           = useState(false)

  const updateStatusMut = (trpc as any).os.updateStatus.useMutation({
    onSuccess: () => utils.os.byId.invalidate({ id: osId }),
    onError:   (e: any) => alert('Erro: ' + e.message),
    onSettled: () => setMudandoStatus(false),
  })

  // ⚠️ Todos os hooks ANTES dos early returns (Rules of Hooks)
  const { data: anexos = [] } = (trpc as any).os.anexo.list.useQuery(
    { ordemServicoId: osId },
    { staleTime: 30_000, enabled: !!osId },
  )
  const { data: checklist = [] } = (trpc as any).os.checklist.list.useQuery(
    { ordemServicoId: osId },
    { staleTime: 10_000, enabled: !!osId },
  )

  if (isLoading) return <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 300 }}><Spinner /></div>
  if (!os) return <div style={{ padding: 32, color: '#F85149', fontSize: 14 }}>OS não encontrada.</div>

  const cor = STATUS_COLOR[os.status] ?? '#9FB0C9'
  const totalMarcos  = os.marcos?.length ?? 0
  const marcosFeitos = os.marcos?.filter((m: any) => Number(m.concluido) === 1).length ?? 0
  const progresso    = totalMarcos > 0 ? Math.round((marcosFeitos / totalMarcos) * 100) : 0
  const handleIniciar = () => {
    if (!window.confirm('Iniciar execução desta OS?')) return
    setMudandoStatus(true)
    updateStatusMut.mutate({ id: osId, status: 'em_execucao' })
  }

  // Concluir sempre passa pelo termo de encerramento (assinatura ou motivo) —
  // disponível tanto de Em Execução quanto de Pendência.
  const handleConcluir = () => setShowModalEncerramento(true)

  // Pendência é um desvio no meio da execução (falta material, aguardando o
  // cliente etc.) — só sai de em_execucao, e volta pra lá quando resolvida.
  const handleMarcarPendencia = () => {
    if (!window.confirm('Marcar esta OS como pendência?')) return
    setMudandoStatus(true)
    updateStatusMut.mutate({ id: osId, status: 'pendencia' })
  }

  const handleRetomar = () => {
    if (!window.confirm('Retomar a execução desta OS?')) return
    setMudandoStatus(true)
    updateStatusMut.mutate({ id: osId, status: 'em_execucao' })
  }

  const handleCancelar = () => {
    if (!window.confirm('Cancelar esta OS?')) return
    setMudandoStatus(true)
    updateStatusMut.mutate({ id: osId, status: 'cancelada' })
  }

  const ABAS = [
    { id: 'geral',        label: '📋 Visão Geral' },
    { id: 'agendamentos', label: `📅 Agendamentos${os.agendamentos?.length ? ` (${os.agendamentos.length})` : ''}` },
    { id: 'diario',       label: `📓 Diário de Campo${os.notas?.length ? ` (${os.notas.length})` : ''}` },
    { id: 'checklist',    label: `✅ Checklist${(checklist as any[]).length ? ` (${(checklist as any[]).filter((i: any) => i.status !== 'pendente').length}/${(checklist as any[]).length})` : ''}` },
    { id: 'anexos',       label: `📎 Anexos${(anexos as any[]).length ? ` (${(anexos as any[]).length})` : ''}` },
    { id: 'encerramento', label: '📄 Encerramento' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>

      {/* ── HEADER ── */}
      <div style={{ padding: isMobile ? '12px 14px' : '14px 24px', borderBottom: '1px solid #1E3050', background: '#111D2E', flexShrink: 0 }}>

        {/* Linha 1: voltar + número + status */}
        <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 10 : 16, marginBottom: 10 }}>
          <button onClick={() => navigate('/ordens-servico')} style={{ padding: isMobile ? '6px 10px' : '6px 14px', borderRadius: 8, border: '1px solid #1E3050', background: '#1E305030', color: '#7488A8', cursor: 'pointer', fontSize: isMobile ? 13 : 12, flexShrink: 0 }}>←</button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2, flexWrap: 'wrap' }}>
              <span style={{ color: cor, fontFamily: 'monospace', fontSize: isMobile ? 13 : 16, fontWeight: 800 }}>{os.numero}</span>
              <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 20, background: cor + '18', color: cor, border: `1px solid ${cor}40`, whiteSpace: 'nowrap' }}>{STATUS_LABEL[os.status] ?? os.status}</span>
              {!isMobile && progresso > 0 && <span style={{ fontSize: 11, color: '#7488A8' }}>{marcosFeitos}/{totalMarcos} etapas · {progresso}%</span>}
            </div>
            <div style={{ color: '#C8D8EC', fontSize: isMobile ? 12 : 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {os.clienteNome ?? '—'}
              {!isMobile && servicoDaOS(os) && <span style={{ color: '#7488A8', fontWeight: 400, marginLeft: 8 }}>· {servicoDaOS(os)}</span>}
            </div>
            {isMobile && servicoDaOS(os) && (
              <div style={{ color: '#7488A8', fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{servicoDaOS(os)}</div>
            )}
          </div>

          {/* Pipeline de status — só desktop (pendência mapeia na posição de Em Execução, é um desvio dela) */}
          {!isMobile && (() => {
            const posicaoPipeline = os.status === 'pendencia' ? 'em_execucao' : os.status
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {['aberta', 'em_execucao', 'concluida'].map((s, i) => {
                  const ativo = posicaoPipeline === s
                  const passado = ['aberta', 'em_execucao', 'concluida'].indexOf(posicaoPipeline) > i
                  const c = os.status === 'pendencia' && s === 'em_execucao' ? STATUS_COLOR.pendencia : STATUS_COLOR[s]
                  return (
                    <div key={s} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      {i > 0 && <div style={{ width: 20, height: 1, background: passado ? c : '#1E3050' }} />}
                      <div style={{ width: 10, height: 10, borderRadius: '50%', background: (ativo || passado) ? c : '#1E3050', boxShadow: ativo ? `0 0 8px ${c}` : 'none' }} />
                    </div>
                  )
                })}
              </div>
            )
          })()}

          {/* Ações */}
          {(os.status === 'aberta' || os.status === 'em_execucao' || os.status === 'pendencia') && (
            <div style={{ display: 'flex', gap: isMobile ? 6 : 8, flexShrink: 0 }}>
              {!isMobile && (
                <button onClick={() => { setAba('agendamentos'); setShowModalAg(true) }} style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #58A6FF50', background: '#58A6FF18', color: '#58A6FF', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                  📅 Agendar
                </button>
              )}
              {os.status === 'aberta' && (
                <button onClick={handleIniciar} disabled={mudandoStatus} style={{ padding: isMobile ? '6px 12px' : '7px 14px', borderRadius: 8, border: `1px solid ${cor}60`, background: cor + '18', color: cor, cursor: 'pointer', fontSize: isMobile ? 11 : 12, fontWeight: 700 }}>
                  {mudandoStatus ? '⏳' : (isMobile ? '▶' : '▶ Iniciar')}
                </button>
              )}
              {os.status === 'em_execucao' && (
                <button onClick={handleMarcarPendencia} disabled={mudandoStatus} style={{ padding: isMobile ? '6px 12px' : '7px 14px', borderRadius: 8, border: `1px solid ${STATUS_COLOR.pendencia}60`, background: STATUS_COLOR.pendencia + '18', color: STATUS_COLOR.pendencia, cursor: 'pointer', fontSize: isMobile ? 11 : 12, fontWeight: 700 }}>
                  {isMobile ? '⏸' : '⏸ Pendência'}
                </button>
              )}
              {os.status === 'pendencia' && (
                <button onClick={handleRetomar} disabled={mudandoStatus} style={{ padding: isMobile ? '6px 12px' : '7px 14px', borderRadius: 8, border: '1px solid #58A6FF60', background: '#58A6FF18', color: '#58A6FF', cursor: 'pointer', fontSize: isMobile ? 11 : 12, fontWeight: 700 }}>
                  {isMobile ? '▶' : '▶ Retomar'}
                </button>
              )}
              {(os.status === 'em_execucao' || os.status === 'pendencia') && (
                <button onClick={handleConcluir} disabled={mudandoStatus} style={{ padding: isMobile ? '6px 12px' : '7px 14px', borderRadius: 8, border: `1px solid ${STATUS_COLOR.concluida}60`, background: STATUS_COLOR.concluida + '18', color: STATUS_COLOR.concluida, cursor: 'pointer', fontSize: isMobile ? 11 : 12, fontWeight: 700 }}>
                  {isMobile ? '✔' : '✔ Concluir'}
                </button>
              )}
              {isAdmin && (
                <button onClick={handleCancelar} disabled={mudandoStatus} style={{ padding: isMobile ? '6px 12px' : '7px 14px', borderRadius: 8, border: '1px solid #F8514960', background: '#F8514918', color: '#F85149', cursor: 'pointer', fontSize: isMobile ? 11 : 12, fontWeight: 600 }}>
                  {isMobile ? '✕' : '✕ Cancelar'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Progresso mobile */}
        {isMobile && progresso > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <div style={{ flex: 1, height: 4, background: '#1E3050', borderRadius: 2 }}>
              <div style={{ width: `${progresso}%`, height: '100%', background: cor, borderRadius: 2 }} />
            </div>
            <span style={{ fontSize: 11, color: '#7488A8', flexShrink: 0 }}>{marcosFeitos}/{totalMarcos} · {progresso}%</span>
          </div>
        )}

        {/* Abas — scroll horizontal no mobile */}
        <div style={{ display: 'flex', gap: 0, overflowX: 'auto', WebkitOverflowScrolling: 'touch' as any, scrollbarWidth: 'none' as any }}>
          {ABAS.map(a => (
            <button key={a.id} onClick={() => setAba(a.id as any)} style={{ padding: isMobile ? '6px 12px' : '7px 16px', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: isMobile ? 11 : 12, fontWeight: aba === a.id ? 700 : 400, color: aba === a.id ? cor : '#7488A8', borderBottom: aba === a.id ? `2px solid ${cor}` : '2px solid transparent', transition: 'all 0.15s', whiteSpace: 'nowrap', flexShrink: 0 }}>
              {a.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── CONTEÚDO ── */}
      <div style={{ flex: 1, overflowY: 'auto', padding: isMobile ? '14px 14px' : '20px 24px' }}>
        {aba === 'geral'        && <AbaVisaoGeral os={os} osId={osId} onRefresh={refresh} onShowModalMarco={() => setShowModalMarco(true)} />}
        {aba === 'agendamentos' && <AbaAgendamentos os={os} osId={osId} onRefresh={refresh} onShowModal={() => setShowModalAg(true)} />}
        {aba === 'diario'       && <AbaDiarioCampo os={os} osId={osId} onRefresh={refresh} />}
        {aba === 'checklist'    && <AbaChecklist osId={osId} osStatus={os.status} />}
        {aba === 'anexos'       && <AbaAnexos osId={osId} osStatus={os.status} />}
        {aba === 'encerramento' && <AbaEncerramento osId={osId} osNumero={os.numero} />}
      </div>

      {/* Modais */}
      {showModalAg          && <ModalAgendamento  osId={osId} onClose={() => setShowModalAg(false)}          onSuccess={refresh} />}
      {showModalMarco       && <ModalMarco        osId={osId} onClose={() => setShowModalMarco(false)}       onSuccess={refresh} />}
      {showModalEncerramento && <ModalEncerramento os={os} osId={osId} checklist={checklist as ItemChecklist[]} onIrChecklist={() => { setShowModalEncerramento(false); setAba('checklist') }} onClose={() => setShowModalEncerramento(false)} onSuccess={() => { utils.os.encerramento.get.invalidate({ ordemServicoId: osId }); refresh() }} />}
    </div>
  )
}
