// Pessoas que podem ser ESCOLHIDAS num lançamento, importação ou conciliação.
//
// `fin.pessoa.list` devolve também as inativas (a tela de Pessoas precisa
// delas). Os seletores usavam a lista inteira, e um cadastro inativo duplicado
// continuava escolhível: em 17/12/2026 dois lançamentos do Adinoelio foram
// criados no cadastro inativo (#474) depois da inativação, e o recibo saiu com
// o PIX antigo — o novo tinha sido gravado no cadastro ativo (#461).
//
// A inativa só aparece se já for a escolhida (lançamento antigo), marcada como
// "(inativo)" para quem estiver editando trocar pelo cadastro certo.
export function pessoasSelecionaveis<T extends { id: number; ativo?: any }>(
  pessoas: T[] | null | undefined,
  idAtual?: string | number | null,
): T[] {
  const atual = idAtual != null && idAtual !== '' ? Number(idAtual) : null
  return (pessoas ?? []).filter(p => p.ativo !== false && p.ativo !== 0 || p.id === atual)
}

export function rotuloPessoa(p: { nome: string; ativo?: any }): string {
  return p.ativo === false || p.ativo === 0 ? `${p.nome} (inativo)` : p.nome
}
