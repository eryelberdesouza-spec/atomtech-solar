// Qual serviço/contrato uma OS executa.
//
// A OS criada a partir de uma proposta quase nunca recebe título — e o mesmo
// cliente pode ter vários contratos em andamento ao mesmo tempo (caso real: Cienge,
// com SPDA, gerador e plataforma de nobreak abertos juntos). Sem isto o card
// mostrava só o nome do cliente e as OS ficavam indistinguíveis. O serviço já
// existe no contrato (`proposta.titulo_servico`); aqui ele vira o rótulo da OS.

type OSLike = {
  titulo?: string | null
  tituloServico?: string | null
  tipoProposta?: string | null
  propostaNome?: string | null
  numeroContratoExterno?: string | null
}

/** Descrição do serviço: título próprio da OS → serviço do contrato → "Sistema fotovoltaico". */
export function servicoDaOS(os: OSLike): string | null {
  const proprio = os.titulo?.trim()
  if (proprio) return proprio
  const doContrato = os.tituloServico?.trim()
  if (doContrato) return doContrato
  if (os.tipoProposta === 'fotovoltaico') return 'Sistema fotovoltaico'
  return null
}

/** Número do contrato (proposta) a que a OS pertence, quando houver. */
export function contratoDaOS(os: OSLike): string | null {
  return os.propostaNome?.trim() || os.numeroContratoExterno?.trim() || null
}

/** Texto usado na busca da lista de OS. */
export function textoBuscaOS(os: OSLike & { numero?: string | null; clienteNome?: string | null }): string {
  return [os.numero, os.clienteNome, os.titulo, os.tituloServico, os.propostaNome, os.numeroContratoExterno]
    .filter(Boolean).join(' ').toLowerCase()
}
