// ═══════════════════════════════════════════════════════════════════
// Anexos de lançamento (comprovante, boleto, nota fiscal…)
//
// O binário vai direto para a API (rota crua POST /fin/titulo/:id/anexo) e é
// servido por GET /fin-anexo/:id — mesmo padrão dos anexos da OS. Listar e
// remover passam pelo tRPC (fin.anexo.*).
// ═══════════════════════════════════════════════════════════════════

import { useRef, useState } from 'react'
import { trpc } from '../lib/trpc'
import { fmtDataHora } from '../lib/utils'
import { C, Btn, Select } from './ui'

const API_BASE =
  typeof window !== 'undefined' && window.location.hostname !== 'localhost'
    ? 'https://atomtech-solar-production.up.railway.app'
    : 'http://localhost:3001'

export const CATEGORIAS_ANEXO = [
  { value: 'comprovante', label: 'Comprovante de pagamento' },
  { value: 'boleto',      label: 'Boleto' },
  { value: 'nota_fiscal', label: 'Nota fiscal' },
  { value: 'recibo',      label: 'Recibo' },
  { value: 'contrato',    label: 'Contrato / orçamento' },
  { value: 'outro',       label: 'Outro' },
]
const ROTULO_CATEGORIA: Record<string, string> = Object.fromEntries(CATEGORIAS_ANEXO.map(c => [c.value, c.label]))

const ACEITOS = 'image/jpeg,image/png,image/webp,image/gif,application/pdf,.xml,application/xml,text/xml'
const LIMITE_MB = 15

function token(): string {
  return localStorage.getItem('atomfin_token') || localStorage.getItem('atomtech_token') || ''
}

export function urlAnexoFin(id: number, download = false): string {
  return `${API_BASE}/fin-anexo/${id}?token=${encodeURIComponent(token())}${download ? '&download=1' : ''}`
}

/** Envia um arquivo para o lançamento. Lança Error com a mensagem do servidor se falhar. */
export async function enviarAnexoFin(tituloId: number, arquivo: File, categoria: string, parcelaId?: number | null) {
  if (arquivo.size > LIMITE_MB * 1024 * 1024) throw new Error(`"${arquivo.name}" passa de ${LIMITE_MB} MB`)
  const fd = new FormData()
  fd.append('categoria', categoria)
  if (parcelaId) fd.append('parcelaId', String(parcelaId))
  fd.append('arquivo', arquivo)   // por último: o multer lê os campos de texto antes do arquivo
  const resp = await fetch(`${API_BASE}/fin/titulo/${tituloId}/anexo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token()}` },
    body: fd,
  })
  const json = await resp.json().catch(() => ({}))
  if (!resp.ok || !json.ok) throw new Error(json.error || `Falha ao enviar "${arquivo.name}" (HTTP ${resp.status})`)
  return json
}

/** Envia vários arquivos; devolve a lista dos que falharam (nome: motivo). */
export async function enviarAnexosFin(tituloId: number, arquivos: File[], categoria: string, parcelaId?: number | null) {
  const falhas: string[] = []
  for (const a of arquivos) {
    try { await enviarAnexoFin(tituloId, a, categoria, parcelaId) }
    catch (e: any) { falhas.push(e.message) }
  }
  return falhas
}

function iconeArquivo(mime: string) {
  if (mime?.startsWith('image/')) return '🖼'
  if (mime === 'application/pdf') return '📄'
  if (mime?.includes('xml')) return '🧾'
  return '📎'
}

function fmtTamanho(b: number) {
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`
  return `${(b / 1024 / 1024).toFixed(1)} MB`
}

const rotuloSecao = {
  color: C.textMuted, fontSize: 11, fontWeight: 700, textTransform: 'uppercase' as const,
  letterSpacing: '0.06em', margin: 0,
}

// ─── Seção completa (lista + envio) — usada na edição do lançamento ───────────

export function AnexosLancamento({ tituloId, parcelas = [], onMudou }: {
  tituloId: number
  parcelas?: { parcelaId?: number; numero: number }[]
  onMudou?: () => void
}) {
  const { data: anexos = [], isLoading, refetch } = (trpc as any).fin.anexo.list.useQuery({ tituloId })
  const remover = (trpc as any).fin.anexo.remover.useMutation()
  const [categoria, setCategoria] = useState('comprovante')
  const [parcelaId, setParcelaId] = useState('')
  const [enviando, setEnviando]   = useState(false)
  const [erro, setErro]           = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const parcelasExistentes = parcelas.filter(p => p.parcelaId)

  async function aoEscolher(files: FileList | null) {
    if (!files?.length) return
    setErro(''); setEnviando(true)
    const falhas = await enviarAnexosFin(tituloId, Array.from(files), categoria, parcelaId ? parseInt(parcelaId) : null)
    setEnviando(false)
    if (inputRef.current) inputRef.current.value = ''
    if (falhas.length) setErro(falhas.join(' · '))
    refetch(); onMudou?.()
  }

  async function excluir(a: any) {
    if (!confirm(`Remover o anexo "${a.nome}"? Esta ação não pode ser desfeita.`)) return
    setErro('')
    try { await remover.mutateAsync({ id: a.id }); refetch(); onMudou?.() }
    catch (e: any) { setErro(e.message ?? 'Erro ao remover') }
  }

  return (
    <div style={{ borderTop: '1px solid ' + C.border, paddingTop: 16, marginTop: 16 }}>
      <p style={{ ...rotuloSecao, marginBottom: 10 }}>📎 Anexos {anexos.length > 0 && `(${anexos.length})`}</p>

      {isLoading ? (
        <p style={{ color: C.textMuted, fontSize: 12 }}>Carregando…</p>
      ) : anexos.length === 0 ? (
        <p style={{ color: C.textMuted, fontSize: 12, margin: '0 0 10px' }}>
          Nenhum arquivo. Anexe comprovantes, boletos, notas fiscais ou recibos para deixar o histórico completo.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 12 }}>
          {anexos.map((a: any) => (
            <div key={a.id} style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px',
              background: C.bg, border: '1px solid ' + C.border, borderRadius: 8,
            }}>
              <span style={{ fontSize: 18 }}>{iconeArquivo(a.tipoMime)}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <a href={urlAnexoFin(a.id)} target="_blank" rel="noreferrer"
                   style={{ color: C.text, fontSize: 13, fontWeight: 600, textDecoration: 'none', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                   title={a.nome}>
                  {a.nome}
                </a>
                <div style={{ color: C.textMuted, fontSize: 11 }}>
                  {ROTULO_CATEGORIA[a.categoria] ?? a.categoria}
                  {a.parcelaNumero ? ` · parcela ${a.parcelaNumero}` : ''}
                  {' · '}{fmtTamanho(Number(a.tamanho))}
                  {' · '}{fmtDataHora(a.createdAt)}{a.usuarioNome ? ` · ${a.usuarioNome}` : ''}
                </div>
              </div>
              <Btn size="sm" variant="ghost" onClick={() => window.open(urlAnexoFin(a.id), '_blank')} title="Abrir">👁</Btn>
              <Btn size="sm" variant="ghost" onClick={() => window.open(urlAnexoFin(a.id, true), '_blank')} title="Baixar">⬇</Btn>
              <Btn size="sm" variant="ghost" onClick={() => excluir(a)} title="Remover anexo" disabled={remover.isLoading}>🗑</Btn>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 180px' }}>
          <Select label="Tipo do arquivo" value={categoria} onChange={e => setCategoria(e.target.value)} options={CATEGORIAS_ANEXO} />
        </div>
        {parcelasExistentes.length > 1 && (
          <div style={{ flex: '0 1 150px' }}>
            <Select label="Parcela" value={parcelaId} onChange={e => setParcelaId(e.target.value)}
                    placeholder="Todas / geral"
                    options={parcelasExistentes.map(p => ({ value: String(p.parcelaId), label: `Parcela ${p.numero}` }))} />
          </div>
        )}
        <input ref={inputRef} type="file" multiple accept={ACEITOS} style={{ display: 'none' }}
               onChange={e => aoEscolher(e.target.files)} />
        <Btn size="sm" disabled={enviando} onClick={() => inputRef.current?.click()}>
          {enviando ? 'Enviando…' : '📎 Anexar arquivo'}
        </Btn>
      </div>
      <p style={{ color: C.textMuted, fontSize: 11, margin: '6px 0 0' }}>
        PDF, imagem (JPG, PNG) ou XML de nota, até {LIMITE_MB} MB. O arquivo é salvo na hora, sem precisar clicar em Salvar.
      </p>
      {erro && <p style={{ color: C.danger, fontSize: 12, margin: '6px 0 0' }}>{erro}</p>}
    </div>
  )
}

// ─── Escolha de arquivos ANTES de o lançamento existir / da baixa ─────────────
// O envio acontece depois (quem usa chama enviarAnexosFin com o tituloId).

export function ArquivosPendentes({ arquivos, setArquivos, categoria, setCategoria, titulo = '📎 Anexos (opcional)' }: {
  arquivos: File[]
  setArquivos: (f: File[]) => void
  categoria: string
  setCategoria: (c: string) => void
  titulo?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div style={{ borderTop: '1px solid ' + C.border, paddingTop: 14, marginTop: 14 }}>
      <p style={{ ...rotuloSecao, marginBottom: 8 }}>{titulo}</p>
      {arquivos.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
          {arquivos.map((a, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: C.text }}>
              <span>{iconeArquivo(a.type)}</span>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
              <span style={{ color: C.textMuted }}>{fmtTamanho(a.size)}</span>
              <button onClick={() => setArquivos(arquivos.filter((_, j) => j !== i))}
                      style={{ background: 'none', border: 'none', color: C.danger, cursor: 'pointer', fontSize: 13 }}
                      title="Tirar da lista">✕</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <div style={{ flex: 1 }}>
          <Select label="Tipo do arquivo" value={categoria} onChange={e => setCategoria(e.target.value)} options={CATEGORIAS_ANEXO} />
        </div>
        <input ref={inputRef} type="file" multiple accept={ACEITOS} style={{ display: 'none' }}
               onChange={e => {
                 const novos = Array.from(e.target.files ?? [])
                 setArquivos([...arquivos, ...novos])
                 if (inputRef.current) inputRef.current.value = ''
               }} />
        <Btn size="sm" variant="ghost" onClick={() => inputRef.current?.click()}>📎 Escolher arquivo</Btn>
      </div>
    </div>
  )
}
