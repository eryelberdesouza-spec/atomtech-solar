// ═══════════════════════════════════════════════════════════════════
// Motor Financeiro — VPL, TIR, Payback, Fluxo de Caixa 25 anos
// Módulo puro — sem efeitos colaterais, testável de forma isolada.
// Lei 14.300/2022 — Fio B com transição tarifária GD1/GD2
// ═══════════════════════════════════════════════════════════════════

import type {
  FinancialInput,
  FinancialResult,
  FluxoCaixaAnual,
  Topologia,
  EnquadramentoGD,
} from '../shared'

import { getPctFioBAnual } from '../shared'

// ─── NEWTON-RAPHSON PARA TIR ──────────────────────────────────────────────────

export function calcularTIR(
  fluxos: number[],
  chutInicial = 0.5,
  precisao = 1e-8,
  maxIteracoes = 1000,
): number {
  let taxa = chutInicial

  for (let iter = 0; iter < maxIteracoes; iter++) {
    const vplAtual = fluxos.reduce(
      (acc, f, i) => acc + f / Math.pow(1 + taxa, i),
      0,
    )
    const dvpl = fluxos.reduce(
      (acc, f, i) => acc - (i * f) / Math.pow(1 + taxa, i + 1),
      0,
    )

    if (Math.abs(dvpl) < 1e-12) break

    const novaTaxa = taxa - vplAtual / dvpl

    if (Math.abs(novaTaxa - taxa) < precisao) {
      return novaTaxa
    }

    taxa = novaTaxa
  }

  return taxa
}

// ─── VPL SIMPLES ──────────────────────────────────────────────────────────────

export function calcularVPL(fluxos: number[], taxaDesconto: number): number {
  return fluxos.reduce(
    (acc, f, i) => acc + f / Math.pow(1 + taxaDesconto, i),
    0,
  )
}

// ─── PERDA DE EFICIÊNCIA POR TOPOLOGIA ───────────────────────────────────────

function getPerdaEficiencia(
  topologia: Topologia,
  premissas: FinancialInput['premissas'],
): number {
  return Number(premissas.perdaEficienciaAnualTradicional)
}

// ─── FIO B + ECR SOBRE A ENERGIA COMPENSADA ──────────────────────────────────
//
// A energia gerada pelo sistema solar tem dois destinos:
//   1. Consumo SIMULTÂNEO (pctInstantaneo): gerada e consumida no mesmo instante
//      → não passa pela rede → não paga Fio B nem ECR. Vale a tarifa cheia.
//   2. Energia INJETADA (1 - pctInstantaneo): vai para a rede e volta como
//      crédito → paga, por kWh compensado:
//      a) Fio B (Lei 14.300/2022, GD II): % do componente TUSD Fio B conforme o
//         cronograma (75% em 2027, 90% em 2028, 100% a partir de 2029 — projeção);
//      b) ECR — Encargo Complementar de Recursos (Lei 15.269/2025, REN ANEEL
//         1.176/2026), a partir de 2027:
//            ECR/kWh = fatorEcr × (tarifa SCEE − pctFioB × Fio B)
//         onde a tarifa SCEE é TE + TUSD sem a parcela "energia" da TE (o
//         benefício que hoje a CDE paga pelo consumidor-gerador).
//
// Os componentes entram como FRAÇÃO da tarifa sem impostos (fioBPctTarifa,
// sceePctTarifa) e são aplicados sobre a tarifa do ano da proposta (com
// impostos e inflação) — assim acompanham o reajuste e a carga tributária.
//
// ─────────────────────────────────────────────────────────────────────────────

// ─── MOTOR PRINCIPAL ──────────────────────────────────────────────────────────

export function calcularFinanceiro(input: FinancialInput): FinancialResult {
  const anos = input.horizonte ?? 25
  const anoBase = new Date().getFullYear()  // ano atual para referência do cronograma

  const {
    inflacaoEnergetica,
    taxaDescontoVpl,
    perdaEficienciaAnualTradicional,
    trocaInversorAnosTradicional,
    custoTrocaInversorTrad,
  } = input.premissas

  const taxaInflacao   = Number(inflacaoEnergetica) / 100
  const taxaDesconto   = Number(taxaDescontoVpl) / 100
  const perdaEfic      = Number(perdaEficienciaAnualTradicional) / 100
  // Microinversor tem garantia de 25 anos — não há troca no horizonte da análise
  const anoTroca       = input.topologia === 'microinversor' ? 0 : Number(trocaInversorAnosTradicional)
  const pctTroca       = Number(custoTrocaInversorTrad) / 100

  // ── Regras da GD ─────────────────────────────────────────────────────────
  const enquadramento: EnquadramentoGD = input.enquadramentoGD ?? 'GD2'
  const fioBPct   = Math.max(0, Number(input.fioBPctTarifa ?? 0))
  const sceePct   = Math.max(0, Number(input.sceePctTarifa ?? 0))
  const fatorEcr  = Math.max(0, Number(input.fatorEcr ?? 0))
  const anoEcr    = Number(input.anoInicioEcr ?? 2027)
  // GD I não paga Fio B e, em distribuidora com mercado ≥ 700 GWh/ano (caso da
  // Neoenergia Brasília), também não paga ECR.
  const aplicaEcr = enquadramento !== 'GD1'

  // Perfil de uso: consumo simultâneo × energia injetada
  const pctInst = Math.min(1, Math.max(0, Number(input.pctInstantaneo ?? 0.45)))
  const pctInj  = Number(input.pctInjetado ?? (1 - pctInst))

  // Tarifa total (base para o cálculo da economia bruta)
  const tarifaTotal = Number(input.tarifaInicialKwh)

  // Custo por kWh compensado, como fração da tarifa, num ano-calendário
  const custosCompensacao = (anoCalendario: number) => {
    const pctFioB  = getPctFioBAnual(anoCalendario, enquadramento)
    const fioB     = fioBPct * pctFioB
    const ecr      = aplicaEcr && anoCalendario >= anoEcr ? fatorEcr * Math.max(0, sceePct - fioB) : 0
    return { pctFioB, fioB, ecr }
  }

  // ── Fluxo de caixa ───────────────────────────────────────────────────────
  const fluxoCaixa: FluxoCaixaAnual[] = []
  const fluxosSimples: number[] = []

  let saldoAcumulado  = -input.investimentoTotal
  let saldoDescontado = -input.investimentoTotal
  let paybackSimples:    number | null = null
  let paybackDescontado: number | null = null

  // Ano 0 — investimento inicial (sem geração de economia ainda)
  // custoTrocaInversor = 0 no Ano 0; o investimento já consta em fluxoLiquido negativo
  fluxoCaixa.push({
    ano: 0,
    geracaoKwh: Number(input.geracaoAnualKwh.toFixed(0)),
    tarifa: Number(tarifaTotal.toFixed(4)),
    economiaAnual: 0,
    custoTrocaInversor: 0,
    fluxoLiquido: -input.investimentoTotal,
    saldoAcumulado: Number(saldoAcumulado.toFixed(2)),
    fluxoDescontado: -input.investimentoTotal,
    saldoDescontado: Number(saldoDescontado.toFixed(2)),
  })
  fluxosSimples.push(-input.investimentoTotal)

  let custoFioBAno1 = 0
  let custoEcrAno1  = 0

  for (let ano = 1; ano <= anos; ano++) {
    // Geração decresce com perda de eficiência anual
    const geracao = input.geracaoAnualKwh * Math.pow(1 - perdaEfic, ano)

    // Tarifa sobe com inflação energética
    const tarifa = tarifaTotal * Math.pow(1 + taxaInflacao, ano)

    // ── Fio B e ECR do ano corrente ───────────────────────────────────────
    const anoCalendario = anoBase + ano
    const c = custosCompensacao(anoCalendario)

    // kWh por perfil de uso neste ano
    const geracaoInst = geracao * pctInst   // consumido no momento da geração
    const geracaoInj  = geracao * pctInj    // injetado e compensado depois

    const custoFioBAnual = geracaoInj * tarifa * c.fioB
    const custoEcrAnual  = geracaoInj * tarifa * c.ecr
    if (ano === 1) { custoFioBAno1 = custoFioBAnual; custoEcrAno1 = custoEcrAnual }

    // Economia: parte simultânea vale a tarifa cheia; parte compensada
    // desconta o Fio B e o ECR
    const economia = geracaoInst * tarifa + geracaoInj * tarifa - custoFioBAnual - custoEcrAnual

    // Custo de troca do inversor corrigido pela inflação energética até o ano da troca
    // (o inversor será comprado no futuro — o preço sobe com a inflação)
    const custoTroca =
      anoTroca > 0 && ano === anoTroca
        ? input.investimentoTotal * pctTroca * Math.pow(1 + taxaInflacao, anoTroca)
        : 0

    // Fluxo líquido do ano
    const fluxoLiquido = economia - custoTroca
    saldoAcumulado += fluxoLiquido

    // Fluxo descontado
    const fatorDesconto  = Math.pow(1 + taxaDesconto, ano)
    const fluxoDescontado = fluxoLiquido / fatorDesconto
    saldoDescontado += fluxoDescontado

    // Payback simples
    if (paybackSimples === null && saldoAcumulado >= 0) {
      const saldoPrevio = fluxoCaixa[ano - 1].saldoAcumulado
      const fracao = Math.abs(saldoPrevio) / fluxoLiquido
      paybackSimples = Math.round((ano - 1 + fracao) * 12)
    }

    // Payback descontado
    if (paybackDescontado === null && saldoDescontado >= 0) {
      const saldoPrevio = fluxoCaixa[ano - 1].saldoDescontado
      const fracao = Math.abs(saldoPrevio) / fluxoDescontado
      paybackDescontado = Math.round((ano - 1 + fracao) * 12)
    }

    fluxoCaixa.push({
      ano,
      geracaoKwh:        Number(geracao.toFixed(0)),
      tarifa:            Number(tarifa.toFixed(4)),
      economiaAnual:     Number(economia.toFixed(2)),
      custoTrocaInversor: Number(custoTroca.toFixed(2)),
      fluxoLiquido:      Number(fluxoLiquido.toFixed(2)),
      saldoAcumulado:    Number(saldoAcumulado.toFixed(2)),
      fluxoDescontado:   Number(fluxoDescontado.toFixed(2)),
      saldoDescontado:   Number(saldoDescontado.toFixed(2)),
      custoFioB:         Number(custoFioBAnual.toFixed(2)),
      custoEcr:          Number(custoEcrAnual.toFixed(2)),
    })
    fluxosSimples.push(fluxoLiquido)
  }

  // VPL final
  const vpl = Number(saldoDescontado.toFixed(2))

  // TIR (Newton-Raphson)
  // Achado em 2026-09-25: o Newton-Raphson diverge pra valores absurdos
  // (bilhões de %) mesmo em fluxos de caixa nada exóticos — testado com
  // vários pares investimento/economia anual plausíveis, alguns convergem
  // bem (12-17% a.a.) e outros divergem catastroficamente sem nenhum aviso.
  // Sem limite, isso estourava a coluna `tir` (decimal(8,6), cabe até
  // ~99.999999 = 9999,9999% como fração) e quebrava a criação da proposta
  // com "Out of range value for column 'tir'". Em vez de grudar no limite da
  // coluna (armazenaria "9999,99%" como se fosse uma resposta válida), trata
  // como falha de cálculo — mesmo padrão já usado pra NaN/Infinity — porque
  // um TIR real de milhares por cento é tão inútil pra exibir quanto um
  // valor claramente divergido.
  let tir = 0
  try {
    tir = calcularTIR(fluxosSimples)
    const TIR_LIMITE = 50   // 5000% a.a. — generoso, mas bem abaixo do que já é divergência
    if (!isFinite(tir) || isNaN(tir) || Math.abs(tir) > TIR_LIMITE) tir = 0
  } catch {
    tir = 0
  }

  // Indicadores do primeiro ano (ano 1)
  const economiaAno1         = fluxoCaixa[1]?.economiaAnual ?? 0
  const rendimentoAno1Pct    = Number(((economiaAno1 / input.investimentoTotal) * 100).toFixed(2))

  // Premissas regulatórias usadas, guardadas no ano 0 do fluxo (vai para o
  // fluxo_caixa_json) — o PDF usa para escrever a observação com o fator certo.
  fluxoCaixa[0].regrasGD = {
    pctInstantaneo: pctInst, fatorEcr, anoInicioEcr: anoEcr, anoInicioFluxo: anoBase + 1,
    // frações da tarifa sem impostos — o PDF monta a simulação da conta com elas
    fioBPctTarifa: fioBPct, sceePctTarifa: sceePct,
  }

  // Fio B / ECR do ano 1 (para exibição)
  const pctFioBAno1          = getPctFioBAnual(anoBase + 1, enquadramento)
  const custoFioBMensalAno1  = custoFioBAno1 / 12

  // Comparativos de mercado (taxas históricas médias)
  const TAXA_POUPANCA   = 0.043   // ~4,3% a.a. (70% SELIC estimado)
  const TAXA_RENDA_FIXA = 0.074   // ~7,4% a.a. (110% CDI estimado)

  const comparativoPoupanca25a = Number(
    (input.investimentoTotal * Math.pow(1 + TAXA_POUPANCA,   anos)).toFixed(2),
  )
  const comparativoRendaFixa25a = Number(
    (input.investimentoTotal * Math.pow(1 + TAXA_RENDA_FIXA, anos)).toFixed(2),
  )

  return {
    economiaMensalAno1:        Number((economiaAno1 / 12).toFixed(2)),
    economiaAnualAno1:         Number(economiaAno1.toFixed(2)),
    paybackSimplesMeses:       paybackSimples ?? anos * 12,
    paybackDescontadoMeses:    paybackDescontado ?? anos * 12,
    vpl,
    tir,
    rendimentoPrimeiroAnoPct:  rendimentoAno1Pct,
    saldo25Anos:               Number(saldoAcumulado.toFixed(2)),
    fluxoCaixa,
    comparativoPoupanca25a,
    comparativoRendaFixa25a,
    // Detalhamento Fio B
    custoFioBMensalAno1:       Number(custoFioBMensalAno1.toFixed(2)),
    economiaMensalLiquidaAno1: Number((economiaAno1 / 12).toFixed(2)),  // já líquida do Fio B
    enquadramentoGD:           enquadramento,
    pctFioBVigente:            pctFioBAno1,
    custoEcrMensalAno1:        Number((custoEcrAno1 / 12).toFixed(2)),
    regrasGD: {
      pctInstantaneo: pctInst,
      fatorEcr,
      anoInicioEcr: anoEcr,
      fioBPctTarifa: fioBPct,
      sceePctTarifa: sceePct,
      anoInicioFluxo: anoBase + 1,
    },
  }
}

// ─── FORMATAÇÃO DO PAYBACK ────────────────────────────────────────────────────

export function formatarPayback(meses: number): string {
  const anos = Math.floor(meses / 12)
  const mesesRestantes = meses % 12

  if (anos === 0) return `${mesesRestantes} meses`
  if (mesesRestantes === 0) return `${anos} ${anos === 1 ? 'ano' : 'anos'}`
  return `${anos} ${anos === 1 ? 'ano' : 'anos'} e ${mesesRestantes} ${mesesRestantes === 1 ? 'mês' : 'meses'}`
}
