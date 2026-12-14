// ═══════════════════════════════════════════════════════════════════
// itensCusto.ts — nomes e identificação dos itens de custo da proposta FV
// ═══════════════════════════════════════════════════════════════════
//
// Fonte única dos nomes (pricing.engine na criação; updatePrecificacao na
// edição). Renomeados em 2026-12-14 a pedido do usuário — dois itens se
// chamavam "projeto de engenharia" e eram coisas diferentes:
//   "Custo de Projeto de Engenharia" → "Projeto e Homologação"
//       (projeto para homologação na distribuidora; vem das premissas)
//   "Projeto de Engenharia"          → "Materiais e Ferramental de Instalação"
//       (campo da tela Editar, usado para material e ferramental da execução)
// Os nomes antigos continuam reconhecidos: propostas já criadas guardam a
// descrição antiga no banco e são regravadas com o nome novo ao salvar.
// A tela (apps/web, PropostaDetailPage) repete esta tabela.

export type TipoItemCusto =
  | 'kit' | 'instalacaoModulos' | 'instalacaoInversor'
  | 'homologacao' | 'administrativo' | 'materiais' | 'outro'

export const NOME_ITEM_CUSTO: Record<Exclude<TipoItemCusto, 'outro'>, string> = {
  kit:                'Custo de Material do Kit Fotovoltaico',
  instalacaoModulos:  'Instalação dos Módulos',
  instalacaoInversor: 'Instalação do Inversor',
  homologacao:        'Projeto e Homologação',
  administrativo:     'Custo Administrativo',
  materiais:          'Materiais e Ferramental de Instalação',
}

export function classificarItemCusto(descricao: string | null | undefined): TipoItemCusto {
  const d = (descricao ?? '').trim()
  const l = d.toLowerCase()
  if (l.includes('kit')) return 'kit'
  if (d.startsWith('Instalação dos Módulos')) return 'instalacaoModulos'
  if (d.startsWith('Instalação do Inversor')) return 'instalacaoInversor'
  if (d === 'Custo de Projeto de Engenharia' || d === NOME_ITEM_CUSTO.homologacao) return 'homologacao'
  if (d.startsWith('Custo Administrativo')) return 'administrativo'
  if (d === 'Projeto de Engenharia' || d === NOME_ITEM_CUSTO.materiais) return 'materiais'
  return 'outro'
}
