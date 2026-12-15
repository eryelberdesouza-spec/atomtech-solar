# CLAUDE.md — Contexto do projeto atomtech-solar

Monorepo da Atom Tech (engenharia: energia solar, mobilidade elétrica, infraestrutura elétrica, CFTV). Este arquivo é o contexto compartilhado entre máquinas (casa/escritório) — mantenha-o atualizado ao final de sessões relevantes.

## Apps e deploy

| App | Função | Deploy |
|-----|--------|--------|
| apps/api | Backend tRPC + Drizzle ORM + MySQL | Railway — auto-deploy no push (https://atomtech-solar-production.up.railway.app) |
| apps/web | **AGO — Atom Gestão Operacional** (propostas, clientes, OS; ex-"SIGECO Propostas") | Vercel — https://atomtech-solar-web.vercel.app |
| apps/financeiro | **AGF — Atom Gestão Financeira** (ex-"SIGECO Gestão") | Vercel — https://financeiro-two-mu.vercel.app |
| apps/eletropostos | **API — Atom Projetos e Implantação** (implantação de eletropostos: padrões de entrada p/ estações de recarga VE, DIS-NOR-030 R07 Neoenergia BSB; ex-"AGE") | Vercel — https://api-atomtech.vercel.app (projeto Vercel `api-atomtech`) · Backend Supabase próprio (ref `slabpszvuabkwzmqrmkp`, sa-east-1), independente do apps/api. Deploy via CLI: `cd apps\eletropostos && npx vercel --prod --yes` |
| apps/relatorio-energia | Serviço interno (FastAPI/Python) que gera o relatório mensal de gestão de energia solar em `.pptx` — extração de fatura + GDASH (visão IA) + textos analíticos (IA). Usado só via tela "Relatório Energia" do AGO (`apps/web`), nunca exposto direto ao usuário. | Railway, mesmo projeto do apps/api (`satisfied-love`) — https://relatorio-energia-production.up.railway.app. Deploy via CLI (sem GitHub auto-deploy): `cd apps\relatorio-energia && railway up . --path-as-root --service relatorio-energia --detach` a partir da raiz do monorepo, ou `railway up apps\relatorio-energia --path-as-root --service relatorio-energia --detach` |
| n8n/ | Bot WhatsApp (docs/prompt; o workflow vive no n8n do Railway) | — |

> Rebranding 2026-07-10: SIGECO → AGO/AGF. Os nomes de pastas, URLs e tabelas NÃO mudaram — só a marca visível (janelas, PWA, PDFs, telas).

- Deploy Vercel SEMPRE via CLI: `cmd /c "cd apps\financeiro && npx vercel --prod --yes"` (o botão Redeploy do dashboard reusa build antigo).
- **CUIDADO (constatado 2026-07-17 no PC escritório)**: `apps/web/.vercel/project.json` aponta para o projeto Vercel errado ("web", alias web-seven-pi-60). O projeto de produção real é **"atomtech-solar-web"**, que faz auto-deploy do `git push origin main`. Para o AGO web, `git push` basta; conferir depois se o asset novo chegou em https://atomtech-solar-web.vercel.app.
- API: `git push origin main` basta.
- Migrations: endpoints GET `/run-migration-*` na API do Railway.

## Regras de desenvolvimento críticas
- Rules of Hooks: NUNCA chamar hook React depois de early return.
- Verificar online (browser) antes de reportar como pronto.
- Drizzle/React Query/tRPC: seguir os padrões já existentes nos routers.
- **Ao verificar uma saída (PDF, export, arquivo), reproduzir o pipeline DO USUÁRIO** — não um equivalente conveniente. Ver a lição abaixo, que custou 3 rodadas de correção errada.

## Relatório de Energia (AGO) — serviço Python interno desde 2026-08-02

Gera o relatório mensal de gestão de energia solar (`.pptx`) a partir da fatura de energia
(Neoenergia) + export do GDASH. Migrado nesta data do repositório separado
`atomtech-relatorio-energia` (agora histórico/arquivado) para dentro do monorepo, já
validado com dados reais da Margran antes da migração.

**Fluxo**: AGO (`apps/web/src/pages/relatorios/RelatorioEnergiaPage.tsx`) → proxy
autenticado em `apps/api` (`POST /relatorio-energia/gerar`, mesmo padrão de autenticação
manual do `/pdf/render`) → serviço Python `apps/relatorio-energia` (FastAPI), protegido por
header `X-Internal-Secret` (env var `INTERNAL_SHARED_SECRET`, igual nos dois serviços
Railway). O serviço Python nunca é chamado direto do browser e não guarda nada — é
stateless, só gera o `.pptx` e devolve.

- `extract_conta.py`: regex sobre o texto da fatura (`pdftotext -layout`). Testado só com
  Neoenergia; outra distribuidora exige ajustar o parser.
- `extract_gdash.py`: visão computacional (Claude) sobre o PDF do GDASH (é imagem, sem texto).
- `generate_narrative.py`: textos analíticos por IA — os campos têm limite de caracteres
  explícito no prompt porque preenchem caixas de tamanho fixo no template `.pptx` (achado
  real: sem limite, o texto vaza da caixa no PowerPoint; ver histórico do repo).
- **Fatura sempre atrasa um ciclo em relação ao GDASH mais recente** (GDASH fecha o mês
  corrente rápido; a fatura do mesmo mês sai ~2-4 semanas depois). Ao gerar relatório de um
  mês fechado, use o export do GDASH mais novo disponível (traz os 3 meses anteriores no
  histórico) em vez de esperar um export exatamente daquele mês.
- Variáveis de ambiente do serviço Python: `ANTHROPIC_API_KEY`, `INTERNAL_SHARED_SECRET`.
  Variáveis do `apps/api`: `RELATORIO_ENERGIA_URL`, `INTERNAL_SHARED_SECRET` (mesmo valor),
  `RELATORIO_ENERGIA_RESPONSAVEL_TECNICO`, `RELATORIO_ENERGIA_LOCAL_EMISSAO`.

- **Mês com injeção zero (2026-10-29, Ana Claudia 08/2026)**: erro `could not convert string to float: 'None'`. O GDASH dizia "Injetado 0 kWh" (geração toda autoconsumida); o código fazia `gdash.injetada or fatura.injetada`, o zero caía no `or`, e a fatura — **2ª via da Neoenergia, sem as notas "Energia injetada no mes" / "Saldo para o proximo ciclo"** — não tinha o valor. Agora `resolver_injecao_saldo()` (`gerar_relatorio.py`) usa `is None`, o saldo vem da fatura ou da coluna "Saldo (kWh)" do GDASH (campo novo `saldo_kwh` no prompt de visão), e `fmt_*` devolvem "—" para campo ausente em vez de quebrar. Commit `6a0fa7e`. **Publicado e testado em 29/10** com os PDFs reais (POST direto em `/gerar` com o `INTERNAL_SHARED_SECRET` — o serviço não grava nada): saiu injetada 0, saldo 0, autoconsumo = geração 620,2 kWh, fatura R$ 595,06. Este PC **não tem Python**; para ver o PDF do GDASH, extrair a imagem com `pdf-lib` + `sharp` (bitmap RGB cru 1536×5064, sem filtro, ~23 MB — o Read recusa o PDF).
- **Card "Energia compensada" (slide 4) — corrigido, commit `1482533`, publicado e testado em 29/10** (Ana Claudia: card "-279 kWh"; 676 medido − 279 compensado = 397 faturado, bate com a fatura; a IA passou a citar a compensação no texto): o template usava `-{{ENERGIA_INJETADA_KWH}}` (injeção com sinal de menos). No caso da Ana Claudia saía "-0 kWh", mas foram **279 kWh compensados** de créditos anteriores. Agora é `{{ENERGIA_COMPENSADA_KWH}}`, vindo de `compensado_kwh` do GDASH (coluna "Compensado") com reserva na nota da fatura "ajuste na(s) função(ões) CAT de - N kWh" (`resolver_compensado()`). O template foi editado com `jszip` trocando só aquele `<a:t>` do `slide4.xml` (a linha "Energia injetada" da tabela continua `{{ENERGIA_INJETADA_KWH}}`). Obs.: o auto mode do Claude Code pode bloquear `railway up` (deploy em produção) — pedir autorização explícita ao usuário. Logo após o deploy o serviço devolve 502 por ~20s enquanto o container sobe; não é erro.
- **CLI da Railway neste PC**: `railway` não está no PATH do PowerShell (só no Git Bash, em `AppData\Roaming\npm`). Login que funcionou: `railway login --browserless` pelo Bash e o usuário aprovando o link `railway.com/activate?user_code=…` — abrir o painel da Railway não basta. O repo ficou linkado ao projeto `satisfied-love` / serviço `relatorio-energia`.

- **Fatura com senha ou em imagem (2026-11-23, caso Gustavo Diniz)**: erro `'NoneType' object has no attribute 'group'`. A **Neoenergia passou a mandar a fatura digital com senha = 5 primeiros dígitos do CPF/CNPJ do titular**; o usuário abriu e "salvou como PDF", o que gera PDF **só imagem** (pdftotext devolve vazio). Novo `src/ler_fatura.py`: tenta texto; se pedir senha, usa `CPF_CNPJ` que a API agora envia em `cliente_dados` (do cadastro do cliente); se o texto não tiver "NOME DO CLIENTE"/"LEITURA ATUAL" ou a regex falhar, lê por **visão (Claude)** devolvendo os mesmos campos. Falha vira `FaturaIlegivel` → HTTP 422 com mensagem para o usuário (sem CPF/CNPJ no cadastro, senha errada, imagem ilegível). Commit `d3c37b4`, **publicado em 23/11** (serviço + API). Testado em produção direto no `/gerar`: fatura em imagem do Gustavo → relatório completo, todos os campos conferidos com a fatura (11/2026, R$ 565,69, ciclo 05/10–04/11, faturado 446, medido 969, injetada/compensada 523, saldo 0); fatura com senha sem CPF → 422 com a mensagem certa. O caminho da senha **funcionou** em produção (o usuário gerou pela tela com a fatura original), mas revelou outro defeito:
- **Consumo medido zerado** (commit `c34d407`): a regra "dois maiores números depois de Energia Ativa" pegava 37.594 duas vezes — a linha de Energia Reativa tem leitura anterior 0,00 e por isso o "consumo" reativo repete a leitura atual. Agora usa valores **distintos** e descarta diferença ≥ 50% da leitura; sem leitura válida, `completar_dados()` usa o "Consumo" do GDASH. Conferido com o texto real da Ana (continua 676) e com o bloco do Gustavo nos dois jeitos de quebra de linha (0 → 969).
- **Desempenho "—" / 0,0%**: a usina do Gustavo **não tem estimativa configurada no GDASH** (card "Desemp. ∞ %", linha de estimativa zerada, meses anteriores 0%) — ajustar no GDASH. O relatório agora trata 0% com geração > 0 como "sem dado".
- `c34d407` publicado em 23/11 e testado: consumo medido 969, desempenho "—" em vez de 0,0%.
- **Mês seguinte inventado** (commit `040ecc2`, publicado e testado em 23/11: Dez/2026 sai "—"): no reteste a visão leu a barra parcial do mês corrente no gráfico do GDASH como o mês seguinte ("Dez/2026 733,7 kWh"; no teste anterior tinha saído 0 — não é determinístico). Como o mês seguinte nunca tem dado na data do relatório, `completar_dados()` zera geração/desempenho/economia dele para "—".

**Cadastro do cliente e histórico (desde 2026-08-02)**: não existe mais `clientes.json`.
O seletor de cliente na tela usa o cadastro real do AGO (`trpc.cliente.list`); dados
técnicos específicos do relatório (potência kWp, quebra do nome na capa) ficam na tabela
`cliente_energia_solar` (1:1 com `cliente`, via router `relatorioEnergia.config`) — se um
cliente ainda não tem essa config, a tela mostra um formulário inline antes de liberar a
geração. Responsável técnico e local de emissão **não** ficam por cliente — são as env vars
acima, porque na prática são sempre os mesmos.

Cada `.pptx` gerado fica salvo em `relatorio_energia_gerado` (BLOB no MySQL, mesmo padrão de
`os_anexo`) com `UNIQUE(cliente_id, referencia_mes)` — **regenerar o mesmo cliente/mês
substitui** a linha anterior, não duplica. A tela mostra os últimos 12 meses por cliente,
com link de download direto (`GET /relatorio-energia/historico/:id/download`) pros meses já
gerados, sem precisar rodar o pipeline de novo.

## Condição de fechamento — pagamento misto (2026-09-18)

As `condicao_comercial` de uma proposta são as **opções ofertadas** ao cliente. Faltava registrar o que foi **efetivamente combinado** — e o contrato escolhia uma delas por heurística ("a parcelada com mais parcelas"), sem ninguém decidir. Apareceu o caso do cliente que fecha pagando parte no cartão e parte em PIX.

- `condicao_comercial.de_fechamento` marca a condição efetiva (única por proposta; salvar substitui). Tipo `'misto'` quando há mais de uma forma. `parcela_pagamento.forma_pagamento` guarda a forma REAL da parcela e `grupo_forma` diz a que parte ela pertence (permite duas partes com a mesma forma). Migração: `GET /run-migration-condicao-fechamento`.
- Nas condições OFERTADAS, `meiosPagamento` segue sendo "meios aceitos" e os dois campos novos ficam nulos — nada mudou no que já existia.
- `proposta.salvarCondicaoFechamento` recebe partes `{forma, valor, numParcelas, prazoDias}`; parcelas seguintes de uma parte caem a cada 30 dias, e a divisão em centavos joga a sobra na última (1000/3 → 333,33 + 333,33 + 333,34).
- **O PDF da proposta EXCLUI a de fechamento** (`!c.deFechamento` nos dois geradores): o PDF segue reproduzindo o que foi apresentado ao cliente mesmo depois de fechado. Contrato e importação no AGF usam a de fechamento quando existe.
- **Armadilha achada ao testar**: a tabela do contrato repetia os dados bancários da Atom em TODAS as parcelas. Com forma única ninguém notava; com misto, as 12 parcelas de cartão apareciam com agência/conta/PIX, sugerindo depósito. Agora `FORMAS_COM_CONTA` limita conta bancária a pix/transferência/boleto. E `referenciaEvento` das parcelas de fechamento é chave interna (`fechamento_1_2`), não frase — montar "após da data de {desc}" com ela gerava "após da data de parcela 1/12".
- **Formas de recebimento único** (`FORMAS_RECEBIMENTO_UNICO` = cartão de crédito, cartão de débito, financiamento): quem parcela é o cliente junto ao terceiro e a Atom recebe o valor cheio de uma vez. Geram **UMA** linha em `parcela_pagamento` com o valor total da parte; o número de vezes vai em `parcelas_forma` e é **informativo** — o contrato escreve "em até 12x junto à operadora", não um cronograma de 12 cobranças. Antes disso o contrato listava 2ª a 13ª parcela de R$ 595,83 com prazos de 30/60/…/300 dias, como se fossem 12 obrigações a prazo perante a Atom.
- **Parcelamento no cartão pode ser COM ou SEM juros, e o sistema não guarda qual** — de propósito. O valor contratado entre Atom e cliente é o mesmo nos dois casos (a Atom recebe o valor cheio da operadora); juros, quando há, são do cliente com a administradora e não passam pela Atom. Registrar a parcela com juros faria o total do contrato deixar de bater com a proposta e com o que entra no AGF. Por isso **nunca dividir o valor da parte por N** (era o que a tela fazia: "12x de R$ 595,83") e o contrato traz a ressalva de que eventuais juros e encargos da operadora correm por conta exclusiva do CONTRATANTE e não alteram o valor contratado — texto que fica correto nas duas situações sem ninguém precisar marcar nada.
- **O modal "Gerar Contrato" não pergunta mais quando há fechamento**: as opções Cartão / Financiamento / PIX suprimem a tabela de parcelas e escrevem uma forma única — num misto PIX + cartão o contrato sairia como se fosse tudo cartão. Havendo `deFechamento`, o modal exibe um resumo em somente-leitura (descrição, cada parte com forma/parcelamento/prazo e valor, total) e o modo fica travado em `'padrao'`. Sem fechamento, as quatro opções continuam como antes. O rótulo de cada parte é montado a partir de `formaPagamento`/`parcelasForma`/`prazoDias` — `descricaoEvento` é chave interna (`fechamento_1_2`) e não serve de rótulo.

## Payback com Fio B e ECR (2026-12-15)

Até esta data o payback **não descontava Fio B nenhum**: o motor (`financial.engine.ts`) previa o desconto, mas nenhuma chamada passava `tusdFioB` — entrava zero, e a economia era geração × tarifa cheia. Agora toda chamada de `calcularFinanceiro` recebe `...parametrosGD(premissas, dimensionamento)` (`lib/regrasGD.ts`) — **ao criar uma chamada nova, não esquecer**.

- **Consumo simultâneo** (`dimensionamento.pct_simultaneidade`, editável em Parâmetros Técnicos; nulo = `premissas_config.fator_simultaneidade`, 20%): vale a tarifa cheia. O resto (injetado/compensado) paga:
  - **Fio B** (Lei 14.300, GD II): 75% em 2027, 90% em 2028, **100% de 2029 em diante** (decisão do usuário, conservador) — `CRONOGRAMA_FIO_B` em `shared.ts`;
  - **ECR — Encargo Complementar de Recursos** (Lei 15.269/2025, REN ANEEL 1.176/2026; **não** é estação de recarga), a partir de jan/2027: `fator × (tarifa SCEE − %FioB × FioB)`. Fator **52,4%** = estimativa preliminar da ANEEL (NT 192/2026), **atualizar em Configurações › Regras da GD quando sair o definitivo**.
  - Em 2027 isso tira ~38% do valor de cada kWh injetado.
- Componentes entram como **fração da tarifa sem impostos** e são aplicados sobre a tarifa da proposta (com impostos e inflação). Valores em `premissas_config` (`tarifa_sem_impostos_kwh`, `tusd_fio_b_bt`, `tarifa_scee_kwh`, `fator_ecr`, `ano_inicio_ecr`; migração `GET /run-migration-regras-gd-2027`, rodada em 15/12). Padrão = Neoenergia Brasília B1 residencial, REH 3.614/2026 (vigência 22/10/2026–21/10/2027), dados abertos ANEEL "componentes-tarifarias": TE+TUSD 0,83429; Fio B 0,15179; SCEE (TUSD + TE da linha SCEE) 0,50570 R$/kWh. **Atualizar no reajuste anual** (out/2027).
- Componentes e fator vêm das premissas **ATUAIS** mesmo nos recálculos de proposta antiga (regra regulatória, não premissa comercial congelada no snapshot).
- **Tarifa Hora Certa** (ANEEL, 11/12/2026): **fora do cálculo** — a Neoenergia ainda não tem tarifas homologadas; só citada na nota do PDF.
- Ano 0 do `fluxo_caixa_json` guarda `regrasGD` (simultaneidade, fator, ano do ECR). O PDF usa isso para: (a) a **nota "Premissas regulatórias"**, que só sai em análise calculada pelas regras novas — abaixo da tabela do fluxo de caixa (anos 13–25); sem fluxo, no fim da Análise Financeira; sem os dois, abaixo da Economia Estimada em Condições Comerciais (no fim da Análise ela empurrava o ano 12 do fluxo sozinho para outra página); (b) "Economia/Mês Est." do dimensionamento passa a ser a líquida da análise; (c) Redução da Conta sem fatura: antes = consumo × tarifa, depois = antes − economia. Proposta antiga reemitida sai igual a antes.
- Só **rascunhos** foram recalculados (`proposta.recalcularFinanceiroRascunhos`, admin, `simular: true` mostra antes/depois sem gravar). Enviadas mantêm os números até alguém editar o dimensionamento/precificação.
- Exemplo (AT-2026-12371, 63,6 kWp): payback 1a10m → 2a7m; economia R$ 9.460 → 6.565/mês.
- Verificação de PDF neste PC: não há poppler; renderizar páginas com `pdf-to-img` (instalar no scratchpad) e comparar md5 das páginas antes × depois.

## Geração estimada do FV — kit real e irradiação do Atlas (2026-11-11, commit `ff8c8ab`)

Queixa do usuário: 8 × 630 W saía 675 kWh/mês, "muito para este painel". Conferido e corrigido:
- **Bug do módulo 620 Wp**: `sizing.engine` lia `premissas.potenciaModuloPadrao` — campo que **não existe** nas premissas — e caía sempre em 620 Wp. kWp manual 5,04 virava ceil(5,04/0,62) = 9 módulos = 5,58 kWp (+11%). Também na criação com quantidade manual: a lista de equipamentos dizia 8 × 630, mas kWp e geração vinham do sistema dimensionado pelo consumo. Agora `SizingInput` tem `potenciaModuloWp` e `quantidadeModulosManual`, passados pela criação, pela prévia (`calculo.sizing`) e pelo `recalculate`.
- **Tabela de irradiação** trocada pelo CRESESB SunData (Atlas INPE 2017, estação Brasília 15,801° S, plano 16° N, média **5,47**). A antiga dizia seguir o Atlas mas tinha média 5,61 e janeiro de chuva (5,80) quase no pico. Isso distorcia o gráfico mensal e a análise financeira.
- `recalculate` em modo kWp tinha conta própria (5,6 × 78,5% fixos, todos os meses iguais) — agora usa o motor.
- **Referências para o caso 8 × 630 W (5,04 kWp), microinversor PR 78,5%**: AGO agora **658 kWh/mês** (jan 614, ago 794, nov 564). PVGIS (SARAH2 2005–2020, 14% perdas, 16° N — no PVGIS `aspect=180` é Norte) = 669. **Inmetro (ficha PBE) = 630** — o "kWh/mês" do registro é um valor padronizado de **125 kWh/mês por kWp**, igual para qualquer cidade (comparação entre módulos, não previsão local). O usuário usou o Inmetro como referência; se quiser bater com ele, o caminho é reduzir a taxa de desempenho nas premissas (≈75% dá ~630), não mexer na irradiação.
- Propostas já criadas **não foram recalculadas** — mudam só ao recalcular/editar o dimensionamento.

## Composição de preço FV — itens renomeados e edição corrigida (2026-12-14)

- **Dois itens chamados "projeto de engenharia"** eram coisas diferentes: o das premissas ("Custo de Projeto de Engenharia", R$ fixo) é o **projeto de homologação**; o do campo "Projeto de Engenharia (R$)" da tela Editar a equipe usa para **materiais e ferramental da execução**. Renomeados para **"Projeto e Homologação"** e **"Materiais e Ferramental de Instalação"**. Fonte única: `apps/api/src/lib/itensCusto.ts` (`classificarItemCusto`, `NOME_ITEM_CUSTO`); a tela repete a tabela. Nomes antigos continuam reconhecidos — o banco **não foi migrado**: a tela mostra o nome novo e a edição regrava com ele. Itens de custo **não saem no PDF** (só internos).
- **Bug de preço corrigido**: `updatePrecificacao` recalculava o custo total como kit + instalações + o campo "Projeto de Engenharia". **Projeto de homologação, custo administrativo e itens adicionais das premissas ficavam listados, mas saíam do preço** a cada edição. Além disso o campo abria preenchido com o valor da homologação (era o primeiro item com "projeto" no nome) e criava o item duplicado. Agora cada campo substitui os itens do seu tipo (zero remove), o kit só é atualizado, e o custo total é a **soma de todos os itens inclusos**, como na criação. **Efeito**: proposta antiga que for editada de novo pode subir de preço (passa a contar o que estava de fora).
- Edição ganhou campos **Projeto e Homologação** e **Custo Administrativo** (valores mudam conforme o porte), além de **Materiais e Ferramental**. Itens que a tela não edita aparecem como "outros itens das premissas" e entram no total.
- **Nome dos arquivos**: `nomeArquivoDocumento()` em `lib/baixarPdfServidor.ts` → `PROP-AT-2026-xxxxx - NOME DO CLIENTE.pdf` e `CONTRATO-…`. Remove caracteres proibidos no Windows e limita a 80 caracteres. O nome vale no navegador (`a.download`); o `Content-Disposition` da API continua sanitizado para ASCII e não é o que fica salvo.

## Sistemas híbridos/off-grid e itens do kit (2026-09-29)

- `dimensionamento.tipo_sistema` (on_grid/off_grid/hibrido) **já existia** no banco desde sempre, mas o `create` gravava `'on_grid'` fixo e nenhuma tela mostrava o campo. Agora é escolhido na Nova Proposta e editável em Parâmetros Técnicos. **Não entra no cálculo de geração** — é caracterização do arranjo.
- **Dois mundos que não se falam, de propósito**: `equipamento_proposta` é a lista TÉCNICA (composição do kit no PDF e no contrato); `item_custo_proposta` é o DINHEIRO (precificação). Itens adicionais são descritivos — o custo continua lançado na aba Precificação. Decisão do usuário em 2026-09-29, para não mexer no cálculo de margem que está estável.
- `equipamento_proposta.tipo` ganhou `'bateria'` e `'wallbox'`; nova coluna `capacidade_kwh` — **bateria se mede em energia armazenada (kWh), não em potência**, por isso campo próprio em vez de reaproveitar `potencia_wp` (que é W/Wp em todo o resto). Migração: `GET /run-migration-equipamento-bateria`.
- Mutations `adicionarEquipamento` / `atualizarEquipamento` / `removerEquipamento`. **Módulo e inversor não passam por elas** — alimentam o dimensionamento e continuam só em `updateDimensionamento`; `removerEquipamento` recusa esses tipos explicitamente.
- Híbrido/off-grid sem bateria cadastrada gera **aviso, não bloqueio**: "sistema preparado, bateria depois" é caso real.
- **Armadilha corrigida junto**: a tabela de equipamentos do PDF rotulava como "Inversor(es)" **tudo** que não fosse módulo — uma bateria sairia na proposta como inversor. Agora há mapa de rótulos (`LABEL_EQUIP_PDF`) e a especificação sai em Wp (módulo), kWh (bateria) ou kW (demais). Ao acrescentar tipo de equipamento, conferir SEMPRE os três lugares: tela, `gerarPdfBrowser.ts` e `LABEL_TIPO_EQUIPAMENTO` do contrato.

## Queda do bot de 05→07/10/2026 — RESOLVIDA (re-pareamento pelo dashboard do WAHA)

Sessão caiu ~05/10 14:35 UTC (WhatsApp derrubou o pareamento do lado do celular). Restart, redeploy e logout+QR por PNG não resolveram. **Voltou em 07/10 pelo dashboard do WAHA** (`<WAHA_URL>/dashboard`, login `admin` + `WAHA_DASHBOARD_PASSWORD`). Lições, na ordem em que custaram tempo:

- **PNG do QR pelo chat não funciona**: o WAHA rotaciona o QR a cada ~20s. Usar o dashboard, que mostra o QR ao vivo.
- **A API key do worker no dashboard fica no `localStorage` DO NAVEGADOR** — não é configuração do servidor. Configurar num navegador não vale para outro: cada pessoa que abrir o dashboard precisa clicar no **lápis (verde)** da linha WAHA e colar a `WAHA_API_KEY`. Sem isso o worker aparece "not connected" e "Sessions" vem vazia.
- **▶ Start numa sessão `FAILED` não faz nada** — o WAHA responde "Session is already running". Usar **↻ Restart** (para e inicia).
- A janela do QR dura **~2min40s** (`QR refs attempts ended`) e depois a sessão volta a `FAILED`. Deixar o celular já aberto em "Conectar um aparelho" ANTES de clicar Restart.
- O webhook do n8n sobreviveu ao logout/restart (`config` preservado) — não precisou refazer.

**SEGUNDA QUEDA no mesmo dia (07/10, fim da tarde)** — e aqui o diagnóstico mudou. Reparei pelo dashboard, e **a causa provável é humana**: o usuário levantou que o dispositivo pode ter sido **excluído acidentalmente** da lista de *Aparelhos conectados* do celular. Isso bate com o relato de 05/10 ("nenhum aparelho aparecia").

> **Avisar a equipe**: na lista de dispositivos conectados do WhatsApp da Atom há um **"Ubuntu · Chrome"**. É o bot. Removê-lo derruba o atendimento inteiro, e nenhuma correção técnica impede isso.

Eu havia levantado a hipótese de o WhatsApp estar **bloqueando cliente não oficial** (Baileys) e cheguei a propor migrar para a API oficial. Com a informação da exclusão acidental, essa hipótese perde força — **não repetir como se fosse diagnóstico fechado**. Fica anotada só como possibilidade se voltar a cair sem ninguém mexer no celular.

### O que foi investigado e DESCARTADO (não refazer)
- **Versão do WAHA defasada**: estava na mais recente (2026.9.2, de 02/10). Não era isso.
- **Região do servidor**: o CLAUDE.md dizia "Sudeste Asiático" e eu repeti como fato. Medindo latência, WAHA (0,65s) ≈ API (0,57s) ≈ n8n (0,58s). **A anotação provavelmente está desatualizada** — hipótese enfraquecida.
- **`WAHA_NOWEB_WA_VERSION=auto-web`** (aplicado 07/10): o log confirma que passou a buscar a versão corrente (`2.3000.1049587578`) no lugar da fixa (`...1045649367`). **A versão estava mesmo defasada e isso é causa conhecida de recusa de conexão — mas não era a causa daquele dia.** Vale manter.
- **`WAHA_RESTART_ALL_SESSIONS=True`** também aplicado (reinicia sessões STOPPED quando o container sobe; não cobre FAILED).
- **Não existe auto-restart para sessão FAILED** no WAHA — confirmado na documentação. É o que justifica o vigia abaixo.

### Limpezas ainda pendentes
- Planilha **Leads**: apagar a linha de teste "Teste Interno" / `556198050301`.
- n8n → Settings → n8n API: revogar as chaves **"Claude - ajuste bot OS"** (expira 05/11) e **"Claude — protecao bot"**.
- ~~Proposta AT-2026-10292~~ — documento cancelado na ZapSign e proposta arquivada em 07/10.
- **Workflow "Pesquisa de Satisfação" falha de hora em hora** (visto no painel do n8n: 47% de falha geral). Parte era o WhatsApp fora do ar; conferir se o número cai sozinho agora que a sessão voltou.

## Vigia da sessão do WhatsApp (07/10/2026)

`apps/api/src/services/monitorWhatsapp.ts`, iniciado no `app.listen`. A cada 5 min pergunta o status da sessão; se não for `WORKING`, tenta religar sozinho e confere de novo; se não voltar, abre alerta **crítico na tela inicial do AGO** (tabela `sistema_alerta`, migração `GET /run-migration-sistema-alerta`, exposto em `proposta.alertasSistema`).

- `SCAN_QR_CODE` é tratado à parte: religar não adianta, precisa de gente com o celular — o alerta diz isso com todas as letras em vez de tentar em silêncio, e lembra do "Ubuntu · Chrome".
- **Não avisa por WhatsApp de propósito**: quando o WhatsApp cai, é justamente o canal que não funciona.
- `sistema_alerta` (infra, aparece no AGO) é separada de `fin_alerta` (negócio, aparece no AGF).
- Existe porque a queda de 05/10 passou mais de um dia despercebida — o único monitor era tarefa que só roda com o Claude Code aberto num PC.

## Fuso horário — servidor rodava em UTC (corrigido 07/10/2026)

Relatório de recargas saía com data certa e **hora 3h adiantada**. O container roda em UTC e `toLocaleString('pt-BR')` **sem `timeZone`** formata no fuso do PROCESSO. Medido: servidor 17:43 GMT × 14:43 em Brasília.

- **Achado mais grave, silencioso**: `new Date().toISOString().slice(0,10)` usado como "hoje" em **13 lugares** devolve a data em **UTC sempre**. Entre 21h e meia-noite de Brasília o UTC já virou o dia seguinte → título lançado às 22h nascia com emissão de amanhã, OS concluída às 22h ficava com conclusão de amanhã, "vence hoje" comparava errado. **`toISOString` ignora `TZ`** — configurar o fuso NÃO resolve isso. Usar `hojeISO()` de `apps/api/src/lib/datas.ts`.
- `TZ=America/Sao_Paulo` no serviço `atomtech-solar`.
- **ACOPLAMENTO que quase virou regressão**: os horários das recargas vinham certos **por acidente** (lidos em UTC e exibidos em UTC, os erros se anulavam). Mudar só a exibição os quebraria. Fuso do servidor e formatação explícita têm que andar juntos.
- `GET /diagnostico/hora` mostra TZ do processo, hoje-no-Brasil × hoje-em-UTC. Usar antes de investigar qualquer queixa de horário.
- **PENDENTE DE CONFERÊNCIA**: gerar um relatório de recargas e verificar (a) rodapé batendo com o relógio e (b) horários das recargas iguais aos do arquivo da Moove. O (b) é o risco real.

## Bot WhatsApp — filtro de números internos (2026-10-06)

Nó **"É número interno?"** (IF, typeVersion 1) inserido entre o `Webhook` e o `É áudio?` no workflow `25veqbanGSjjhYVR`. Descarta mensagens de/para os telefones da equipe, para que os alertas de OS enviados pelo AGO (mesmo número do bot) não façam o n8n tratar resposta de colega como lead.

- `true` (interno) → **sem saída**, fluxo morre ali. `false` → segue para `É áudio?`, exatamente como antes.
- Lista comparada pelos **últimos 8 dígitos** — número BR pode chegar sem o nono dígito.
- **Armadilha que custou um teste sujo**: a expressão foi escrita com `\D` dentro de camadas de escape (bash → node → JSON) e chegou ao n8n como `/D/g`, que remove a letra "D" em vez de não-dígitos. O filtro não pegava nada e o fluxo rodou inteiro, registrando lead de teste. **Usar `[^0-9]` em vez de `\D`** em expressão n8n gerada por script.
- Verificado nos dois ramos: execução 4785 parou no filtro (só Webhook, Responder OK, filtro); a 4784 — ainda com o bug — provou que número externo percorre o fluxo completo.
- Editar via API (`PUT /api/v1/workflows/{id}`) com `settings` só `{executionOrder}`; `binaryMode` faz o PUT retornar 400. Depois, `POST /deactivate` + `/activate`.

## Assinatura eletrônica de contrato — ZapSign (2026-10-06, em produção)

Opção "✍️ Enviar para assinatura (ZapSign)" no modal **Gerar Contrato**. O PDF é baixado primeiro e o envio vem **depois**, de propósito: se a ZapSign falhar, o contrato já está na mão do usuário.

- `POST /contrato/enviar-assinatura` reusa `renderPdfContratoComAnexo` — o documento assinado é **byte a byte o mesmo** PDF que a equipe confere hoje. Não existe segundo gerador.
- **Signatários: cliente + os dois sócios.** Em cliente PJ quem assina é o **representante legal** (`cliente.nome_responsavel` / `responsavel_email`), mesma regra do preâmbulo. Sócios vêm de `empresa.rep1_*`/`rep2_*` — `rep1_email`/`rep2_email` foram criados nesta data só para isso.
- Convite: `send_automatic_email: true`, `send_automatic_whatsapp: false` — **o WhatsApp da ZapSign é cobrado à parte**. Desde 07/10 o card tem **"📲 Enviar por WhatsApp"** (só para o contratante): manda o link pelo **número do bot** via WAHA (`proposta.enviarLinkAssinaturaWhatsapp`), com o telefone pela mesma regra do envio (PJ → `responsavel_telefone`). Não depende de `WHATSAPP_ALERTAS_ATIVO`. Efeito colateral aceito: mensagem saída do número do bot **pausa o bot 24h naquele chat** — a conversa sobre o contrato fica com a equipe. O botão copiar continua.
- **Status sozinho via webhook (07/10)**: webhook da conta ZapSign (id **286241**, todos os eventos) → `POST /zapsign/webhook`, exigindo cabeçalho `X-Webhook-Secret` = `ZAPSIGN_WEBHOOK_SECRET` (var no Railway). O corpo **não é confiado**: só o `token` é usado para reler o documento direto na ZapSign (`sincronizarAssinatura`). Dispara a cada assinatura individual (`doc_signed`), recusa e exclusão. Remover: `DELETE /user/company/webhook/delete/` com `{"id": "286241"}`.
- **"✕ Cancelar envio"** (`proposta.cancelarAssinatura`): `DELETE /docs/{token}` na ZapSign — exclusão lógica **irreversível**, os links deixam de valer — e marca `cancelada = 1`. Bloqueado se já assinado por todos.
- `ZAPSIGN_API_TOKEN` no Railway (serviço `atomtech-solar`). `ZAPSIGN_API_URL` é opcional e serve para apontar ao sandbox (`https://sandbox.api.zapsign.com.br/api/v1`) — contas sandbox são **separadas** e têm token próprio.
- `GET /zapsign/diagnostico` (autenticado) valida o token com uma leitura, sem criar documento nem notificar ninguém. **Usar sempre antes de culpar o código**: foi assim que se descobriu, em minutos, que o primeiro token fornecido não autenticava (`403 API token not found`).
- Tabela `contrato_assinatura` (token, status, signatários). O "Atualizar status" do card continua como recurso manual caso algum aviso do webhook se perca. Migração: `GET /run-migration-assinatura-zapsign`.
- **Armadilha achada no primeiro envio real**: a ZapSign recusa o documento **INTEIRO** com "forneça um CPF válido" se **um** signatário tiver CPF errado. O CPF do rep1 cadastrado estava com um dígito trocado (`031.303.751-22`, inválido; correto `031.363.751-22`) — e esse número saía impresso em **todos** os contratos. Agora `cpfValido()` filtra: CPF que não passa no dígito verificador é omitido (o signatário assina igual) e a resposta traz aviso nomeando o cadastro errado. Lição: validar dado de cadastro antes de mandar para API de terceiro, e nunca deixar um campo opcional derrubar a operação toda.

## Checklist de execução da OS (2026-10-14)

Aba **✅ Checklist** na OS: cada item é ticado como **feito** (com valor medido quando o item tem unidade — V, A, Ω…) ou **não se aplica** (justificativa obrigatória), com foto opcional e registro de quem/quando. É a prova de execução e **sai no termo de encerramento** que o cliente assina.

- Tabelas `os_checklist_modelo` / `_modelo_item` (modelos) e `os_checklist_item` (itens da OS). Migração `GET /run-migration-os-checklist`. Router `os.checklist.*`.
- **Aplicar modelo COPIA os itens** para a OS — editar o modelo depois não muda OS em andamento nem termo assinado. O nome do modelo vira o `grupo`; itens avulsos ficam em "Itens avulsos".
- **Obrigatório em aberto bloqueia** `encerramento.criar` e `updateStatus('concluida')` (servidor) e desabilita o botão do modal. Item obrigatório de modelo **não se remove** (seria o atalho para furar o bloqueio) — o caminho é N/A com justificativa. Modelo inteiro só se remove enquanto nenhum item dele foi ticado. OS concluída/cancelada = checklist congelado.
- Foto do item = um `os_anexo` comum (mesma rota de upload) ligado por `anexo_id`; aparece também na aba Anexos.
- Modelos padrão em `apps/api/src/lib/checklistModelosPadrao.ts`, carregados pelo botão **"Carregar modelos padrão"** em Configurações › Checklists de OS (não duplica: compara pelo nome). Fotovoltaico é **dois modelos** — inversor string e microinversor — porque as verificações mudam (micro não tem Voc por string; tem cabo tronco CA e gateway comunicando). Decisões do usuário: aterramento/resistência/isolamento/Isc fora do FV; teste de recarga e corrente configurada do wallbox opcionais (cliente sem veículo não pode travar a OS); resistência de aterramento, termografia e quadro de cargas fora do modelo de infraestrutura — entram como avulso.
- **Armadilha de fuso evitada**: `concluido_em` é DATETIME gravado com `new Date()` do Node, não `NOW()` — o MySQL roda em UTC e o pool lê DATETIME no fuso do processo (Brasília), então `NOW()` voltaria 3h adiantado.
- Termo: com checklist passa de 1 página — `@page { margin: 12mm 0 }` + `@page :first { margin-top: 0 }` (a faixa do cabeçalho continua encostada no topo da 1ª), rodapé deixou de ser `position: fixed` e foi para o fim, junto da declaração e assinatura (`break-inside: avoid`).

- Aterramento/equipotencialização das estruturas voltou aos dois modelos de FV como obrigatório **sem medição** (ajuste do usuário, mesmo dia). Em produção os modelos já tinham sido carregados antes — o item foi incluído pela rota `modelo.salvar`. Lembrete: modelo carregado no banco **não** acompanha mudanças em `checklistModelosPadrao.ts`.

## Operacional no celular (2026-10-14)

A lista do celular (`OrdensServicoPage.tsx`, view `lista` + `isMobile`) era uma fila única por data de abertura, misturando concluídas/canceladas com as OS do dia. Agora segue a lógica do Kanban do computador: grupos por status na ordem das colunas, concluída/cancelada recolhidas por padrão (lembrado em `localStorage` `os_grupos_abertos`), busca abre todos os grupos. Cards de resumo viraram faixa de 1 linha no celular (em 2x3 comiam metade da tela) e tocar num deles abre e rola até o grupo.

## AGF — conciliação bancária (Etapa 2, 2026-10-20)

Diagnóstico que motivou (conferência linha a linha dos OFX jan–out × AGF, planilha local `conferencia-agf/`, fora do git): saldo do Sicoob no painel R$ 453 mil × R$ 25,9 mil no banco. Causas: (1) **mesmo dinheiro lançado duas vezes** — baixa manual da parcela da proposta + importador de OFX criando lançamento novo; (2) parcela baixada pelo valor cheio quando o cliente pagou em partes (limite de PIX); (3) pagamentos grandes não lançados; (4) lançamento na conta trocada; (5) datas com dia/mês invertidos; (6) painel ignorava `fin_transferencia` e somava movimentos anteriores ao saldo inicial.

- **Tela nova `/conciliacao`** (`ConciliacaoPage.tsx`, router `fin.conciliacao.*` em `conciliacao.router.ts`). Importar OFX **não cria lançamento**: cada linha vai para `fin_extrato_linha` (único por conta+FITID) e fica pendente até ser ligada (`fin_conciliacao`, N:N), virar lançamento, transferência ou ser ignorada. Migração: `GET /run-migration-fin-conciliacao`.
- A aba OFX da tela antiga de Extrato foi **desativada** (aponta para a Conciliação) — era a porta da duplicidade. A aba PDF continua.
- Sugestões por linha: já baixado no AGF (só vincula e corrige conta/data), parcela em aberto, **parcial** (divide a parcela; o resto fica em aberto no mesmo título/vencimento), **quitar com diferença** (desconto/retenção de imposto do cliente PJ), combinação de 2–3 parcelas, **duas linhas → uma parcela**, transferência entre contas próprias (cria `fin_transferencia`), regra.
- Pagador reconhecido por apelido aprendido (`fin_pessoa_alias`, gravado ao conciliar), CNPJ/CPF completo da descrição, **CPF mascarado do Sicoob** (`***.204.431-**` → dígitos do meio) e nome (≥2 palavras, uma não comum).
- Regras (`fin_extrato_regra`): "TARIFA COBRAN" já vem criada (no Sicoob a tarifa do boleto é debitada à parte). "Aplicar regras" lança todas de uma vez.
- `ofxParser` agora junta MEMO + NAME (no Sicoob o nome do pagador está no NAME e era descartado) e lê o saldo do banco (LEDGERBAL). **Trava**: arquivo do Inter na conta do Sicoob (ou vice-versa) é recusado — fonte de "conta trocada".
- **Saldo**: `lib/finSaldo.ts` (`calcularSaldos`) é a fonte única — saldo inicial + movimentos a partir de `fin_conta_bancaria.data_saldo_inicial` + transferências. Usado no painel, fluxo de caixa e conciliação. `data_saldo_inicial` fica **fora do schema Drizzle** de propósito (lida/gravada com SQL cru) para o `select()` não quebrar em banco sem a coluna. Usuário confirmou: saldos iniciais são de **01/01/2026**.
- Cada importação compara saldo do banco × AGF na data do OFX (cartão da conta mostra a diferença). Atenção: no **Inter o LEDGERBAL é o saldo do dia do download**, não do fim do período do arquivo.
- "Reabrir" desfaz o vínculo e devolve a linha à fila, mas **não estorna a baixa** da parcela (pode ter sido manual); transferência criada pela conciliação é apagada junto.
- `lib/finHelpers.ts` passou a abrigar `fmtDateISO`, `registrarAuditoria`, `verificarPeriodoAberto` (antes locais do fin.router).
- **20/10 em produção**: `data_saldo_inicial = 2026-01-01` gravada nas duas contas (sai do saldo o que é de 2024 no Inter) e OFX jan–20/out importados (Sicoob 1.290 linhas, 1.004 conciliadas sozinhas pelo FITID do importador antigo; Inter 580, 447). Fila: Sicoob 286 pendentes, Inter 133. Diferença AGF − banco em 20/10: Sicoob +R$ 416,9 mil, Inter −R$ 3,2 mil — o que sobra no AGF são lançamentos sem linha no extrato (duplicados/baixas indevidas), que a fila não mostra: vêm da planilha de conferência.
- Achado na importação: a transferência de R$ 750 (Inter→Sicoob, 02/01) estava na tabela de transferências **e** como recebimento no Sicoob — com o painel passando a contar transferências, aparece em dobro no Sicoob. Entra na limpeza.
- **Pendente — PONTO DE RETOMADA (22/10)**: usuário revisa a planilha de conferência preenchendo a coluna "Decisão". A planilha está no Google Drive: `H:\Meu Drive\1. ADMINISTRATIVO\5. CONTABILIDADE\BANCOS\Conferencia-AGF-x-extratos.xlsx` (abas Duplicados, Conta trocada, Data errada, Sobrando no AGF, Sem conta, Faltando no AGF; cada linha cita o nº do lançamento AGF `#id` = `fin_parcela.id`). Com as decisões: aplicar as correções (excluir duplicados = desativar título/estornar; trocar conta/data via `fin_parcela`; o que é "Faltando" se resolve pela fila da Conciliação) e conferir que saldo AGF = banco nas duas contas. Lembrar da transferência de R$ 750 em dobro (acima).
- **Refazer o cruzamento** depois das correções: `scripts/conferencia-agf/conferir.cjs` (só leitura; precisa `MYSQL_PROD_URL` com a URL pública do MySQL — `railway variables --service MySQL --kv` no projeto `satisfied-love` — e lê os OFX das pastas do Drive `…\BANCOS\SICOOB` e `…\BANCOS\INTER\2026`; ajustar `PASTAS` se a letra do Drive for outra no PC) → depois `node scripts/conferencia-agf/planilha.cjs` gera `conferencia-agf/Conferencia-AGF-x-extratos.xlsx` (pasta fora do git). OFX do Sicoob jun–out são os `extrato-conta-corrente-ofx-money_202610_*`; o arquivo `AGOSTO-2026.pdf` do Sicoob é na verdade julho.

### Conciliação — fila em grupos (20/11/2026, commit `349d1de`)
Queixa do usuário: tela "confusa e difícil" + erro `(intermediate value)…[a] is not a function` ao salvar Novo lançamento.
- **O erro**: `utils.fin.dashboard?.resumo?.invalidate?.()` — chamada opcional em proxy do tRPC compila para `.call()` no build minificado e quebra o proxy. **Nunca usar `?.` em `utils.*`/`trpc.*`.** Só quebrava em produção; no dev funcionava. O lançamento tinha sido gravado mesmo assim (título 1997).
- `fila` agora devolve por linha `pronta` (sugestão forte, sem concorrente a ≥12 pontos, não disputa parcela/linha com outra candidata, data não futura), `futuro` (Sicoob traz agendados com data futura) e `lancamentoSugerido` (do **histórico**: como linhas da mesma contraparte foram classificadas antes — títulos de proposta ficam fora; sem histórico, `sugerirCategoria` com casamento aproximado ao plano, ignorando categorias genéricas). Nova sugestão `historico` ("Como das outras vezes"), forte só se ≥2 usos e ≥80% no mesmo plano.
- Tela: grupos **Prontas / Escolher / Sem sugestão / Agendadas**, "Confirmar todas" sequencial com progresso (pula quem disputa o mesmo alvo), linha com uma ação principal + "Outras opções", Novo lançamento pré-preenchido com pessoa por `datalist`, Ignorar com motivos. Pendentes carregam até 600 de uma vez para os grupos contarem a fila toda.
- Produção em 20/11: Sicoob 141 prontas / 169 escolher / 43 sem / 1 agendada; Inter 57 / 67 / 9.
- **Manual para a equipe** (artifact): https://claude.ai/artifact/HzhyRHKVGrbxCPhA4TrKav — atualizar se a tela mudar.

### Lançamentos nov–dez/2026 pelos extratos (13/12/2026, commits `8aa9ac1`, `a24434b`)
Feito pelo Claude via API (`fin.conciliacao.*`), perguntando ao usuário em lotes numerados só o que tinha dúvida. Nov/dez zerados, exceto: Pix Caixa R$ 12.081,56 (17/11) e Impetus R$ 2.682,91 (10/12) — **processo judicial Impetus (pendência 2025), usuário vai definir o lançamento**; boleto NF 27437 R$ 311,84 (27/11, a confirmar); Ana Cláudia R$ 79,99 (09/11, usuário confere). Linhas de jan–out (Sicoob ~209, Inter ~115) ficaram para depois, junto com a planilha de conferência.
- **Categorias novas**: `2.7 Compras no Cartão de Crédito` (fatura/antecipação — antes ia para Empréstimos), `2.5.5 Verbas de Relacionamento` (refeições/mercado; usuário quer fixar um valor mensal no futuro), `4 SÓCIOS › 4.1 Distribuição de Lucros` (tipo TRANSFERENCIA = fora do DRE). Retiradas dos sócios ("RETIRADA SÓCIO", Pix "RET") = Distribuição de Lucros; os "PROLABORE" de jan/fev continuam em Salários (decisão do usuário). Débito "DÉB.CONV.DEMAIS EMPRESAS" do Sicoob = **cotas de consórcio** (2 de ferramentas ~R$ 177 + 1 de veículo ~R$ 1.300) → Consórcio, Seguros — mas o de R$ 2.569,03 em 11/12 era **fatura do cartão**. Todos os antigos foram reclassificados.
- **Sócios no Pix "RET" do Sicoob**: o apelido aprendido pela conciliação associava cada CPF mascarado ao sócio errado (lançamentos de out/nov corrigidos). Antes de atribuir uma retirada, conferir os dígitos do CPF mascarado contra o cadastro em `fin_pessoa`.
- `fin.planoContas.create/update` passou a aceitar `TRANSFERENCIA` (a tela já oferecia e o servidor recusava).
- **Venda financiada**: `fin.parcela.baixar` aceita `contaId: null` só com `formaPagamento: 'financiamento'` — a parte que o banco paga direto ao distribuidor fica sem conta, como o título do kit. Caso Elida (AT-2026-11325, Revolution Energia): R$ 18.750 = 13.473,94 (kit, sem conta) + 2 × 2.638,03 de serviço; antes estavam baixados no Sicoob sem entrar no banco.
- **LEMBRAR O USUÁRIO quando começar a revisão de jan–out/2026** (ele pediu em 13/12):
  1. Planilha `H:\Meu Drive\1. ADMINISTRATIVO\9. FUNCIONALISMO\Pagamentos Funcionários-2026.xlsx`, aba Pagamentos 2026, **linhas 34, 36, 56–62, 83, 84, 107–112** (um colaborador, mar/abr/jul): pagas na planilha, sem lançamento no AGF e sem linha de extrato pendente. Provável que estejam entre os títulos sem pessoa do importador antigo de OFX ("Importado via OFX") — procurar lá antes de lançar, para não duplicar.
  2. Linha 212 da mesma planilha é duplicata da 210 (o usuário corrige a planilha).
  3. Transferência de R$ 750 (Inter→Sicoob, 02/01) contada em dobro.
  4. Apelido antigo em `fin_pessoa_alias` que trocava os sócios no Pix "RET" — conferir/limpar.
  5. Deixados em aberto de propósito: processo Impetus (Pix Caixa R$ 12.081,56 em 17/11 e Impetus R$ 2.682,91 em 10/12), boleto NF 27437 R$ 311,84 (27/11), Ana Cláudia R$ 79,99 (09/11).
- Dezembro da planilha de funcionários lançado em 05/12 e 13/12 (títulos em aberto, plano Pagamento Prestadores, observação com o nº da linha). Método de trabalho: lançar o inequívoco e perguntar o resto em lotes numerados com data e sugestão; valor diferente do título → sempre perguntar.
- Padrões achados: cliente pagando pela conta de terceiro (e parcelado por limite diário de Pix), prestador recebendo em conta de parente ou de outra empresa — por isso nome/CPF do Pix nem sempre batem com o título e é preciso perguntar —, e **baixa manual feita no AGF sem linha de extrato**, que fazia o mesmo dinheiro contar duas vezes (um Pix ligado a dois títulos; parcela baixada no Sicoob que na verdade entrou no Inter).

## Responsável da proposta + alerta de vencimento por WhatsApp (2026-10-29)

Pedido do usuário: "muitas vezes perdemos os prazos". Proposta em rascunho/enviada vira `expirada` sozinha quando `data_validade` passa, e ninguém era avisado fora do painel.

- `proposta.responsavel_id` (coluna nova, separada de `usuario_id`/`created_by`, que seguem sendo "quem criou"). **Obrigatório** em `create`/`createServico` (`validarResponsavel`: usuário ativo da mesma empresa), editável em `updateDados` (modal "Editar Dados"), exibido no cabeçalho da proposta. `duplicate` herda do original; `clonar` usa quem clonou. Componente `components/ResponsavelPropostaSelect.tsx` (começa com o usuário logado; avisa se o escolhido não tem telefone).
- Decisões do usuário: antigas herdam quem criou (`COALESCE(usuario_id, created_by)` na migração); alerta às **9h**; status **rascunho e enviada**; destinatário **só o responsável** (a resposta veio ambígua — "9 horas" — e assumi o recomendado; fácil incluir admins).
- `services/propostaAlertaValidade.ts`: a cada 15 min, a partir das 9h de Brasília, propostas não arquivadas/não template com validade **amanhã** (tipo `vespera`) ou **hoje** (`dia`). Log/trava em `proposta_alerta_validade` com `UNIQUE(proposta_id, data_validade, tipo)` — restart não reenvia, prorrogar gera alerta novo. Respeita `WHATSAPP_ALERTAS_ATIVO`. Estados: enviada, falhou, sem_telefone, desativado. Servidor fora às 9h → sai quando voltar, no mesmo dia.
- **Deploy em duas etapas, de propósito**: o `select()` da proposta lê todas as colunas do schema Drizzle, então o código com `responsavelId` não pode chegar antes da coluna. Etapa 1 (`1081347`, só a migração `GET /run-migration-proposta-responsavel`), depois a migração rodada (29/10, com autorização do usuário: **291 propostas** receberam quem criou como responsável), depois a etapa 2 (`bd40c09`). **No ar desde 29/10 ~11h30**; o primeiro ciclo processou 1 alerta sem erro. O status de cada envio fica em `proposta_alerta_validade` (não conferido: o auto mode bloqueia leitura do banco de produção sem autorização).
- Lembrete do n8n: o alerta sai pelo número do bot. Responsável que não esteja na lista do nó "É número interno?" e responda ao alerta pode ser tratado como lead.

## Níveis de acesso — PROPOSTA AGUARDANDO SUA APROVAÇÃO

Ver **`docs/permissoes-proposta.md`**. Resumo do diagnóstico: os quatro perfis existem no cadastro e aparecem na tela com descrições, **mas quase nada é verificado no servidor** — só `empresa.update`, cancelar OS e gestão de usuários. O bloqueio do perfil Técnico é só no front (`App.tsx`/`Layout.tsx`): o navegador esconde o menu, a API não recusa. Um **Visualizador** cria e edita proposta, cliente e OS normalmente.

**Buraco mais sério encontrado**: o AGF está aberto para **qualquer usuário logado**, inclusive Técnico e Visualizador.

Seis decisões dependem do usuário (listadas no doc). Implementação proposta: tabela única `permissoes.ts` no servidor (`exigePermissao('proposta:editar')`), front consultando a mesma tabela, e **rodar primeiro em modo "só registra"** por alguns dias antes de bloquear de verdade.

## Alertas de alteração de OS por WhatsApp (2026-10-06; LIGADO desde 07/10)

**Ligado em 07/10** (`WHATSAPP_ALERTAS_ATIVO=true`), depois de três correções achadas no log de validação (`os_notificacao` com status `desativado`):
- **Nono dígito**: os 4 telefones da equipe estão no WhatsApp SEM o 9 (`556198050301`). O JID montado do cadastro (`5561998050301`) não chegaria a ninguém. Agora `resolverChatId()` pergunta ao WAHA (`/api/contacts/check-exists`) o JID real, com cache em memória — vale para qualquer envio a número BR.
- **Rajada**: upload de 10 fotos gerava 10 alertas em 30s. `notificarOsAgrupado()` junta fotos e marcos da mesma OS pelo mesmo autor numa mensagem ("incluiu 10 fotos"), após 60s sem novidade (máx. 3 min). Em memória: redeploy no meio da janela perde aquele alerta.
- **Cliente**: 52 de 68 OS são ligadas via proposta (sem `cliente_id` próprio) e a mensagem saía sem o cliente. Agora `COALESCE(p.cliente_id, o.cliente_id)`, como no `os.byId`.
- Teste (`os.testarAlertaWhatsapp`) confirmado no celular do Eryelber em 07/10.

Avisa **só quem está envolvido na OS** — técnico responsável e quem criou —, menos quem fez a alteração. Gatilhos: **criação da OS com técnico definido**, status, foto/anexo, marco concluído, agendamento (criação e mudança de status) e troca de técnico. Edição de texto solta **não** dispara.

**Gatilho de criação acrescentado em 07/10** depois de teste real do usuário (OS-2026-10009 com Guilherme) não notificar ninguém. A OS estava correta — os gatilhos é que cobriam só alterações POSTERIORES. Atribuir na criação era silencioso e atribuir depois avisava: incoerente, e justamente o aviso mais importante (a OS caiu no seu colo) era o que não saía. Na mesma rodada, a troca de técnico passou a avisar **também quem saiu** — senão a pessoa aparece numa obra que já não é dela. Isso exigiu `destinatariosPorIds()`: no momento do aviso o antigo responsável já não consta na OS, então a regra normal de destinatários nunca o encontraria.

- **Obstáculo que apareceu**: `tecnico_responsavel` era texto livre e a OS não registrava autor — não havia para quem enviar. Criados `ordem_servico.tecnico_responsavel_id` e `criado_por`; o campo de texto continua valendo (técnico terceirizado não é usuário e não recebe alerta). Na tela virou seletor de usuários com opção "Outro (digitar nome)", e o técnico passou a ser **editável no detalhe** (antes era só leitura). Migração: `GET /run-migration-os-notificacao`.
- Notificar é **efeito colateral**: tudo em try/catch, envio em background, sem `await` — nunca derruba a mutation que o usuário disparou.
- `WHATSAPP_ALERTAS_ATIVO` é o interruptor. Desligado, nada sai, **mas `os_notificacao` registra o que SERIA enviado** — é assim que se valida antes de ligar.
- `os.testarAlertaWhatsapp` manda UMA mensagem para o telefone de quem chamou, para testar sem incomodar a equipe.
- **Por que ficou desligado até 07/10**: o número é o mesmo do bot de atendimento. Mensagem enviada por ele volta ao n8n como `fromMe` → o workflow pausa o bot 24h naquele chat (o que, por acaso, até protege) — mas se passarem 24h sem alerta, um colega escrevendo para o número pode ser tratado como **lead**. Antes de ligar, acrescentar lista de números internos ignorados no n8n, o que exige **Personal API Key do n8n** (Settings → n8n API). **Não editar o workflow pelo canvas** — ver armadilha na seção do bot.
- Vars no Railway (`atomtech-solar`): `WAHA_URL`, `WAHA_API_KEY`, `WAHA_SESSION`, `WHATSAPP_ALERTAS_ATIVO=true`.
- **Ao incluir alguém na equipe**: o telefone dele precisa entrar também na lista do nó "É número interno?" do n8n, senão a resposta dele a um alerta é tratada como lead. A lista não foi conferida em 07/10 (sem chave da API do n8n à mão) — se um colega responder a um alerta e receber o menu de boas-vindas, o número dele está faltando ali.

## Preâmbulo dos contratos — qualificação única desde 2026-09-18

`apps/web/src/lib/contratoPartes.ts` é a definição **única** de como a Atom qualifica CONTRATANTE e CONTRATADA. Os dois geradores de contrato (`gerarContratoBrowser.ts` do fotovoltaico e `gerarContratoServicoBrowser.ts`) importam de lá — **nunca editar a qualificação dentro de um deles**, era exatamente assim que os textos divergiram.

- O contrato de serviço saía com um preâmbulo muito mais pobre: sem representante legal, sem e-mail, sem telefone, sem inscrição estadual. Num contrato de PJ (caso real: Cienge) o preâmbulo ficava quase vazio, inclusive do lado da Atom.
- `enderecoCliente`, `enderecoEmpresa` e `fmtDoc` estavam **duplicados idênticos** nos dois arquivos; agora vivem no módulo compartilhado. `fmtCnpj` do gerador de serviço virou alias de `fmtDoc`.
- **Cliente PJ tem representante legal** (`cliente.responsavel_cargo/_cpf/_email/_telefone`, migração `GET /run-migration-cliente-responsavel`; `nome_responsavel` já existia). São os dados de quem assina pela empresa — `email`/`telefone` do cliente seguem sendo os DA EMPRESA. Formulário só aparece para `tipoPessoa === 'juridica'`.
- Bloco de assinatura: CONTRATANTE PJ leva razão social + CNPJ acima da linha e nome/CPF do representante sob ela (antes a empresa "assinava" com o CNPJ no campo de CPF). No contrato de serviço, a CONTRATADA ganhou CNPJ e as linhas dos dois sócios, que não existiam.
- Campo vazio nunca vira rótulo órfão (helper `trecho()`), então cadastro incompleto só encurta a frase. **Sintoma de cadastro, não de código**: preâmbulo sem CNPJ do cliente = `cpf_cnpj` vazio no cadastro.

## PDFs de proposta (AGO) — geração no servidor desde 2026-07-26

**Como funciona hoje**: o AGO monta o HTML da proposta no cliente e envia para `POST /pdf/render` na API; o Chrome headless (puppeteer-core) renderiza e devolve o PDF **vetorial** pronto, que o navegador só baixa (`PROP-<numero>.pdf`). Não passa mais pelo diálogo de impressão. Se a API falhar, o front cai sozinho no fluxo antigo de `window.print()`.

- `GET /pdf/health` → mostra o Chromium detectado no container (diagnóstico rápido).
- Chromium instalado no **`apps/api/Dockerfile` E no `apps/api/nixpacks.toml`** (não ficou claro qual builder o Railway usa; em produção resolveu para `/usr/bin/chromium-browser`).
- `apps/web/src/lib/gerarPdfBrowser.ts` (solar) e `gerarPdfServicoBrowser.ts` (serviço) exportam o builder de HTML com opção `{ autoPrint: false }` e sinalizam `window.__PDF_READY__` quando o cálculo de rodapé termina — é o que o servidor espera antes de chamar `page.pdf()`.
- `page.pdf()` precisa de `preferCSSPageSize: true` para respeitar o `@page { size: A4; margin: 0 }`.
- **Ressalva de segurança**: o endpoint exige Bearer token, mas usa a mesma validação do resto da API — que só decodifica o payload do JWT **sem verificar assinatura** (o código marca como stub de dev). Como agora existe um endpoint que renderiza HTML no servidor, vale endurecer isso. Mitigação atual: toda requisição de rede do Chrome é bloqueada fora das origens do próprio AGO/API.

**LIÇÃO (2026-07-26) — antes de investigar QUALQUER queixa de formatação de PDF, checar o `Producer` do arquivo:**
- `Producer: "Skia/PDF ..."` + operadores `showText` = PDF vetorial do Chrome, saudável.
- `Producer: "Microsoft: Print To PDF"` + `paintImageXObject` = **rasterizado**. O driver do Windows converte a página em tiles JPEG (um por glifo), sem fontes embutidas. As hastes finas de `l`/`I` viram pixels sólidos e parecem negrito. **Nenhuma mudança de CSS/`@font-face` afeta isso** — a fonte nunca chega ao arquivo. Foram 3 rodadas "corrigindo" fonte à toa porque eu validava com Chrome headless enquanto o usuário salvava pelo driver do Windows.
- Diagnóstico: `pdfjs-dist` → `getDocument().getMetadata()` (Producer) + `getOperatorList()` (imagem vs texto).

**Armadilhas de paginação do Chrome** (custaram várias iterações em 2026-07-18): cabeçalho/rodapé que repetem por página exigem `<table>` com `thead`/`tfoot` e a tabela **não pode ter height fixo** (mata a fragmentação); `break-after: page` é **ignorado em `<table>`** — tem que ficar num `<div>` wrapper.

**Reescrita da paginação de proposta de serviço (2026-08-21)** — o truque de `thead`/`tfoot` acima foi ABANDONADO em `gerarPdfServicoBrowser.ts` (o de solar, `gerarPdfBrowser.ts`, ainda usa). Motivo: dentro da `<td>` gigante do doc-table, `break-inside: avoid` simplesmente **não é honrado**, e nenhuma matemática em JS prevendo limite de página funciona (outros blocos protegidos contra quebra empurram o conteúdo de forma acumulativa). Foram 6 rodadas de correção fracassadas antes de trocar a arquitetura.
- Agora: `gerarHtmlServico(data, { serverSide: true })` devolve `{ bodyHtml, capaHtml, headerTemplate, footerTemplate }`; a API usa `renderPdfComCapaSeparada()` — **duas** chamadas `page.pdf()` (capa full-bleed com margem 0; conteúdo com `displayHeaderFooter` nativo) unidas com **pdf-lib**. Necessário porque a margem reservada pro header/footer nativo vale pra TODA página de uma mesma chamada, o que cortaria a capa.
- Os templates de header/footer do Puppeteer renderizam **num contexto isolado** — não enxergam o `<style>` do documento, então precisam de estilo 100% inline.
- `@page { margin: 0 }` só pode existir na capa e no fallback antigo. No documento de conteúdo ele anula a margem reservada e o cabeçalho nativo passa a **sobrepor** o texto.
- A margem tem que ser **maior** que a altura do header/footer (hoje 86px/76px pra barras de 54px/48px). Igual = sem folga = texto cortado por baixo da barra por arredondamento de subpixel.
- Outras armadilhas achadas no mesmo dia, todas visíveis só nas páginas renderizadas: container **CSS Grid ignora `break-inside: avoid` herdado** do pai e fragmenta na borda do grid (trocar por flexbox); `<tfoot>` **repete em cada página** quando a tabela quebra (usar `display: table-row-group` quando for total final, não rodapé de continuação); tabela sem `break-inside: avoid` parte deixando **só a linha de títulos órfã** na página seguinte; e `line-height` apertado (1.2) faz a **tinta dos acentos maiúsculos** (o "Á") vazar acima da caixa da linha e ser pintada no rodapé da página ANTERIOR.

**PDF solar (`gerarPdfBrowser.ts`) — ajustes de 2026-08-21**: o espaçador antes das assinaturas era de `100mm` (10 cm), o que jogava as linhas de assinatura e os dados da Atom quase uma página abaixo do texto do aceite — reduzido pra `26mm`. As grades de assinatura e de contato viraram flexbox (mesma armadilha de CSS Grid descrita acima).

**RESOLVIDO em 2026-08-23 — PDF solar migrado pro header/footer nativo do Puppeteer**: a pendência acima (rodapé preso no meio da página quando uma seção transbordava, e cada bloco forçando página própria mesmo cabendo junto do anterior — sintoma relatado: "Condições Comerciais" descolada em AT-2026-08196) foi corrigida migrando `gerarPdfBrowser.ts` pro mesmo mecanismo já em produção no de serviço desde a rodada 7: `page.pdf({headerTemplate, footerTemplate})`, sem a tabela de repetição de `thead`/`tfoot` nem preenchimento medido em JS. `PropostaDetailPage.tsx` agora chama `gerarHTML(dados, {serverSide:true})` (retorna `{bodyHtml, capaHtml, headerTemplate, footerTemplate}`, mesmo formato do serviço) em vez da string única antiga. Caminho antigo (`window.print()`, fallback se a API cair) preservado sem mudança de comportamento — `gerarHTML` sem `serverSide` continua retornando a string HTML completa de sempre.

**Negrito nos textos editáveis (2026-10-23)**: os dois geradores de PDF sempre converteram `**texto**` em `<strong>` (em `renderTexto`, `renderListaLetras`, `renderListaNumerada` e no bloco de Considerações do solar) — faltava só o jeito de digitar. Componente `TextareaNegrito` (`components/ui/index.tsx`): botão **B** e **Ctrl+B** envolvem a seleção em `**…**`, e de novo removem. Usa `execCommand('insertText')` para o Ctrl+Z continuar funcionando e o `onChange` do React disparar normal (substitui `<textarea>` sem mudar a chamada). Negrito **não atravessa linha** no PDF, por isso seleção de várias linhas envolve cada linha à parte, fora do `- ` da lista. Aplicado nas 4 caixas de bloco da `PropostaDetailPage` e nas 2 de Configurações (Textos padrão e Modelos de bloco). A dica de Configurações prometia `_itálico_`, que nenhum gerador implementa — removida. **Cuidado conhecido**: linha inteira em negrito (≤60 caracteres) em Considerações/Garantias vira **subtítulo**, não frase em negrito.

**Dados do cliente no PDF (2026-09-10)**: capa ganhou linha com bairro + cidade/UF sob o nome, e o Resumo ganhou bloco com CPF/CNPJ, responsável, telefone, e-mail, endereço, bairro, cidade/UF e CEP — nos dois geradores. O cadastro completo **já chegava** ao gerador (`cliente.byId` faz `select()` sem projeção e o PropostaDetailPage passa em `dadosPdf.cliente`); só não era exibido. Campo vazio não gera rótulo, e sem bairro/cidade a linha da capa não sai (a margem de 12mm do nome vai pra linha nova via style inline).

**Armadilha de bloco atômico ao inserir conteúdo (2026-09-10)**: acrescentar altura numa página empurra blocos `break-inside: avoid` INTEIROS pra página seguinte. O bloco de dados do cliente fez o info-box do escopo (itens a-e) não caber mais, e a página do Resumo ficou 60% vazia. Correção: `break-inside: auto` **só** naquele bloco, que é longo — os itens dentro dele já são protegidos individualmente. Regra geral: bloco longo deve fluir; atômico só o que é curto e não pode partir (assinatura, linha de tabela, card).

**LIÇÃO DE VERIFICAÇÃO (2026-08-21)**: ao conferir PDF, ler o arquivo com o Read **sem** o parâmetro `pages` — isso devolve as **imagens renderizadas** das páginas. A extração só de texto sai na ordem correta e dá falsa confiança: escondeu por várias rodadas tanto o texto cortado sob o cabeçalho quanto o acento órfão. Todo defeito desta investigação só ficou óbvio olhando a imagem.

## Bot WhatsApp (Fases 1 e 2 COMPLETAS — em produção desde 06-07/07/2026)

**Infra** (projeto Railway `thriving-youthfulness`, d562f4ed-2cd6-44bf-9826-ad75985cf7e2):
- n8n: https://n8n-production-78aab.up.railway.app — workflow "AtomTech — Atendimento WhatsApp" (id 25veqbanGSjjhYVR, ~35 nodes, ATIVO)
- WAHA (gateway WhatsApp, engine NOWEB): https://courteous-celebration-production-e9ef.up.railway.app — API key e senhas nas variáveis Railway do serviço `courteous-celebration` (ler via `railway variables --service courteous-celebration`)
- Postgres + Redis no mesmo projeto. Redis guarda: `hist:{chatId}` (memória de conversa 24h, últimas 20 msgs), `pause:{chatId}` (handoff), `bot_sent:{msgId}` (dedup de eco)
- Sessão WhatsApp "default" = número fixo Atom Tech 556139781738; webhook evento `message.any` → n8n `/webhook/whatsapp`

**Fluxo**: lead novo → M1 com menu de setores (1 Comercial, 2 Financeiro, 3 Suporte Técnico, 4 Eletropostos→contatos Move 0800 444 1044, 5 Outro; "0" volta ao menu) → IA (Claude Haiku via credencial anthropicApi, system prompt em `n8n/system-prompt-atendimento.md`) conduz. Leads registrados em Google Sheets "AtomTech — Leads WhatsApp" via Service Account (credencial googleApi, sem expiração).

**Marcadores da IA** (interceptados, invisíveis ao cliente): `[LEAD_QUENTE] Serviço|Nome|CEP|Imóvel|Consumo|Prazo` → alerta ao Eryelber (556198050301@c.us); `[HANDOFF] Setor|Assunto` → pausa bot 24h + alerta; handoff Financeiro TAMBÉM alerta a BeeFinance (parceira financeira, 554797643403@c.us) — handoffs de Financeiro/Suporte exigem menu de confirmação do cliente antes.

**Regras operacionais**:
- Mensagens automáticas do WhatsApp Business (ausência/saudação) DESLIGADAS (são fromMe → pausam o bot).
- WhatsApp Web coexiste com o bot (validado 08/07). Responder cliente manualmente = pausa o bot 24h naquele chat; `#ativa` reativa.
- Se a sessão cair (`FAILED`): PRIMEIRO tentar só `POST /api/sessions/default/start` (sem logout — logout apaga as credenciais e força re-pareamento; um restart simples às vezes reconecta sozinho). Se ficar em `SCAN_QR_CODE` ou seguir `FAILED`: re-parear — logout → start → `GET /api/default/auth/qr?format=image` (header X-Api-Key) → abrir PNG e escanear.
- **Se aparecer erro `Connection Failure` (Baileys) em loop, logo após "logging in..."/"attempting registration..."**: NÃO é sessão/credencial — é o container do WAHA com estado de rede travado, impedindo qualquer conexão nova ou antiga com o WhatsApp. Restart de sessão (start/stop) e até logout+registro de dispositivo novo NÃO resolvem. **A correção é `railway redeploy --service courteous-celebration`** (reinicia o container inteiro; credenciais ficam salvas no volume, não se perdem) — pedir confirmação do usuário antes (ação de infra). Depois do redeploy, escanear QR de novo E **reconfigurar o webhook** (o redeploy zera `config` da sessão): `PUT /api/sessions/default` com body `{"config":{"webhooks":[{"url":"https://n8n-production-78aab.up.railway.app/webhook/whatsapp","events":["message.any"]}]}}`. Confirmado 2026-08-04: resolveu em minutos depois de 4 dias tentando só reconectar a sessão.
- Incidente 2026-07-13: sessão estava `FAILED` desde ~09/07 e ninguém percebeu por 4 dias (clientes sem resposta). Resolvido com re-pareamento no escritório. Mitigação: tarefa agendada `monitor-waha-bot-whatsapp` no Claude Code do PC do escritório checa a sessão a cada 2h (enquanto o app estiver aberto), tenta restart automático e alerta se precisar de QR.
- **IMPORTANTE — o monitor de 2h NÃO é 24/7**: tarefas agendadas no Claude Code só rodam enquanto o app está aberto no PC do escritório. Se o app ficar fechado por dias, o monitor simplesmente não executa nesse intervalo (confirmado no incidente de 2026-08-03: gap de 2 dias sem nenhuma execução). Não tratar a existência do monitor como garantia de detecção — ainda vale checar manualmente de vez em quando.
- **Incidente 2026-07-31 → 2026-08-04 (o mais longo até agora — 4 dias)**: às 22h de 31/07 a sessão entrou em loop de erro `stream:error code 503` seguido de `Connection Failure` em alta frequência. A princípio pareceu bloqueio do WhatsApp por comportamento automatizado (hipótese descartada depois) — 3 tentativas de reconexão em dias diferentes falharam identicamente, incluindo logout + registro de dispositivo novo do zero. **Diagnóstico correto só veio confirmando que WhatsApp Web e o app do celular continuavam funcionando normais** (descartou banimento de conta) — o problema era o container do WAHA (ver item do runbook acima). `railway redeploy` resolveu.
- Serviço WAHA hospedado na região "Southeast Asia" no Railway (não Brasil/US) — não confirmado se contribui pros travamentos de rede, mas é diferença notável a considerar se voltar a acontecer.

**Armadilhas conhecidas (n8n/WAHA)**:
- n8n é draft/publish: após PATCH via REST, fazer deactivate+activate para produção atualizar.
- IF node v1: operação é `equal` (não `equals`).
- HTTP nodes de sendText: usar bodyParameters (jsonBody manual quebra com `\n`).
- Todo node que envia sendText deve encadear Redis SET `bot_sent:{key.id}` (senão o eco pausa o chat).
- Números BR podem não ter o nono dígito no WhatsApp — resolver via `/api/contacts/check-exists`. Contatos podem chegar como `@lid`; número real em `payload._data.key.remoteJidAlt`.
- **Editar o workflow no n8n via mouse/canvas (Claude Code com controle de navegador) é frágil e arriscado**: já causou timeout de renderização e uma duplicação em massa de nó (centenas de cópias) por tecla perdida quando o seletor de arquivo nativo do Windows não abriu como esperado — revertido a tempo com Ctrl+Z, nada chegou a ser salvo. **Método seguro usado desde 2026-08-04**: gerar uma Personal API Key em n8n → Settings → n8n API (expira em dias, revogável), ler o valor gerado direto da tela (não dá pra ler clipboard/cookie do browser, isso é bloqueado), e editar o workflow via `GET`/`PUT` em `/api/v1/workflows/{id}` com header `X-N8N-API-KEY`. O `PUT` exige o body com `name`, `nodes`, `connections`, `settings` — e `settings` só aceita as chaves que o schema da API reconhece (`executionOrder` etc.); campos como `binaryMode` (que aparecem no export/JSON baixado da UI) fazem o `PUT` retornar 400. Depois do `PUT`, sempre `POST /deactivate` + `POST /activate` pra produção recarregar (mesma armadilha do PATCH já documentada acima).
- **Bug corrigido 2026-08-04 — bot mandava M1 (boas-vindas) mesmo quando a Atom Tech iniciava a conversa**: o nó "Lead novo?" decidia isso só pelo telefone já existir na planilha de Leads; se o contato nunca tinha sido lead, pulava direto pro envio do M1 sem nunca checar `Checar pausa`/`Bot pausado?` (que já era setado corretamente ao mandar mensagem manual). Corrigido reordenando o fluxo: `Buscar lead → Checar pausa → Bot pausado? → [não pausado] → Lead novo? → (registrar+M1 | IA)`. Agora toda mensagem, de lead novo ou existente, passa pela checagem de pausa antes de decidir o que fazer.
- **Regressão da correção acima, achada e corrigida no mesmo dia (2026-08-04)**: nós do Redis (`n8n-nodes-base.redis`, ex.: "Checar pausa") **substituem TODO o `$json` do item pelo resultado da própria consulta** — não preservam os campos anteriores do item (ex.: `telefone`, `nome`). Depois de inserir "Checar pausa" antes de "Lead novo?", o nó "Lead novo?" (que lia `{{ $json.telefone }}` — referência ambiente, não por nome) passou a ver `$json` = `{pausa: ...}`, sem `telefone` → sempre avaliava "vazio" → tratava TODO lead existente como novo e reenviava o M1 estático a cada mensagem (confirmado no execution trace do n8n, `/api/v1/executions/{id}?includeData=true`). Corrigido trocando a condição para `{{ $('Buscar lead').first().json.telefone }}` (referência explícita por nome de nó, como o resto do workflow já fazia). **Lição**: depois de inserir um nó Redis no meio de uma cadeia, qualquer nó downstream que use `$json.campo` (referência ambiente) em vez de `$('NomeDoNo').first().json.campo` (referência explícita) quebra silenciosamente — sempre conferir/trocar para referência explícita ao reordenar o fluxo.
- **Pesquisa de satisfação (2026-08-04)**: conversa "encerra" após 24h sem nenhuma mensagem de qualquer lado (e sem handoff pendente — checa `pause:{telefone}`). Novo workflow separado **"AtomTech — Pesquisa de Satisfação"** (id `lG6MQWfqVuY5G57D`, gatilho por hora) varre a planilha Leads, calcula inatividade via Redis `lastmsg:{telefone}` (novo — atualizado a cada mensagem recebida, ver nó "Atualizar ultima atividade" no workflow principal), manda a pergunta de 1 a 5, marca `status=pesquisa_enviada` na planilha (não repete) e seta `survey_pending:{telefone}` (ttl 48h). No workflow principal, a resposta do cliente é interceptada logo após "Extrair dados" (nós "Checar pesquisa pendente" → "É resposta de pesquisa?") — se houver pesquisa pendente, a resposta (qualquer texto, não só 1-5) vira notificação pro Eryelber + agradecimento ao cliente, sem passar pelo M1/IA.
- **Marcador `[ENCERRAR]` (2026-08-04)**: a IA (ver `n8n/system-prompt-atendimento.md` e o nó "Montar contexto") emite esse marcador quando o cliente sinaliza que o assunto foi resolvido (ex.: "já resolveu, obrigado") — dispara a pesquisa de satisfação NA HORA em vez de esperar as 24h de inatividade (nó "Processar resposta" detecta o marcador → ramo novo "Encerrar?" em paralelo a "Handoff?", a partir de "Salvar historico" → envia a mesma pergunta 1-5, marca `status=pesquisa_enviada` na planilha e `survey_pending` no Redis, igual ao fluxo das 24h). Nunca dispara junto com `[HANDOFF]` no mesmo turno (instrução no prompt).
- **Bug corrigido 2026-08-10 — áudio/imagem/documento recebido do cliente era ignorado silenciosamente, sem alertar ninguém**: mensagens com `hasMedia: true` chegam com `body` vazio; a checagem `body isNotEmpty` em "É mensagem própria?" jogava pro branch de "Resposta manual?" (que só trata `fromMe:true`), e o branch falso dessa era um beco sem saída — nada acontecia. Causou o caso real do cliente Élzio: 3 áudios na sexta-feira (11:28/11:30/16:12) só notados na segunda, porque ninguém foi avisado. **Não tem relação com "contato salvo na agenda"** (teoria inicial descartada) — confirmado no execution trace do n8n (`hasMedia:true, body:null`). Corrigido com um novo ramo "Mídia sem texto?" a partir do falso de "Resposta manual?": alerta o Eryelber na hora (nome + telefone) e responde ao cliente avisando que a equipe vai conferir manualmente.
- **Transcrição automática de áudio (2026-08-10)**: novo ramo "É áudio?" logo após o Webhook (`hasMedia && !fromMe && media.mimetype contains 'audio'`) — baixa o arquivo do WAHA via domínio público (`media.url` vem como `http://localhost:8080/...`, precisa trocar pelo domínio público do WAHA antes de baixar — `localhost` só resolve dentro do próprio container), renomeia pra `audio.ogg` (**a extensão original do WAHA, `.oga`, é rejeitada pela API do Groq/Whisper** — só aceita `flac/mp3/mp4/mpeg/mpga/m4a/ogg/opus/wav/webm`), transcreve via Groq Whisper (`whisper-large-v3`, `language: pt`, credencial `httpHeaderAuth` "Groq API (Whisper)" id `NE0ce3h9knsm81Y9`) e injeta o texto transcrito no lugar do `body` vazio antes de reentrar no fluxo normal — dali pra frente o áudio é tratado exatamente como uma mensagem de texto (IA responde, ou fica pausado se humano já assumiu, etc.). **Fallback**: se o download ou a transcrição falharem (`onError: continueRegularOutput` nos dois nós HTTP) ou a Groq devolver texto vazio, cai automaticamente no ramo "Mídia sem texto?" acima (alerta manual) — testado e confirmado, nunca fica em silêncio. Testado em produção com 2 áudios reais, transcrição correta nos dois. Mídia sem áudio (imagem, documento, vídeo) continua só no alerta manual — OCR/leitura de imagem fica pra outra hora se for necessário.
- Arquivos de mídia do WAHA (`/tmp/whatsapp-files/...`) **não ficam no volume persistente** — somem em restart/redeploy do container e não são recuperáveis depois. Baixar assim que a mensagem chega, nunca depois.

## AGF — notas técnicas importantes

- **Confirmar direto do comprovante (28/11/2026, `54431e8`)**: a janela do comprovante (`gerarComprovantePdf`, parâmetro `acaoBaixa`) e o modal que a gera têm "✓ Confirmar pagamento/recebimento" quando a parcela está em aberto. A janela manda `postMessage({tipo:'agf-baixar', parcelaId})` ao `opener` e se fecha; `TabLancamentos` escuta e abre o `ModalBaixa` da linha (conta/data/forma continuam sendo pedidas). O navegador do Claude bloqueia popups — para testar, devolver um iframe no `window.open` e bloquear o `fetch` do logo, que fica pendurado no painel.

- **mysql2 devolve colunas DATE como objeto `Date`, não string** (mesmo com drizzle `date()` sem `mode` explícito). `String(dateObj).slice(0,10)` corrompe o valor → vira "Invalid Date" no front. Usar sempre `fmtDateISO()` (helper em `fin.router.ts`) ou, no front, o helper `fmtData()` de `lib/utils.ts` (aceita string OU Date). Corrigido em 2026-07-13 em `pessoa.detalhe`, `projeto.byId`, `titulo.byId` — mas o padrão pode se repetir em código novo, ficar atento.
- **Reincidência em 2026-09-11, agora em COMPARAÇÃO de datas** (`titulo.list` e `dashboard`): `p.vencimento < hoje` com `hoje` string produz `NaN`, e `NaN` em comparação é **sempre false** — não "às vezes errado", nunca verdadeiro. Efeito: filtro "Vencidas" retornava 0 com 12 parcelas atrasadas, "Em Aberto" trazia as vencidas junto, o badge nunca exibia "Vencida" e `vencidos`/`vencendoHoje`/`vencendo7Dias` do painel viviam zerados. Sempre `fmtDateISO()` nos dois lados antes de comparar. **Sintoma típico**: um contador que nunca sai do zero, ou um filtro de status que nunca acha nada.
- **Lição de cascata (mesmo dia)**: consertar isso quebrou o alerta de atrasados da tela de Lançamentos, que consultava `status: 'ABERTA'` e só funcionava porque o bug fazia "ABERTA" devolver as vencidas junto. Ao mexer em filtro/status compartilhado, procurar quem mais consome aquele filtro — havia código dependendo do comportamento errado.
- **Terceira reincidência (07→14/10/2026) — `TZ=America/Sao_Paulo` × coluna DATE**: o Drizzle entrega DATE como **meia-noite UTC**; `fmtDateISO` usava getters **locais**, o que só funcionava com o servidor em UTC. Ao pôr `TZ=America/Sao_Paulo` (commit `7cf0ff6`, para o "hoje" e os horários), meia-noite UTC virou 21h do dia anterior: recibo saía com vencimento 14/10 para parcela de 15/10, e a emissão exibida na edição do título vinha um dia antes — **e era regravada assim ao salvar, recuando um dia a cada salvamento**. Corrigido com getters **UTC** em `fmtDateISO`, `dataParaISO` (propostas) e no plano de manutenção (OS); funciona para meia-noite UTC (Drizzle) e para meia-noite de Brasília = 03:00Z (pool cru). **Regra: data de coluna DATE → getters UTC; "hoje"/instantes → `lib/datas.ts`.** `paraDataISO()` de `lib/datas.ts` NÃO serve para coluna DATE. Dados: 12 títulos editados no período; por decisão do usuário só os com parcela em aberto foram corrigidos (1657, 1687, 1698, 1910 — emissão original pela proposta de origem / leitura anterior do banco).
- **Acesso ao MySQL de produção fora do Railway/app**: projeto Railway `satisfied-love` (id 461fba09-4deb-473b-a3d3-215cee0cf991), serviço `MySQL`. Variáveis via `railway variables --service MySQL --kv` (precisa `railway link` nesse projeto antes). Para conectar de fora (script Node local), usar o proxy público: host `RAILWAY_TCP_PROXY_DOMAIN`, porta `RAILWAY_TCP_PROXY_PORT` (não o host interno `mysql.railway.internal`, que só funciona dentro da rede Railway).
- **DRE (`fin.dre.get`)**: soma `fin_titulo` agrupado por `fin_plano_contas.tipo`. Tipos: `RECEITA`, `DESPESA`, `FINANCEIRO` (ex.: juros, tarifas — entra no "resultado" mas separado da receita bruta), e desde 2026-07-13 **`TRANSFERENCIA`** (transferência entre contas próprias, ex. Inter↔Sicoob, e resgate de CDB/RDC — fica **fora** do resultado do DRE, mas continua contando no saldo de caixa normalmente porque `fin_parcela` não filtra por tipo de plano). O plano "Transferência de Recursos" (id 44) é TRANSFERENCIA; "Investimentos" (id 35) é FINANCEIRO e é onde resgates/aplicações de CDB/RDC devem cair.
- **Import de OFX (`ofxParser.ts` → `sugerirCategoria`)**: as strings sugeridas precisam bater EXATAMENTE com o nome de um plano de contas já cadastrado (o match em `ExtratoPage.tsx` é fuzzy mas frágil) — por isso resgate/aplicação/CDB/RDC sugerem literalmente "Investimentos", e transferência (inclusive "mesma titularidade") sugere "Transferência de Recursos". Antes disso, ~R$100 mil em transferências e resgates estavam contando como receita comum no DRE (achado e corrigido em 2026-07-13, migração `/run-migration-fin-plano-transferencia`).

## Backlog priorizado
1. **Fase 3 bot**: integração com AGO/AGF (criar leads/OS via API tRPC)
2. Buffer de mensagens picadas (~8s, Redis) — hoje cada mensagem gera uma resposta
3. ~~Transcrição de áudio~~ — implementado 2026-08-10 (Groq Whisper), ver nota acima. Imagem/documento ainda só alerta manual, sem OCR/leitura.
4. Chatwoot + WAHA (central de atendimento web) — plano B se coexistência com WhatsApp Web degradar
5. Limpeza: linhas de teste na planilha Leads (números `55619000000xx`); serviço `atomtech-solar` crashado no projeto Railway do bot (duplicado, remover)
6. AGF: P1–P14 (relatórios PDF, conciliação, mobile etc. — ver histórico)

## Contexto de máquina
- Memória local do Claude Code (PC casa): `C:\Users\usuario\.claude\projects\C--Projetos-atomtech-solar\memory\` — mais detalhada que este arquivo; este CLAUDE.md é o resumo portátil.
