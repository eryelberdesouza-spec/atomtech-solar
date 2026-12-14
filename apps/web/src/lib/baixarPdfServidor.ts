// ═══════════════════════════════════════════════════════════════════
// baixarPdfServidor.ts — pede o PDF pronto para a API (Chrome headless)
//
// Motivo: com window.print(), quem escolhia o destino "Microsoft Print to PDF"
// recebia um PDF rasterizado (cada glifo virava um tile JPEG, sem fontes
// embutidas) e as hastes de l/I apareciam em negrito. Gerando na API o arquivo
// sai sempre vetorial, independente do que o usuário escolhe no diálogo.
// ═══════════════════════════════════════════════════════════════════

import { API_BASE } from './trpc'

/**
 * "PROP-AT-2026-11234 - GUSTAVO HENRIQUE CATISANE DINIZ.pdf". Só o código
 * não ajudava a achar o arquivo depois (pedido do usuário, 2026-12-14).
 * Tira caracteres que o Windows não aceita em nome de arquivo e limita o
 * tamanho; sem cliente, fica só o código, como antes.
 */
export function nomeArquivoDocumento(prefixo: string, numero: string, cliente?: string | null): string {
  const nome = String(cliente ?? '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim()
  return `${prefixo}-${numero}${nome ? ` - ${nome}` : ''}.pdf`
}

export async function baixarPdfDoServidor(
  html: string,
  filename: string,
  headerFooter?: { headerTemplate: string; footerTemplate: string; capaHtml?: string | null },
): Promise<void> {
  const token = localStorage.getItem('atomtech_token')

  const resp = await fetch(`${API_BASE}/pdf/render`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      html, filename,
      ...(headerFooter ? { headerTemplate: headerFooter.headerTemplate, footerTemplate: headerFooter.footerTemplate } : {}),
      ...(headerFooter?.capaHtml ? { capaHtml: headerFooter.capaHtml } : {}),
    }),
  })

  if (!resp.ok) {
    let detalhe = `HTTP ${resp.status}`
    try { detalhe = (await resp.json())?.error ?? detalhe } catch { /* corpo não-JSON */ }
    throw new Error(detalhe)
  }

  const blob = await resp.blob()
  if (blob.type !== 'application/pdf') throw new Error('Resposta não é um PDF')

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

// Mesmo endpoint de baixarPdfDoServidor, mas devolve os bytes em base64 em vez
// de disparar o download — usado quando o PDF precisa ser guardado no banco
// (ex.: termo de encerramento de OS) antes/sem baixar no navegador.
export async function gerarPdfBase64DoServidor(html: string, filename: string): Promise<string> {
  const token = localStorage.getItem('atomtech_token')

  const resp = await fetch(`${API_BASE}/pdf/render`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ html, filename }),
  })

  if (!resp.ok) {
    let detalhe = `HTTP ${resp.status}`
    try { detalhe = (await resp.json())?.error ?? detalhe } catch { /* corpo não-JSON */ }
    throw new Error(detalhe)
  }

  const blob = await resp.blob()
  if (blob.type !== 'application/pdf') throw new Error('Resposta não é um PDF')

  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error ?? new Error('Falha ao ler PDF gerado'))
    reader.readAsDataURL(blob)
  })
}

// Contrato + proposta aceita anexada em um único PDF (página "ANEXO" entre os
// dois). `anexo` é o mesmo formato devolvido por gerarHTML/gerarHtmlServico
// com { serverSide: true } — omitir gera só o contrato, sem anexo.
export async function baixarContratoDoServidor(
  contratoHtml: string,
  filename: string,
  anexo?: { bodyHtml: string; capaHtml?: string | null; headerTemplate?: string; footerTemplate?: string } | null,
): Promise<void> {
  const token = localStorage.getItem('atomtech_token')

  const resp = await fetch(`${API_BASE}/pdf/render-contrato`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ contratoHtml, filename, anexo: anexo ?? null }),
  })

  if (!resp.ok) {
    let detalhe = `HTTP ${resp.status}`
    try { detalhe = (await resp.json())?.error ?? detalhe } catch { /* corpo não-JSON */ }
    throw new Error(detalhe)
  }

  const blob = await resp.blob()
  if (blob.type !== 'application/pdf') throw new Error('Resposta não é um PDF')

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/**
 * Envia o contrato para assinatura eletrônica (ZapSign).
 *
 * Usa o MESMO HTML que gera o PDF baixado — o documento assinado é idêntico
 * ao que a equipe já confere hoje. O servidor é quem renderiza, converte em
 * base64 e fala com a ZapSign; o token nunca chega ao navegador.
 */
export async function enviarContratoParaAssinatura(
  propostaId: number,
  contratoHtml: string,
  nomeDocumento: string,
  anexo?: { bodyHtml: string; capaHtml?: string | null; headerTemplate?: string; footerTemplate?: string } | null,
): Promise<{
  token: string
  status: string
  signatarios: { nome: string; email: string | null; signUrl: string | null; status: string | null }[]
  avisos?: string[]
}> {
  const token = localStorage.getItem('atomtech_token')

  const resp = await fetch(`${API_BASE}/contrato/enviar-assinatura`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ propostaId, contratoHtml, nomeDocumento, anexo: anexo ?? null }),
  })

  if (!resp.ok) {
    let detalhe = `HTTP ${resp.status}`
    try { detalhe = (await resp.json())?.error ?? detalhe } catch { /* corpo não-JSON */ }
    throw new Error(detalhe)
  }
  return resp.json()
}
