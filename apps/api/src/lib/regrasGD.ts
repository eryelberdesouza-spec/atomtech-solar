// ═══════════════════════════════════════════════════════════════════
// Regras da geração distribuída usadas no payback (desde 14/12/2026)
//
// - Fio B (Lei 14.300/2022, GD II): % do componente TUSD Fio B cobrado
//   sobre a energia compensada — cronograma em shared.ts (75% em 2027,
//   90% em 2028, 100% a partir de 2029 como projeção conservadora).
// - ECR — Encargo Complementar de Recursos (Lei 15.269/2025, REN ANEEL
//   1.176/2026), a partir de 01/2027, sobre a energia compensada:
//      ECR/kWh = fator × (tarifa SCEE − % Fio B pago × Fio B)
//   Fator 52,4% = estimativa preliminar da ANEEL (Nota Técnica 192/2026);
//   o definitivo sai com o orçamento da CDE. Editável em Configurações.
// - Tarifa Hora Certa (aprovada pela ANEEL em 11/12/2026): NÃO entra no
//   cálculo — a Neoenergia ainda não tem preços/horários homologados.
//   Só é citada na observação do PDF.
//
// Valores-padrão: Neoenergia Brasília, B1 residencial convencional,
// "Tarifa de Aplicação" da REH 3.614/2026 (vigência 22/10/2026 a
// 21/10/2027), conjunto de dados "Componentes Tarifárias" da ANEEL
// (dadosabertos.aneel.gov.br, arquivo componentes-tarifarias-2026.csv):
//   TUSD 453,47 + TE 380,82 = 834,29 R$/MWh
//   TUSD_FioB 151,79 R$/MWh
//   SCEE: TUSD 453,47 + TE 52,23 = 505,70 R$/MWh
// ═══════════════════════════════════════════════════════════════════

export const REGRAS_GD_PADRAO = {
  tarifaSemImpostosKwh: 0.834290,
  tusdFioBKwh:          0.151793,
  tarifaSceeKwh:        0.505700,
  fatorEcrPct:          52.40,
  anoInicioEcr:         2027,
  simultaneidadePct:    20,
} as const

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// Percentual guardado como 20.00 (ou, em dado antigo, 0.20) → fração
const pctParaFracao = (v: number) => (v > 1 ? v / 100 : v)

/**
 * Parâmetros da GD para o motor financeiro.
 * As componentes tarifárias e o fator do ECR vêm das premissas ATUAIS da
 * empresa (regra regulatória, não premissa comercial congelada na proposta).
 * O consumo simultâneo vem da proposta; sem valor, da premissa da empresa.
 */
export function parametrosGD(premissas: any, dimensionamento?: any) {
  const p = premissas ?? {}
  const tarifa = num(p.tarifaSemImpostosKwh) ?? REGRAS_GD_PADRAO.tarifaSemImpostosKwh
  const fioB   = num(p.tusdFioBBt)           ?? REGRAS_GD_PADRAO.tusdFioBKwh
  const scee   = num(p.tarifaSceeKwh)        ?? REGRAS_GD_PADRAO.tarifaSceeKwh
  const fator  = num(p.fatorEcr)             ?? REGRAS_GD_PADRAO.fatorEcrPct
  const anoEcr = num(p.anoInicioEcr)         ?? REGRAS_GD_PADRAO.anoInicioEcr
  const simult = num(dimensionamento?.pctSimultaneidade)
    ?? num(p.fatorSimultaneidade)
    ?? REGRAS_GD_PADRAO.simultaneidadePct

  return {
    enquadramentoGD: 'GD2' as const,
    fioBPctTarifa:  tarifa > 0 ? fioB / tarifa : 0,
    sceePctTarifa:  tarifa > 0 ? scee / tarifa : 0,
    fatorEcr:       pctParaFracao(fator),
    anoInicioEcr:   anoEcr,
    pctInstantaneo: Math.min(1, Math.max(0, pctParaFracao(simult))),
  }
}
