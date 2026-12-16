// ═══════════════════════════════════════════════════════════════════
// Simulação da conta de energia — antes × depois do fotovoltaico
//
// A preços de HOJE (tarifa da proposta, sem reajuste), com as regras da
// GD de 2027 e de 2029 em diante:
//  - consumo simultâneo (parte da geração usada na hora) não passa pelo
//    medidor como compra: não paga nada;
//  - o restante da geração é injetado e vira crédito; a energia compensada
//    por crédito paga Fio B (75% em 2027, 100% a partir de 2029) e ECR;
//  - créditos que sobram num mês abatem os meses seguintes;
//  - mínimo: paga-se o MAIOR entre o custo de disponibilidade e (energia
//    não compensada + Fio B + ECR) — sem cobrança dupla, conforme a área
//    técnica da ANEEL na regulamentação da Lei 14.300 (REN 1.059/2023);
//  - CIP (iluminação pública) não muda com o sistema; só entra se a fatura
//    de referência informar.
// O mês a mês roda 24 meses e usa o 2º ano, para o saldo de créditos
// já estar no regime normal (o 1º mês de operação começa sem créditos).
// ═══════════════════════════════════════════════════════════════════

// Frações da tarifa sem impostos — Neoenergia Brasília B1, REH 3.614/2026.
// Só usadas se a análise foi calculada antes de o motor guardar esses valores.
const FIO_B_PADRAO = 0.151793 / 0.834290
const SCEE_PADRAO  = 0.505700 / 0.834290

export const DISPONIBILIDADE_KWH: Record<string, number> = { monofasico: 30, bifasico: 50, trifasico: 100 }

export function tipoLigacao(tipoFornecimento?: string | null): { tipo: string; kwh: number; presumido: boolean } {
  const t = String(tipoFornecimento ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  if (t.includes('mono')) return { tipo: 'monof&aacute;sica', kwh: 30, presumido: false }
  if (t.includes('tri'))  return { tipo: 'trif&aacute;sica', kwh: 100, presumido: false }
  if (t.includes('bi'))   return { tipo: 'bif&aacute;sica', kwh: 50, presumido: false }
  // Sem a fatura não se sabe a ligação: usa a trifásica (maior mínimo), conservador
  return { tipo: 'trif&aacute;sica', kwh: 100, presumido: true }
}

export interface CenarioConta {
  energiaRedeKwh: number      // o que o cliente precisa da rede no mês
  compensadaKwh: number       // coberta por créditos
  naoCompensadaKwh: number    // comprada à tarifa cheia
  valorEnergia: number
  fioB: number
  ecr: number
  ajusteMinimo: number        // quanto o custo de disponibilidade acrescenta
  cip: number
  total: number
  minMes: number
  maxMes: number
}

export interface SimulacaoConta {
  consumoKwh: number
  tarifa: number
  antes: number
  cip: number
  disponibilidade: { tipo: string; kwh: number; presumido: boolean }
  simultaneidadePct: number
  fatorEcr: number
  creditoSobraKwhAno: number
  y2027: CenarioConta
  y2029: CenarioConta
}

export function simularConta(dim: any, regrasGD: any, fat?: any): SimulacaoConta | null {
  const tarifa = Number(dim?.tarifaUsada || 0)
  const geracaoAnual = Number(dim?.geracaoAnualKwh || 0)
  const consumoMedio = Number(dim?.consumoMedioMensalKwh || 0)
  if (!regrasGD || tarifa <= 0 || geracaoAnual <= 0 || consumoMedio <= 0) return null

  const ger: number[] = Array.isArray(dim?.geracaoMensalKwh) && dim.geracaoMensalKwh.length === 12
    ? dim.geracaoMensalKwh.map(Number) : Array(12).fill(geracaoAnual / 12)
  const cons: number[] = Array.isArray(dim?.consumoMensalReferencia) && dim.consumoMensalReferencia.length === 12
    ? dim.consumoMensalReferencia.map(Number) : Array(12).fill(consumoMedio)

  const simult   = Math.min(1, Math.max(0, Number(regrasGD.pctInstantaneo ?? 0.2)))
  const fatorEcr = Number(regrasGD.fatorEcr ?? 0)
  const fFioB    = Number(regrasGD.fioBPctTarifa ?? FIO_B_PADRAO)
  const fScee    = Number(regrasGD.sceePctTarifa ?? SCEE_PADRAO)
  const cip      = Number(fat?.cip || 0)
  const disp     = tipoLigacao(fat?.tipoFornecimento)
  const minimo   = disp.kwh * tarifa

  // créditos que sobram no ano (geração injetada além do que a rede precisaria)
  const sobraAno = ger.reduce((acc, g, i) => {
    const inst = Math.min(cons[i], g * simult)
    return acc + (g - inst) - (cons[i] - inst)
  }, 0)
  const cenario = (pctFioB: number): CenarioConta => {
    const encargo = fFioB * pctFioB + fatorEcr * Math.max(0, fScee - fFioB * pctFioB)
    let banco = 0
    const meses: any[] = []
    for (let i = 0; i < 24; i++) {
      const g = ger[i % 12], c = cons[i % 12]
      const inst = Math.min(c, g * simult)
      const rede = c - inst
      const inj = g - inst
      const usa = Math.min(rede, inj + banco)
      banco = banco + inj - usa
      const nao = rede - usa
      const valorEnergia = nao * tarifa
      const fioB = usa * tarifa * fFioB * pctFioB
      const ecr = usa * tarifa * (encargo - fFioB * pctFioB)
      const sub = valorEnergia + fioB + ecr
      const ajusteMinimo = Math.max(0, minimo - sub)
      if (i >= 12) meses.push({ rede, usa, nao, valorEnergia, fioB, ecr, ajusteMinimo, total: sub + ajusteMinimo + cip })
    }
    const media = (k: string) => meses.reduce((a, m) => a + m[k], 0) / 12
    return {
      energiaRedeKwh: media('rede'), compensadaKwh: media('usa'), naoCompensadaKwh: media('nao'),
      valorEnergia: media('valorEnergia'), fioB: media('fioB'), ecr: media('ecr'),
      ajusteMinimo: media('ajusteMinimo'), cip, total: media('total'),
      minMes: Math.min(...meses.map(m => m.total)), maxMes: Math.max(...meses.map(m => m.total)),
    }
  }

  const y2027 = cenario(0.75)
  const y2029 = cenario(1)
  const consumoKwh = cons.reduce((a, b) => a + b, 0) / 12
  return {
    consumoKwh, tarifa, antes: consumoKwh * tarifa + cip, cip, disponibilidade: disp,
    simultaneidadePct: simult * 100, fatorEcr, creditoSobraKwhAno: Math.max(0, sobraAno),
    y2027, y2029,
  }
}

const brl = (v: number) => 'R$&nbsp;' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const kwh = (v: number) => Math.round(v).toLocaleString('pt-BR') + '&nbsp;kWh'
const pct = (v: number) => Math.round(v).toLocaleString('pt-BR') + '%'

export function htmlSimulacaoConta(s: SimulacaoConta, economiaAno1?: number): string {
  const a = s.y2027, b = s.y2029
  const red = (c: CenarioConta) => s.antes > 0 ? (1 - c.total / s.antes) * 100 : 0
  const td = 'style="text-align:right;white-space:nowrap"'
  const linha = (rotulo: string, antes: string, v27: string, v29: string, sub = '') => `<tr>
      <td>${rotulo}${sub ? `<div style="font-size:9.5px;color:#999;margin-top:1px">${sub}</div>` : ''}</td>
      <td ${td}>${antes}</td><td ${td}>${v27}</td><td ${td}>${v29}</td></tr>`
  const temMinimo = a.ajusteMinimo > 0.005 || b.ajusteMinimo > 0.005
  const sobraTxt = s.creditoSobraKwhAno >= 1
    ? ` A gera&ccedil;&atilde;o supera o consumo: sobram cerca de ${kwh(s.creditoSobraKwhAno)} de cr&eacute;ditos por ano, que valem por 60 meses e cobrem aumentos de consumo, mas n&atilde;o viram dinheiro.`
    : ''

  return `
      <div style="margin-top:16px;break-inside:avoid;page-break-inside:avoid">
        <div class="section-sub">Simula&ccedil;&atilde;o da Conta de Energia</div>
        <table>
          <thead><tr>
            <th style="width:40%">M&eacute;dia mensal &middot; pre&ccedil;os de hoje</th>
            <th style="width:18%;text-align:right;white-space:nowrap">Sem solar</th>
            <th style="width:21%;text-align:right;white-space:nowrap">Com solar &middot; 2027</th>
            <th style="width:21%;text-align:right;white-space:nowrap">A partir de 2029</th>
          </tr></thead>
          <tbody>
            ${linha('Energia comprada da rede', `${kwh(s.consumoKwh)}<br>${brl(s.consumoKwh * s.tarifa)}`,
              `${kwh(a.naoCompensadaKwh)}<br>${brl(a.valorEnergia)}`, `${kwh(b.naoCompensadaKwh)}<br>${brl(b.valorEnergia)}`,
              `tarifa de ${brl(s.tarifa)}/kWh com impostos`)}
            ${linha('Energia compensada por cr&eacute;ditos', '&mdash;', kwh(a.compensadaKwh), kwh(b.compensadaKwh),
              `${pct(s.simultaneidadePct)} da gera&ccedil;&atilde;o considerada consumida na hora, sem passar pela rede`)}
            ${linha('Fio B sobre a energia compensada', '&mdash;', brl(a.fioB), brl(b.fioB), '75% do Fio B em 2027, 90% em 2028 e 100% a partir de 2029')}
            ${linha('ECR sobre a energia compensada', '&mdash;', brl(a.ecr), brl(b.ecr), 'Encargo Complementar de Recursos, desde janeiro/2027')}
            ${temMinimo ? linha('Complemento at&eacute; o m&iacute;nimo', '&mdash;', brl(a.ajusteMinimo), brl(b.ajusteMinimo),
              `custo de disponibilidade: ${s.disponibilidade.kwh} kWh (liga&ccedil;&atilde;o ${s.disponibilidade.tipo})`) : ''}
            ${s.cip > 0 ? linha('Ilumina&ccedil;&atilde;o p&uacute;blica (CIP)', brl(s.cip), brl(s.cip), brl(s.cip)) : ''}
            <tr>
              <td style="font-weight:700;color:#0E2040;border-top:2px solid #0E2040">Conta estimada</td>
              <td ${td.replace('"', '"font-weight:700;color:#0E2040;border-top:2px solid #0E2040;')}>${brl(s.antes)}</td>
              <td ${td.replace('"', '"font-weight:700;color:#2D9C4E;border-top:2px solid #0E2040;')}>${brl(a.total)}</td>
              <td ${td.replace('"', '"font-weight:700;color:#2D9C4E;border-top:2px solid #0E2040;')}>${brl(b.total)}</td>
            </tr>
            ${linha('Redu&ccedil;&atilde;o da conta', '&mdash;', `<strong>${pct(red(a))}</strong>`, `<strong>${pct(red(b))}</strong>`,
              'varia m&ecirc;s a m&ecirc;s com a gera&ccedil;&atilde;o')}
            ${linha('Faixa ao longo do ano', '&mdash;', `${brl(a.minMes)} a ${brl(a.maxMes)}`, `${brl(b.minMes)} a ${brl(b.maxMes)}`)}
          </tbody>
        </table>
        <p style="font-size:9px;line-height:1.45;color:#777;margin:8px 0 0;text-align:justify">
          <strong>Varia&ccedil;&otilde;es poss&iacute;veis:</strong>
          a conta muda m&ecirc;s a m&ecirc;s com a gera&ccedil;&atilde;o (chuva e nebulosidade reduzem a produ&ccedil;&atilde;o) e os cr&eacute;ditos de meses de sol abatem os meses seguintes.
          Usar mais energia durante o dia, enquanto o sistema gera, reduz a conta; concentrar o consumo &agrave; noite a aumenta.
          Reajustes anuais da distribuidora, bandeiras tarif&aacute;rias (que incidem sobre a energia comprada da rede), revis&atilde;o do fator do ECR (estimativa de ${(s.fatorEcr * 100).toFixed(1).replace('.', ',')}% da ANEEL) e a futura Tarifa Hora Certa alteram os valores.
          Aumento de consumo (ar-condicionado, ve&iacute;culo el&eacute;trico, novos equipamentos) eleva a conta.
          Paga-se sempre ao menos o custo de disponibilidade (${s.disponibilidade.presumido ? '30, 50 ou 100 kWh conforme a liga&ccedil;&atilde;o seja mono, bi ou trif&aacute;sica; sem a fatura, considerado 100 kWh' : `${s.disponibilidade.kwh} kWh, liga&ccedil;&atilde;o ${s.disponibilidade.tipo}`})${s.cip > 0 ? '' : ', al&eacute;m da ilumina&ccedil;&atilde;o p&uacute;blica e de outras cobran&ccedil;as da fatura, n&atilde;o inclu&iacute;das aqui'}.${sobraTxt}
          ${economiaAno1 ? `A economia usada no retorno do investimento (${brl(economiaAno1)}/m&ecirc;s no 1&ordm; ano) j&aacute; inclui o reajuste tarif&aacute;rio projetado; aqui os valores est&atilde;o a pre&ccedil;os de hoje.` : ''}
        </p>
      </div>`
}
