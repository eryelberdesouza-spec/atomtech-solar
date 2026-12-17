"""
Lê a fatura de energia para pré-preencher o "Lançar Fatura" do AGO
(cadastro do cliente, base do dimensionamento FV) — 2026-12-16.

Diferente de ler_fatura.py, que devolve só o que o relatório mensal usa,
aqui saem os campos do formulário: classificação, tipo de fornecimento,
tributos, CIP, datas de leitura e o HISTÓRICO de consumo (12-13 meses),
que a regex nunca extraiu. Por isso a leitura é sempre por visão (Claude),
com o texto do PDF junto quando existe (o texto é exato; a imagem dá o
layout das tabelas).

Aceita:
- PDF digital, com ou sem senha (5 primeiros dígitos do CPF/CNPJ do titular);
- PDF que é só imagem (fatura escaneada ou "salva como PDF");
- foto da conta (JPG/PNG/WEBP), para quando o cliente só manda a foto.

Nada é gravado: devolve os dados e o usuário confere na tela antes de salvar.
"""
import base64
import json
import os
import re

import fitz  # pymupdf
from anthropic import Anthropic

from ler_fatura import FaturaIlegivel, senha_fatura

MODELO = "claude-opus-5-5"
LADO_MAX = 2400          # px — foto de celular passa de 4000; reduzir mantém a leitura e o limite de 5 MB
MAX_PAGINAS = 2          # a 2ª página da Neoenergia traz o histórico em alguns layouts

TIPOS_IMAGEM = {"image/jpeg", "image/jpg", "image/png", "image/webp"}


def _nulo(tipo: dict) -> dict:
    return {"anyOf": [tipo, {"type": "null"}]}


_NUM = _nulo({"type": "number"})
_INT = _nulo({"type": "integer"})
_TXT = _nulo({"type": "string"})

SCHEMA = {
    "type": "object",
    "properties": {
        "distribuidora": _TXT,
        "referencia": _TXT,
        "codigo_uc": _TXT,
        "codigo_instalacao": _TXT,
        "tipo_fornecimento": _nulo({"type": "string", "enum": ["MONOFASICO", "BIFASICO", "TRIFASICO"]}),
        "classificacao": _TXT,
        "grupo_tarifario": _nulo({"type": "string", "enum": ["A", "B"]}),
        "consumo_kwh": _NUM,
        "consumo_medido_kwh": _NUM,
        "valor_total": _NUM,
        "cip": _NUM,
        "icms_aliquota": _NUM,
        "icms_valor": _NUM,
        "pis_aliquota": _NUM,
        "pis_valor": _NUM,
        "cofins_aliquota": _NUM,
        "cofins_valor": _NUM,
        "data_leitura_anterior": _TXT,
        "data_leitura_atual": _TXT,
        "dias_faturados": _INT,
        "energia_injetada_kwh": _NUM,
        "energia_compensada_kwh": _NUM,
        "historico": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "referencia": {"type": "string"},
                    "consumo_kwh": {"type": "number"},
                    "dias": _INT,
                },
                "required": ["referencia", "consumo_kwh", "dias"],
                "additionalProperties": False,
            },
        },
        "observacoes": _TXT,
    },
    "required": [
        "distribuidora", "referencia", "codigo_uc", "codigo_instalacao", "tipo_fornecimento",
        "classificacao", "grupo_tarifario", "consumo_kwh", "consumo_medido_kwh", "valor_total", "cip",
        "icms_aliquota", "icms_valor", "pis_aliquota", "pis_valor", "cofins_aliquota", "cofins_valor",
        "data_leitura_anterior", "data_leitura_atual", "dias_faturados",
        "energia_injetada_kwh", "energia_compensada_kwh", "historico", "observacoes",
    ],
    "additionalProperties": False,
}

PROMPT = """Esta é uma fatura de energia elétrica brasileira (em geral Neoenergia Brasília, \
mas pode ser outra distribuidora). Ela vai pré-preencher o cadastro do cliente; uma pessoa \
confere tudo antes de salvar. Copie os valores impressos — não calcule nem estime o que não \
está na conta. Campo que não aparece ou que não dá para ler com segurança: null.

Formatos:
- números como número JSON (ponto decimal): "1.234,56" vira 1234.56;
- alíquotas em PORCENTAGEM: 21% vira 21; "0,98%" vira 0.98;
- datas como AAAA-MM-DD; referência e meses do histórico como MM/AAAA ("NOV/26" vira "11/2026").

Campos:
- distribuidora: nome da distribuidora (ex.: "Neoenergia Brasília").
- referencia: mês de referência da conta.
- codigo_uc: número da unidade consumidora / conta contrato / código do cliente, como rotulado.
- codigo_instalacao: número da instalação, se houver rótulo próprio.
- tipo_fornecimento: MONOFASICO, BIFASICO ou TRIFASICO, só se estiver escrito (ex.: "Tipo de \
fornecimento", "Ligação"). Não deduza pela tensão.
- classificacao: subgrupo e classe como impressos (ex.: "B1 RESIDENCIAL", "B3 COMERCIAL").
- grupo_tarifario: "A" para subgrupos A1–A4/AS, "B" para B1–B4.
- consumo_kwh: consumo FATURADO do mês em kWh (linha de consumo TUSD/TE ou "Consumo faturado").
- consumo_medido_kwh: diferença de leitura do medidor de energia ativa, se a tabela do medidor existir.
- valor_total: total a pagar.
- cip: contribuição de iluminação pública (CIP/COSIP).
- icms_*, pis_*, cofins_*: alíquota e valor de cada tributo, do quadro de tributos.
- data_leitura_anterior / data_leitura_atual / dias_faturados: do quadro de leituras.
- energia_injetada_kwh / energia_compensada_kwh: só se a conta tiver geração própria \
(notas "Energia injetada", "Saldo", "ajuste ... CAT de - N kWh", linhas de energia injetada).
- historico: tabela "Histórico de consumo" (ou gráfico com valores escritos), do mais recente \
para o mais antigo, com os dias de cada mês se aparecerem. Não inclua meses sem valor legível.
- observacoes: uma frase curta sobre o que ficou duvidoso ou ilegível; null se nada."""


def _jpeg_b64(pix: "fitz.Pixmap") -> str:
    if pix.alpha:  # PNG com transparência
        pix = fitz.Pixmap(pix, 0)
    if pix.colorspace is None or pix.colorspace.n != 3:  # CMYK / cinza → RGB
        pix = fitz.Pixmap(fitz.csRGB, pix)
    while max(pix.width, pix.height) > LADO_MAX:
        pix.shrink(1)  # metade a cada passo
    return base64.b64encode(pix.tobytes("jpg", jpg_quality=88)).decode("utf-8")


def _imagens_pdf(dados: bytes, cpf_cnpj: str | None) -> tuple[list[str], str]:
    doc = fitz.open(stream=dados, filetype="pdf")
    if doc.needs_pass:
        senha = senha_fatura(cpf_cnpj)
        if not senha:
            raise FaturaIlegivel(
                "A fatura está protegida por senha (5 primeiros dígitos do CPF/CNPJ do titular) "
                "e o cliente não tem CPF/CNPJ no cadastro do AGO. Preencha o cadastro ou lance à mão.")
        if not doc.authenticate(senha):
            raise FaturaIlegivel(
                f"A senha da fatura não é {senha} (5 primeiros dígitos do CPF/CNPJ do cadastro). "
                "Confira se o CPF/CNPJ do cliente é o do titular da conta de energia.")
    paginas = list(doc)[:MAX_PAGINAS]
    if not paginas:
        raise FaturaIlegivel("O PDF enviado não tem páginas.")
    imagens = [_jpeg_b64(p.get_pixmap(dpi=200)) for p in paginas]
    texto = "\n\n".join(p.get_text() for p in paginas).strip()
    return imagens, texto


def _imagem_foto(dados: bytes) -> str:
    try:
        return _jpeg_b64(fitz.Pixmap(dados))
    except Exception:
        raise FaturaIlegivel("Não foi possível abrir a imagem. Envie a foto em JPG ou PNG, ou o PDF da conta.")


def _data_ok(s) -> str | None:
    return s if isinstance(s, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", s) else None


def _mes_ok(s) -> str | None:
    return s if isinstance(s, str) and re.fullmatch(r"(0[1-9]|1[0-2])/\d{4}", s) else None


def extrair_dados_fatura(dados: bytes, content_type: str, nome: str, cpf_cnpj: str | None) -> dict:
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        raise RuntimeError("ANTHROPIC_API_KEY não configurada")

    eh_pdf = content_type == "application/pdf" or nome.lower().endswith(".pdf") or dados[:5] == b"%PDF-"
    if eh_pdf:
        imagens, texto = _imagens_pdf(dados, cpf_cnpj)
    elif content_type in TIPOS_IMAGEM or re.search(r"\.(jpe?g|png|webp)$", nome.lower()):
        imagens, texto = [_imagem_foto(dados)], ""
    else:
        raise FaturaIlegivel("Formato não aceito. Envie o PDF da conta ou uma foto (JPG/PNG).")

    content: list[dict] = [
        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": img}}
        for img in imagens
    ]
    if len(texto) > 200:  # PDF digital: o texto extraído é exato, a imagem dá o layout
        content.append({"type": "text", "text": f"Texto extraído do PDF (use para conferir os números):\n\n{texto[:20000]}"})
    content.append({"type": "text", "text": PROMPT})

    # output_config e fallbacks via extra_body: funcionam em qualquer versão do
    # SDK que a imagem do Railway tiver em cache (requirements usa >=).
    resposta = Anthropic(api_key=api_key).messages.create(
        model=MODELO,
        max_tokens=16000,
        messages=[{"role": "user", "content": content}],
        extra_headers={"anthropic-beta": "server-side-fallback-2026-07-01"},
        extra_body={
            "output_config": {"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}},
            "fallbacks": "default",
        },
    )
    if resposta.stop_reason == "refusal":
        raise FaturaIlegivel("A leitura automática recusou este arquivo. Lance os dados à mão.")
    if resposta.stop_reason == "max_tokens":
        raise RuntimeError("leitura da fatura cortada por max_tokens")
    texto_json = "".join(b.text for b in resposta.content if getattr(b, "type", None) == "text")
    v = json.loads(texto_json)

    # Validação leve: formato errado vira vazio na tela, não erro.
    v["referencia"] = _mes_ok(v.get("referencia"))
    v["data_leitura_anterior"] = _data_ok(v.get("data_leitura_anterior"))
    v["data_leitura_atual"] = _data_ok(v.get("data_leitura_atual"))
    v["historico"] = [
        h for h in (v.get("historico") or [])
        if _mes_ok(h.get("referencia")) and isinstance(h.get("consumo_kwh"), (int, float)) and h["consumo_kwh"] >= 0
    ][:13]

    if not v.get("consumo_kwh") and not v.get("valor_total") and not v["historico"]:
        raise FaturaIlegivel(
            "Não foi possível ler os dados desta conta. Se for foto, tire outra mais nítida e "
            "de frente, com a conta inteira no quadro — ou lance os dados à mão.")

    avisos = []
    if (v.get("energia_injetada_kwh") or 0) > 0 or (v.get("energia_compensada_kwh") or 0) > 0:
        avisos.append(
            "Esta conta já tem geração própria (energia injetada/compensada): o consumo faturado "
            "é menor que o consumo real da unidade. Para dimensionar, use o consumo medido.")
    if not v.get("tipo_fornecimento"):
        avisos.append("Tipo de fornecimento não aparece na conta — selecione à mão.")
    if v.get("observacoes"):
        avisos.append(v["observacoes"])

    return {"dados": v, "avisos": avisos}
