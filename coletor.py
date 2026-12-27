#!/usr/bin/env python3
"""
Coletor automático de notícias do Botafogo (RJ) para a Central do Botafogo.

Fontes estritamente permitidas:
  1. ge (ge.globo.com/futebol/times/botafogo)
  2. O Globo (oglobo.globo.com)
  3. FogãoNET (fogaonet.com)
  4. ESPN (espn.com.br)
  5. Lance! (lance.com.br)

Regras principais:
  - Nunca inventar manchete, horário, link ou texto.
  - Resolver URLs intermediárias do Google Notícias para a URL canônica original.
  - Extrair texto completo com trafilatura (>= 350 caracteres limpos).
  - Deduplicar por similaridade de título normalizado (SequenceMatcher >= 0.68)
    mantendo a prioridade: ge > O Globo > ESPN > Lance! > FogãoNET.
  - Ordenar estritamente da notícia mais nova para a mais antiga.
  - Isolar falhas por fonte para que um erro não interrompa as demais.
"""

from __future__ import annotations

import base64
import calendar
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
import hashlib
import html
import json
import logging
from pathlib import Path
import re
import threading
import time
from typing import Any
import unicodedata
from urllib.parse import parse_qsl, quote, urlencode, urlparse, urlunparse
from zoneinfo import ZoneInfo

import feedparser
from lxml import html as lxml_html
import requests
import trafilatura

# ---------------------------------------------------------------------------
# Configurações globais e política estrita de fontes
# ---------------------------------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
NOTICIAS_PATH = DATA_DIR / "noticias.json"
PROXIMO_JOGO_PATH = DATA_DIR / "proximo_jogo.json"

FUSO_BRASILIA = ZoneInfo("America/Sao_Paulo")

# User-Agent mobile iPhone/Safari solicitado para extração e navegação
USER_AGENT_SAFARI = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) "
    "Version/17.6 Mobile/15E148 Safari/604.1"
)

HEADERS_PADRAO = {
    "User-Agent": USER_AGENT_SAFARI,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.5",
    "Cache-Control": "no-cache",
}

# Ordem dos filtros exibidos na interface
ORDEM_FILTROS = ["ge", "O Globo", "FogãoNET", "ESPN", "Lance!"]

# Ordem de prioridade na deduplicação (menor número = maior prioridade)
PRIORIDADE_FONTES = {
    "ge": 1,
    "O Globo": 2,
    "ESPN": 3,
    "Lance!": 4,
    "FogãoNET": 5,
}

# Limites operacionais
MAX_ITENS_POR_FONTE = 18
MAX_IDADE_DIAS = 10
LIMIAR_SIMILARIDADE = 0.68
JANELA_DEDUP_HORAS = 48
MIN_CARACTERES_TEXTO = 350
TIMEOUT_HTTP = 15
PAUSA_BATCHEXECUTE_SEGUNDOS = 0.25
MAX_WORKERS_EXTRACAO = 4

# Palavras genéricas e stopwords ignoradas na comparação híbrida por tokens-chave
STOPWORDS_DEDUP = {
    "botafogo",
    "glorioso",
    "alvinegro",
    "clube",
    "time",
    "equipe",
    "elenco",
    "futebol",
    "contratacao",
    "contrata",
    "contratar",
    "anuncia",
    "fecha",
    "acerta",
    "negocia",
    "interesse",
    "quer",
    "mira",
    "busca",
    "define",
    "tecnico",
    "treinador",
    "jogador",
    "atacante",
    "volante",
    "meia",
    "zagueiro",
    "lateral",
    "goleiro",
    "para",
    "com",
    "por",
    "dos",
    "das",
    "que",
    "nao",
    "mais",
    "sobre",
    "apos",
    "pelo",
    "pela",
    "pode",
    "deve",
    "tem",
    "vai",
    "foi",
    "sera",
    "como",
    "veja",
    "confira",
    "saiba",
    "video",
    "serie",
    "temporada",
    "2026",
    "2027",
}

# Domínios explicitamente proibidos (bloqueados mesmo se aparecerem em redirecionamentos)
DOMINIOS_PROIBIDOS = {
    "botafogo.com.br",
    "uol.com.br",
    "terra.com.br",
    "gazetaesportiva.com",
    "youtube.com",
    "youtu.be",
    "twitter.com",
    "x.com",
    "instagram.com",
    "facebook.com",
    "tiktok.com",
    "threads.net",
    "extra.globo.com",
    "news.google.com",
    "google.com",
}

# Parâmetros de rastreamento removidos ao normalizar a URL canônica
PARAMS_RASTREAMENTO_EXATOS = {
    "fbclid",
    "gclid",
    "gclsrc",
    "dclid",
    "oc",
    "ref",
    "ref_src",
    "ref_url",
    "guccounter",
    "guce_referrer",
    "guce_referrer_sig",
    "mc_cid",
    "mc_eid",
    "mkt_tok",
    "s_kwcid",
    "sr_share",
    "ncid",
    "cmpid",
    "icid",
}

# Configuração exclusiva das 5 fontes permitidas
FONTES_CONFIG: dict[str, dict[str, Any]] = {
    "ge": {
        "dominios": {"ge.globo.com"},
        "rss_direto": ["https://ge.globo.com/rss/ge/futebol/times/botafogo/"],
        "rss_google": [
            "https://news.google.com/rss/search?"
            "q=site:ge.globo.com/futebol/times/botafogo+botafogo+when:7d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
            "https://news.google.com/rss/search?"
            "q=site:ge.globo.com/futebol/times/botafogo+botafogo+when:14d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
        ],
        "dedicada": True,
        "complementar_se_menor_que": 3,
        "paths_excluidos": (),
    },
    "O Globo": {
        "dominios": {"oglobo.globo.com"},
        "rss_direto": [],
        "rss_google": [
            "https://news.google.com/rss/search?"
            "q=site:oglobo.globo.com/esportes/futebol/botafogo+botafogo+when:7d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
            "https://news.google.com/rss/search?"
            "q=site:oglobo.globo.com/esportes+%22Botafogo%22+when:7d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
            "https://news.google.com/rss/search?"
            "q=site:oglobo.globo.com/esportes/futebol/botafogo+botafogo+when:14d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
        ],
        "dedicada": False,
        "complementar_se_menor_que": 3,
        "paths_excluidos": (),
    },
    "FogãoNET": {
        "dominios": {"fogaonet.com", "www.fogaonet.com"},
        "rss_direto": ["https://www.fogaonet.com/feed/"],
        "rss_google": [],
        "dedicada": True,
        "paths_excluidos": (),
    },
    "ESPN": {
        "dominios": {"espn.com.br", "www.espn.com.br"},
        "rss_direto": [],
        "rss_google": [
            "https://news.google.com/rss/search?"
            "q=site:espn.com.br+botafogo+when:7d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
            "https://news.google.com/rss/search?"
            "q=site:espn.com.br+botafogo+when:14d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
        ],
        "dedicada": False,
        "complementar_se_menor_que": 3,
        "paths_excluidos": (
            "/futebol/time/elenco",
            "/futebol/time/calendario",
            "/futebol/time/resultados",
            "/futebol/time/estatisticas",
            "/futebol/time/_/id/",
        ),
    },
    "Lance!": {
        "dominios": {"lance.com.br", "www.lance.com.br"},
        "rss_direto": [],
        "rss_google": [
            "https://news.google.com/rss/search?"
            "q=site:lance.com.br/botafogo+botafogo+when:7d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
            "https://news.google.com/rss/search?"
            "q=site:lance.com.br+%22Botafogo%22+when:7d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
            "https://news.google.com/rss/search?"
            "q=site:lance.com.br/botafogo+botafogo+when:14d"
            "&hl=pt-BR&gl=BR&ceid=BR:pt-419",
        ],
        "dedicada": False,
        "complementar_se_menor_que": 3,
        "paths_excluidos": (
            "/agenda-de-jogos",
        ),
    },
}

# Sufixos adicionados pelo Google Notícias ao final dos títulos
PADROES_SUFIXO_FONTE = re.compile(
    r"\s*[-–—|]\s*(ge|globo\s*esporte|o\s*globo|espn\s*brasil|espn|lance!|fog[aã]onet)\s*$",
    flags=re.IGNORECASE,
)

# Expressões comuns de paywall/boilerplate/chamadas descartadas do texto extraído
PADROES_LINHA_BOILERPLATE = [
    re.compile(r"^\s*assine\s+o\s+globo.*$", re.IGNORECASE),
    re.compile(r"^\s*j[aá]\s+[eé]\s+assinante\??.*$", re.IGNORECASE),
    re.compile(r"^\s*fa[cç]a\s+login\s+para\s+continuar.*$", re.IGNORECASE),
    re.compile(r"^\s*exclusivo\s+para\s+assinantes.*$", re.IGNORECASE),
    re.compile(r"^\s*para\s+continuar\s+lendo.*$", re.IGNORECASE),
    re.compile(r"^\s*conte[uú]do\s+exclusivo\s+para\s+assinantes.*$", re.IGNORECASE),
    re.compile(r"^\s*assine\s+para\s+ler.*$", re.IGNORECASE),
    re.compile(r"^\s*publicidade\s*$", re.IGNORECASE),
    re.compile(r"^\s*continua\s+depois\s+da\s+publicidade\s*$", re.IGNORECASE),
    re.compile(r"^\s*clique\s+aqui\s+para\s+seguir.*$", re.IGNORECASE),
    re.compile(r"^\s*(?:➡️|\u27a1\ufe0f?|\u27a1)"),
    re.compile(r"^\s*siga\s+o\s+(?:lance!?|ge|o\s+globo|fog[aã]onet)\b.*$", re.IGNORECASE),
    re.compile(r"^\s*receba\s+not[ií]cias\s+do\s+botafogo\b.*$", re.IGNORECASE),
    re.compile(r"^\s*(?:leia\s+mais|leia\s+tamb[eé]m|veja\s+tamb[eé]m|confira\s+tamb[eé]m|assista)\s*:.*$", re.IGNORECASE),
]

# Linhas de byline/metadados removidas quando aparecem no início do corpo
PADROES_BYLINE_INICIAL = [
    re.compile(r"^\s*por\s+o\s+globo\b.*$", re.IGNORECASE),
    re.compile(r"^\s*por\s+ge\b.*$", re.IGNORECASE),
    re.compile(r"^\s*por\s+reda[cç][aã]o\b.*$", re.IGNORECASE),
    re.compile(r"^\s*por\s+.+\s+—\s+.*$", re.IGNORECASE),
    re.compile(r"^\s*atualizado\b.*$", re.IGNORECASE),
    re.compile(r"^\s*\d{2}/\d{2}/\d{4}\s+\d{2}h\d{2}.*$"),
    re.compile(r"^\s*compartilhar\s*$", re.IGNORECASE),
    re.compile(r"^\s*whatsapp\s*$", re.IGNORECASE),
]

PADRAO_LEGENDA_FOTO_INICIO = re.compile(r"^\s*(?:foto|cr[eé]dito)\s*:", re.IGNORECASE)
PADRAO_LEGENDA_FOTO_MEIO = re.compile(r"(?:—|–|-)\s*foto\s*:", re.IGNORECASE)

TERMOS_PAYWALL_BLOCO = (
    "exclusivo para assinantes",
    "assine para continuar lendo",
    "cadastre-se gratuitamente para ler",
    "faça login para ler esta matéria",
    "você atingiu o limite de matérias",
    "este conteúdo é exclusivo para assinantes",
    "enable javascript and cookies to continue",
    "just a moment...",
    "acesso negado",
)

# Endpoint público da ESPN (uma das 5 fontes permitidas) para o próximo jogo
URL_ESPN_BOTAFOGO = (
    "https://site.api.espn.com/apis/site/v2/sports/soccer/all/teams/6086"
    "?lang=pt&region=br"
)

MAPA_ESTADIOS = {
    "joao havelange stadium": "Estádio Nilton Santos",
    "estadio nilton santos": "Estádio Nilton Santos",
    "olympic stadium nilton santos": "Estádio Nilton Santos",
    "estadio olimpico nilton santos": "Estádio Nilton Santos",
}

MAPA_CLUBES = {
    "sampaio correa rj": "Sampaio Corrêa-RJ",
    "sao paulo": "São Paulo",
    "gremio": "Grêmio",
    "atletico-mg": "Atlético-MG",
    "atletico mineiro": "Atlético-MG",
    "atletico-pr": "Athletico-PR",
    "ceara": "Ceará",
    "goias": "Goiás",
    "cuiaba": "Cuiabá",
    "avai": "Avaí",
    "marica": "Maricá",
    "nova iguacu": "Nova Iguaçu",
    "america-mg": "América-MG",
    "vitoria": "Vitória",
}

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("central_botafogo")

_thread_local = threading.local()


def obter_sessao() -> requests.Session:
    """Cria ou reutiliza uma sessão HTTP isolada por thread."""
    sessao = getattr(_thread_local, "sessao", None)
    if sessao is None:
        sessao = requests.Session()
        sessao.headers.update(HEADERS_PADRAO)
        _thread_local.sessao = sessao
    return sessao


# ---------------------------------------------------------------------------
# Utilitários de normalização de texto, URL e data
# ---------------------------------------------------------------------------

def remover_acentos(texto: str) -> str:
    """Remove marcas diacríticas mantendo caracteres ASCII equivalentes."""
    decomp = unicodedata.normalize("NFKD", texto)
    return "".join(ch for ch in decomp if not unicodedata.combining(ch))


def normalizar_titulo(titulo: str) -> str:
    """Normaliza manchetes para comparação de similaridade."""
    base = remover_acentos(html.unescape(titulo)).lower()
    base = re.sub(r"[^a-z0-9\s]", " ", base)
    return re.sub(r"\s+", " ", base).strip()


def limpar_titulo(titulo: str) -> str:
    """Higieniza espaços, entidades HTML e sufixo de fonte sem reescrever a manchete."""
    if not titulo:
        return ""
    limpo = html.unescape(titulo)
    limpo = re.sub(r"\s+", " ", limpo).strip()
    limpo = PADROES_SUFIXO_FONTE.sub("", limpo).strip()
    # Remove eventual hífen solto no final caso tenha sobrado
    limpo = re.sub(r"\s*[-–—|]\s*$", "", limpo).strip()
    return limpo


def dominio_corresponde(hostname: str, alvo: str) -> bool:
    """Retorna True se hostname for igual ao alvo ou subdomínio direto dele."""
    host = hostname.lower().rstrip(".")
    alvo = alvo.lower().rstrip(".")
    return host == alvo or host.endswith(f".{alvo}")


def url_proibida(url: str) -> bool:
    """Verifica se a URL pertence a algum domínio explicitamente proibido."""
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return True
    if not host:
        return True
    return any(dominio_corresponde(host, dom) for dom in DOMINIOS_PROIBIDOS)


def normalizar_url(url: str) -> str:
    """Remove fragmento e parâmetros de rastreamento, preservando o endereço canônico."""
    url = url.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return ""

    params_limpos = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=True)
        if not k.lower().startswith("utm_") and k.lower() not in PARAMS_RASTREAMENTO_EXATOS
    ]
    nova_query = urlencode(params_limpos)
    host = (parsed.hostname or "").lower()
    if parsed.port:
        host = f"{host}:{parsed.port}"
    return urlunparse((parsed.scheme, host, parsed.path, parsed.params, nova_query, ""))


def url_valida_para_fonte(url: str, fonte: str) -> bool:
    """Garante que a URL pertence exclusivamente à fonte esperada e não é proibida."""
    if not url or url_proibida(url):
        return False

    cfg = FONTES_CONFIG[fonte]
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    path = (parsed.path or "").lower()

    if not any(dominio_corresponde(host, dom) for dom in cfg["dominios"]):
        return False

    for trecho in cfg.get("paths_excluidos", ()):
        if trecho in path:
            return False

    # O Globo não deve misturar subdomínio Extra (já bloqueado acima, reforço explícito)
    if fonte == "O Globo" and "extra.globo.com" in host:
        return False

    # URL precisa apontar para uma matéria/página específica, não apenas para a home
    if path in ("", "/"):
        return False

    return True


def eh_botafogo_rj(titulo: str, url: str, fonte: str) -> bool:
    """Filtra ruído de homônimos (Botafogo-SP, Botafogo-PB) e menções incidentais."""
    titulo_norm = normalizar_titulo(titulo)
    path_norm = remover_acentos(urlparse(url).path).lower()
    texto_check = f"{titulo_norm} {path_norm}"

    # Rejeita explicitamente Botafogo-SP / Botafogo-PB quando não é matéria sobre o RJ
    homonimos = (
        "botafogo sp",
        "botafogo-sp",
        "botafogo pb",
        "botafogo-pb",
        "botafogo de ribeirao",
        "botafogo da paraiba",
    )
    if any(h in texto_check for h in homonimos):
        if "botafogo rj" not in texto_check and "botafogo-rj" not in texto_check and "glorioso" not in texto_check:
            return False

    # No ge, aceitamos matérias da editoria /futebol/times/botafogo ou que citem Botafogo-RJ
    if fonte == "ge":
        if "/futebol/times/botafogo" in path_norm:
            return True
        termos = ("botafogo", "glorioso", "alvinegro", "nilton santos", "engenhao")
        return any(t in titulo_norm for t in termos)

    # FogãoNET é portal 100% dedicado ao Botafogo (RJ)
    if FONTES_CONFIG[fonte].get("dedicada"):
        return True

    # Em buscas gerais (O Globo, ESPN, Lance!), exigimos menção relevante no título ou slug
    termos_relevantes = ("botafogo", "glorioso", "alvinegro", "nilton santos", "engenhao")
    return any(t in titulo_norm or t in path_norm for t in termos_relevantes)


def extrair_data_publicacao(entry: Any) -> datetime | None:
    """Extrai a data de publicação real do item RSS e converte para horário de Brasília."""
    for campo in ("published", "updated"):
        bruto = entry.get(campo)
        if not bruto:
            continue
        try:
            dt = parsedate_to_datetime(str(bruto))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=ZoneInfo("UTC"))
            return dt.astimezone(FUSO_BRASILIA)
        except (TypeError, ValueError, IndexError):
            pass

    for campo in ("published_parsed", "updated_parsed"):
        struct = entry.get(campo)
        if struct is not None:
            try:
                ts = calendar.timegm(struct)
                return datetime.fromtimestamp(ts, tz=ZoneInfo("UTC")).astimezone(FUSO_BRASILIA)
            except (TypeError, ValueError, OverflowError):
                pass

    return None


# ---------------------------------------------------------------------------
# Resolução de URLs intermediárias do Google Notícias
# ---------------------------------------------------------------------------

def _decodificar_base64_legado(codigo: str) -> str | None:
    """Tenta extrair URL direta em IDs antigos do Google Notícias codificados em Base64."""
    if codigo.startswith("AU_yqL"):
        return None
    try:
        padding = "=" * (-len(codigo) % 4)
        bruto = base64.urlsafe_b64decode(codigo + padding)
        if bruto.startswith(b"\x08\x13\x22"):
            bruto = bruto[3:]
        if bruto.endswith(b"\xd2\x01\x00"):
            bruto = bruto[:-3]
        match = re.search(rb"https?://[^\x00-\x20\x7f-\xff\"'<>]+", bruto)
        if match:
            candidato = match.group(0).decode("utf-8", errors="ignore")
            if "news.google.com" not in candidato:
                return candidato
    except Exception:
        return None
    return None


def _resolver_via_batchexecute(codigo: str, sessao: requests.Session) -> str | None:
    """
    Resolve IDs modernos do Google Notícias (AU_yqL...) via endpoint batchexecute
    usando assinatura (data-n-a-sg) e timestamp (data-n-a-ts) da página intermediária.
    """
    url_artigo = f"https://news.google.com/rss/articles/{codigo}"
    resp = sessao.get(url_artigo, timeout=TIMEOUT_HTTP)
    if resp.status_code >= 400:
        return None

    html_intermediario = resp.text
    match_sg = re.search(r'data-n-a-sg="([^"]+)"', html_intermediario)
    match_ts = re.search(r'data-n-a-ts="([^"]+)"', html_intermediario)
    if not (match_sg and match_ts):
        return None

    sg = match_sg.group(1)
    ts = int(match_ts.group(1))

    payload_interno = [
        "garturlreq",
        [
            ["X", "X", ["X", "X"], None, None, 1, 1, "US:en", None, 1, None, None, None, None, None, 0, 1],
            "X",
            "X",
            1,
            [1, 1, 1],
            1,
            1,
            None,
            0,
            0,
            None,
            0,
        ],
        codigo,
        ts,
        sg,
    ]
    envelope = [[["Fbv4je", json.dumps(payload_interno), None, "generic"]]]
    corpo = "f.req=" + quote(json.dumps(envelope))

    resp_batch = sessao.post(
        "https://news.google.com/_/DotsSplashUi/data/batchexecute",
        data=corpo.encode("utf-8"),
        headers={
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "User-Agent": USER_AGENT_SAFARI,
        },
        timeout=TIMEOUT_HTTP,
    )
    if resp_batch.status_code >= 400:
        return None

    # A resposta do batchexecute começa com ")]}'\n\n" seguido de JSON em linhas
    for linha in resp_batch.text.splitlines():
        linha = linha.strip()
        if not linha.startswith("["):
            continue
        try:
            dados = json.loads(linha)
        except json.JSONDecodeError:
            continue
        for item in dados:
            if isinstance(item, list) and len(item) >= 3 and item[1] == "Fbv4je" and item[2]:
                try:
                    resultado = json.loads(item[2])
                    if isinstance(resultado, list) and len(resultado) >= 2 and resultado[0] == "garturlres":
                        url_real = resultado[1]
                        if isinstance(url_real, str) and url_real.startswith(("http://", "https://")):
                            return url_real
                except (json.JSONDecodeError, TypeError):
                    pass

    # Fallback por regex caso a estrutura externa mude levemente
    texto_limpo = resp_batch.text.replace('\\"', '"')
    match_url = re.search(r'"garturlres"\s*,\s*"(https?://[^"]+)"', texto_limpo)
    if match_url:
        return (
            match_url.group(1)
            .replace("\\u003d", "=")
            .replace("\\u0026", "&")
            .replace("\\/", "/")
        )
    return None


def resolver_url_google_noticias(url: str, sessao: requests.Session) -> str | None:
    """Resolve links intermediários do Google Notícias para o endereço original do jornal."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if "news.google.com" not in host:
        return normalizar_url(url)

    partes = [p for p in parsed.path.split("/") if p]
    codigo = partes[-1] if partes else ""

    # 1. Tentativa rápida para links legados em Base64
    if codigo:
        legado = _decodificar_base64_legado(codigo)
        if legado:
            return normalizar_url(legado)

    # 2. Resolução moderna via batchexecute (com 1 nova tentativa em erro temporário)
    if codigo:
        for tentativa in range(2):
            try:
                if tentativa > 0:
                    time.sleep(0.6)
                resolvida = _resolver_via_batchexecute(codigo, sessao)
                time.sleep(PAUSA_BATCHEXECUTE_SEGUNDOS)
                if resolvida and "news.google.com" not in (urlparse(resolvida).hostname or "").lower():
                    return normalizar_url(resolvida)
            except Exception as exc:
                logger.debug("Tentativa %d falhou ao resolver %s: %s", tentativa + 1, codigo[:18], exc)

    # 3. Fallback por redirecionamento HTTP simples
    try:
        resp = sessao.get(url, allow_redirects=True, timeout=10)
        final_host = (urlparse(resp.url).hostname or "").lower()
        if final_host and "news.google.com" not in final_host:
            return normalizar_url(resp.url)
    except Exception as exc:
        logger.debug("Fallback redirect falhou para %s: %s", url[:60], exc)

    return None


# ---------------------------------------------------------------------------
# Coleta de RSS por fonte
# ---------------------------------------------------------------------------

def baixar_feed(url: str, sessao: requests.Session) -> list[dict[str, Any]]:
    """Baixa e interpreta um feed RSS/Atom retornando entradas com data válida."""
    resp = sessao.get(url, timeout=TIMEOUT_HTTP)
    resp.raise_for_status()
    feed = feedparser.parse(resp.content)

    itens: list[dict[str, Any]] = []
    for entry in feed.entries:
        titulo = limpar_titulo(str(entry.get("title", "")))
        link = str(entry.get("link", "")).strip()
        dt_pub = extrair_data_publicacao(entry)

        # Ignora itens sem manchete, link ou data real (nunca inventamos dados)
        if not titulo or not link or dt_pub is None:
            continue

        itens.append({"titulo": titulo, "link": link, "dt": dt_pub})
    return itens


def coletar_fonte(fonte: str) -> list[dict[str, Any]]:
    """Coleta, resolve URLs e valida itens de uma única fonte."""
    cfg = FONTES_CONFIG[fonte]
    sessao = obter_sessao()
    brutos: list[dict[str, Any]] = []

    # Tenta feeds RSS diretos primeiro
    for rss_url in cfg.get("rss_direto", []):
        try:
            encontrados = baixar_feed(rss_url, sessao)
            brutos.extend(encontrados)
            logger.info("[%s] RSS direto retornou %d itens brutos.", fonte, len(encontrados))
        except Exception as exc:
            logger.warning("[%s] Falha no RSS direto (%s): %s", fonte, rss_url, exc)

    # Usa Google Notícias RSS se não houver RSS direto ou se o direto falhou/veio vazio
    if not brutos and cfg.get("rss_google"):
        minimo = cfg.get("complementar_se_menor_que", 0)
        for idx, rss_url in enumerate(cfg["rss_google"]):
            if idx > 0 and len(brutos) >= minimo:
                break
            try:
                encontrados = baixar_feed(rss_url, sessao)
                brutos.extend(encontrados)
                logger.info("[%s] Google Notícias RSS #%d retornou %d itens brutos.", fonte, idx + 1, len(encontrados))
            except Exception as exc:
                logger.warning("[%s] Falha no Google Notícias RSS #%d: %s", fonte, idx + 1, exc)

    if not brutos:
        logger.warning("[%s] Nenhum item bruto encontrado nesta coleta.", fonte)
        return []

    # Ordena dos mais recentes para os mais antigos, descarta antigos (> MAX_IDADE_DIAS) e remove repetidos
    agora = datetime.now(FUSO_BRASILIA)
    limite_idade = agora - timedelta(days=MAX_IDADE_DIAS)
    brutos.sort(key=lambda item: item["dt"], reverse=True)
    vistos_brutos: set[str] = set()
    filtrados_pre: list[dict[str, Any]] = []
    for item in brutos:
        if item["dt"] < limite_idade:
            continue
        if item["link"] in vistos_brutos:
            continue
        vistos_brutos.add(item["link"])
        # Pré-filtro de título para evitar resolver URLs claramente fora de assunto
        if not cfg.get("dedicada"):
            t_norm = normalizar_titulo(item["titulo"])
            if not any(termo in t_norm for termo in ("botafogo", "glorioso", "alvinegro", "nilton santos", "engenhao")):
                continue
        filtrados_pre.append(item)
        if len(filtrados_pre) >= MAX_ITENS_POR_FONTE:
            break

    # Resolve URLs intermediárias do Google Notícias e aplica validação estrita
    candidatos: list[dict[str, Any]] = []
    for item in filtrados_pre:
        url_final = resolver_url_google_noticias(item["link"], sessao)
        if not url_final:
            logger.debug("[%s] Não foi possível resolver URL de '%s'.", fonte, item["titulo"])
            continue
        if not url_valida_para_fonte(url_final, fonte):
            logger.debug("[%s] URL descartada pelas regras de fonte: %s", fonte, url_final)
            continue
        if not eh_botafogo_rj(item["titulo"], url_final, fonte):
            logger.debug("[%s] Item descartado (não é Botafogo-RJ): %s", fonte, item["titulo"])
            continue

        candidatos.append(
            {
                "titulo": item["titulo"],
                "fonte": fonte,
                "url": url_final,
                "dt": item["dt"],
                "publicado_em": item["dt"].isoformat(),
            }
        )

    logger.info("[%s] %d itens válidos após resolução e validação.", fonte, len(candidatos))
    return candidatos


# ---------------------------------------------------------------------------
# Deduplicação híbrida por similaridade e tokens-chave com prioridade
# ---------------------------------------------------------------------------

def extrair_tokens_chave(titulo: str) -> set[str]:
    """Extrai palavras significativas (>= 3 letras) ignorando termos genéricos de futebol."""
    norm = normalizar_titulo(titulo)
    return {
        tok
        for tok in norm.split()
        if len(tok) >= 3 and tok not in STOPWORDS_DEDUP
    }


def _sao_duplicatas(
    norm_a: str,
    tokens_a: set[str],
    dt_a: datetime,
    norm_b: str,
    tokens_b: set[str],
    dt_b: datetime,
) -> bool:
    """Combina SequenceMatcher com sobreposição de tokens-chave em janela de ±48h."""
    seq = SequenceMatcher(None, norm_a, norm_b).ratio()
    if seq >= LIMIAR_SIMILARIDADE:
        return True

    diff_horas = abs((dt_a - dt_b).total_seconds()) / 3600.0
    if diff_horas > JANELA_DEDUP_HORAS:
        return False

    if len(tokens_a) < 2 or len(tokens_b) < 2:
        return False

    inter = tokens_a & tokens_b
    if len(inter) < 2:
        return False

    contencao = len(inter) / min(len(tokens_a), len(tokens_b))
    jaccard = len(inter) / len(tokens_a | tokens_b)
    return contencao >= 0.65 and (seq >= 0.45 or jaccard >= 0.50)


def deduplicar_noticias(candidatos: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Mantém apenas uma versão de cada notícia combinando SequenceMatcher >= 0.68
    e tokens-chave relevantes em ±48h, respeitando: ge > O Globo > ESPN > Lance! > FogãoNET.
    """
    ordenados = sorted(
        candidatos,
        key=lambda item: (PRIORIDADE_FONTES[item["fonte"]], -item["dt"].timestamp()),
    )

    aceitas: list[dict[str, Any]] = []
    urls_aceitas: set[str] = set()
    assinaturas_aceitas: list[tuple[str, set[str], datetime]] = []

    for cand in ordenados:
        if cand["url"] in urls_aceitas:
            continue

        titulo_norm = normalizar_titulo(cand["titulo"])
        if not titulo_norm:
            continue
        tokens = extrair_tokens_chave(cand["titulo"])

        eh_duplicata = any(
            _sao_duplicatas(titulo_norm, tokens, cand["dt"], norm_e, tokens_e, dt_e)
            for norm_e, tokens_e, dt_e in assinaturas_aceitas
        )
        if eh_duplicata:
            logger.debug("Duplicata descartada [%s]: %s", cand["fonte"], cand["titulo"])
            continue

        aceitas.append(cand)
        urls_aceitas.add(cand["url"])
        assinaturas_aceitas.append((titulo_norm, tokens, cand["dt"]))

    return aceitas


# ---------------------------------------------------------------------------
# Pré-limpeza HTML, data real da página e extração com trafilatura
# ---------------------------------------------------------------------------

def _parse_iso_seguro(valor: str) -> datetime | None:
    """Converte strings ISO-8601 comuns de meta/JSON-LD/<time> para America/Sao_Paulo."""
    if not valor:
        return None
    limpo = valor.strip()
    if len(limpo) < 10:
        return None
    try:
        dt = datetime.fromisoformat(limpo.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=FUSO_BRASILIA)
        return dt.astimezone(FUSO_BRASILIA)
    except ValueError:
        return None


def extrair_data_da_pagina(html_bruto: str, dt_rss: datetime) -> datetime:
    """
    Refina o horário de publicação usando metadados da própria reportagem
    (article:published_time, JSON-LD datePublished ou <time datetime>) para
    corrigir arredondamentos (ex.: 05:00) do Google Notícias.
    """
    if not html_bruto:
        return dt_rss

    agora = datetime.now(FUSO_BRASILIA)
    candidatos_meta: list[str] = []
    candidatos_ld: list[str] = []
    candidatos_time: list[str] = []

    try:
        tree = lxml_html.fromstring(html_bruto)
        candidatos_meta.extend(
            tree.xpath(
                '//meta[@property="article:published_time" or @name="publish-date" '
                'or @itemprop="datePublished" or @name="date"]/@content'
            )
        )
        for script_txt in tree.xpath('//script[@type="application/ld+json"]/text()'):
            try:
                obj = json.loads(script_txt)
            except Exception:
                continue
            objs = (
                obj
                if isinstance(obj, list)
                else (obj.get("@graph", [obj]) if isinstance(obj, dict) else [])
            )
            for item in objs:
                if not isinstance(item, dict):
                    continue
                tipo = str(item.get("@type", ""))
                if any(k in tipo for k in ("Article", "Reportage", "News")):
                    dp = item.get("datePublished")
                    if isinstance(dp, str):
                        candidatos_ld.append(dp)
        candidatos_time.extend(tree.xpath("//time/@datetime"))
    except Exception:
        return dt_rss

    for grupo in (candidatos_meta, candidatos_ld, candidatos_time):
        for bruto in grupo:
            dt = _parse_iso_seguro(bruto)
            if dt is None:
                continue
            if dt > agora + timedelta(minutes=10):
                continue
            if abs((dt - dt_rss).total_seconds()) > 7 * 86400:
                continue
            return dt

    return dt_rss


def limpar_html_antes_extracao(html_bruto: str) -> str:
    """
    Remove elementos de navegação, rodapé, legendas <figcaption> e links <a>
    que envolvem blocos (<p>, <h*>, <div>) — eliminando cards de 'Outras notícias'
    aninhados em <article> (ex.: Lance!) antes da extração pelo trafilatura.
    """
    try:
        tree = lxml_html.fromstring(html_bruto)
    except Exception:
        return html_bruto

    alvos_remover = list(tree.xpath("//aside | //nav | //footer | //figcaption"))
    alvos_remover.extend(
        tree.xpath(
            "//article//a[.//p or .//h1 or .//h2 or .//h3 or .//h4 or .//div] | "
            "//main//a[.//p or .//h1 or .//h2 or .//h3 or .//h4 or .//div]"
        )
    )

    for el in alvos_remover:
        pai = el.getparent()
        if pai is not None:
            pai.remove(el)

    try:
        return lxml_html.tostring(tree, encoding="unicode")
    except Exception:
        return html_bruto


def limpar_texto_extraido(texto: str | None, titulo: str = "") -> str | None:
    """Remove boilerplate, paywall, título repetido, bylines iniciais e legendas de foto."""
    if not texto:
        return None

    texto_lower = texto.lower()
    if len(texto.strip()) < 900 and any(frase in texto_lower for frase in TERMOS_PAYWALL_BLOCO):
        return None

    titulo_norm = normalizar_titulo(titulo) if titulo else ""

    # O trafilatura separa parágrafos com quebra de linha simples (\n); preservamos cada um com \n\n.
    paragrafos_limpos: list[str] = []
    for linha in texto.splitlines():
        l_strip = re.sub(r"\s+", " ", linha).strip()
        if not l_strip:
            continue
        if any(padrao.match(l_strip) for padrao in PADROES_LINHA_BOILERPLATE):
            continue
        if len(l_strip) < 220 and (
            PADRAO_LEGENDA_FOTO_INICIO.match(l_strip)
            or PADRAO_LEGENDA_FOTO_MEIO.search(l_strip)
        ):
            continue
        paragrafos_limpos.append(l_strip)

    # Remove título duplicado e linhas de assinatura/data/compartilhar apenas no topo
    indice_inicio = 0
    while indice_inicio < len(paragrafos_limpos) and indice_inicio < 5:
        atual = paragrafos_limpos[indice_inicio]
        if (
            indice_inicio == 0
            and titulo_norm
            and SequenceMatcher(None, normalizar_titulo(atual), titulo_norm).ratio() >= 0.85
        ):
            indice_inicio += 1
            continue
        if any(padrao.match(atual) for padrao in PADROES_BYLINE_INICIAL):
            indice_inicio += 1
            continue
        break

    paragrafos_finais = paragrafos_limpos[indice_inicio:]
    # Checagem extra caso um título repetido tenha ficado logo após uma linha de byline
    if (
        paragrafos_finais
        and titulo_norm
        and SequenceMatcher(None, normalizar_titulo(paragrafos_finais[0]), titulo_norm).ratio() >= 0.85
    ):
        paragrafos_finais = paragrafos_finais[1:]

    resultado = "\n\n".join(paragrafos_finais).strip()
    if len(resultado) < MIN_CARACTERES_TEXTO:
        return None
    if any(frase in resultado.lower()[:400] for frase in TERMOS_PAYWALL_BLOCO) and len(resultado) < 700:
        return None

    return resultado


def extrair_texto_completo(item: dict[str, Any]) -> dict[str, Any]:
    """Baixa a página com User-Agent iPhone/Safari, refina a data e extrai texto limpo."""
    sessao = obter_sessao()
    url = item["url"]
    texto_limpo: str | None = None
    publicado_em = item["publicado_em"]

    try:
        resp = sessao.get(url, timeout=TIMEOUT_HTTP, allow_redirects=True)
        # Se redirecionar para um domínio proibido ou paywall/erro HTTP, não extrai
        if resp.status_code < 400 and not url_proibida(resp.url):
            # Garante decodificação UTF-8 correta quando o servidor omite charset
            if resp.encoding is None or resp.encoding.lower() == "iso-8859-1":
                resp.encoding = resp.apparent_encoding or "utf-8"

            html_bruto = resp.text
            dt_refinado = extrair_data_da_pagina(html_bruto, item["dt"])
            publicado_em = dt_refinado.isoformat()

            html_limpo = limpar_html_antes_extracao(html_bruto)
            extraido = trafilatura.extract(
                html_limpo,
                url=url,
                include_comments=False,
                include_tables=False,
                no_fallback=False,
                favor_precision=True,
                deduplicate=True,
            )
            texto_limpo = limpar_texto_extraido(extraido, titulo=item["titulo"])
    except Exception as exc:
        logger.debug("[%s] Falha ao extrair texto de %s: %s", item["fonte"], url, exc)

    doc_id = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    return {
        "id": doc_id,
        "titulo": item["titulo"],
        "fonte": item["fonte"],
        "url": url,
        "publicado_em": publicado_em,
        "texto_completo": bool(texto_limpo),
        "texto": texto_limpo if texto_limpo else None,
    }


# ---------------------------------------------------------------------------
# Próximo jogo (endpoint público da ESPN, fonte permitida)
# ---------------------------------------------------------------------------

def normalizar_estadio(nome: str) -> str:
    """Padroniza o nome do estádio para exibição amigável em português."""
    if not nome:
        return "A definir"
    chave = remover_acentos(nome).lower().strip()
    return MAPA_ESTADIOS.get(chave, nome.strip())


def normalizar_clube(nome: str) -> str:
    """Corrige acentuação de nomes de clubes retornados pela ESPN sem diacríticos."""
    if not nome:
        return "A definir"
    chave = remover_acentos(nome).lower().strip()
    return MAPA_CLUBES.get(chave, nome.strip())


def atualizar_proximo_jogo() -> None:
    """
    Atualiza data/proximo_jogo.json usando o endpoint público da ESPN.
    Se a consulta falhar ou não retornar evento, preserva o arquivo existente.
    """
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sessao = obter_sessao()

    padrao = {
        "adversario": "A definir",
        "competicao": "A definir",
        "data": "",
        "hora": "",
        "estadio": "A definir",
        "mando": "casa",
    }

    try:
        resp = sessao.get(URL_ESPN_BOTAFOGO, timeout=TIMEOUT_HTTP)
        resp.raise_for_status()
        dados = resp.json()
        proximos = dados.get("team", {}).get("nextEvent", [])
        if not proximos:
            logger.info("[Próximo jogo] Nenhum evento futuro retornado pela ESPN.")
            if not PROXIMO_JOGO_PATH.exists():
                PROXIMO_JOGO_PATH.write_text(
                    json.dumps(padrao, ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8",
                )
            return

        evento = proximos[0]
        comp = (evento.get("competitions") or [{}])[0]
        competidores = comp.get("competitors") or []

        adversario = "A definir"
        mando = "casa"
        for c in competidores:
            if str(c.get("id")) == "6086":
                if str(c.get("homeAway", "")).lower() == "away":
                    mando = "fora"
            else:
                adversario = normalizar_clube(str(c.get("team", {}).get("displayName", "A definir")))

        competicao = str(
            evento.get("league", {}).get("name")
            or evento.get("season", {}).get("displayName")
            or "A definir"
        ).strip()

        data_iso = str(evento.get("date", "")).strip()
        data_fmt = ""
        hora_fmt = ""
        if data_iso:
            dt_utc = datetime.fromisoformat(data_iso.replace("Z", "+00:00"))
            dt_br = dt_utc.astimezone(FUSO_BRASILIA)
            data_fmt = dt_br.strftime("%d/%m/%Y")
            hora_fmt = dt_br.strftime("%H:%M")

        estadio_bruto = str(comp.get("venue", {}).get("fullName", "")).strip()
        estadio = normalizar_estadio(estadio_bruto)

        proximo = {
            "adversario": adversario,
            "competicao": competicao,
            "data": data_fmt,
            "hora": hora_fmt,
            "estadio": estadio,
            "mando": mando,
        }

        if PROXIMO_JOGO_PATH.exists():
            try:
                anterior = json.loads(PROXIMO_JOGO_PATH.read_text(encoding="utf-8"))
                if anterior == proximo:
                    logger.info("[Próximo jogo] Sem alterações (arquivo preservado).")
                    return
            except Exception:
                pass

        PROXIMO_JOGO_PATH.write_text(
            json.dumps(proximo, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        confronto = f"{adversario} x Botafogo" if mando == "fora" else f"Botafogo x {adversario}"
        logger.info(
            "[Próximo jogo] Atualizado: %s (%s) - %s %s - %s",
            confronto,
            competicao,
            data_fmt,
            hora_fmt,
            estadio,
        )
    except Exception as exc:
        logger.warning("[Próximo jogo] Falha ao consultar ESPN (arquivo existente preservado): %s", exc)
        if not PROXIMO_JOGO_PATH.exists():
            PROXIMO_JOGO_PATH.write_text(
                json.dumps(padrao, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )


# ---------------------------------------------------------------------------
# Execução principal
# ---------------------------------------------------------------------------

def executar_coleta() -> dict[str, Any]:
    """Executa a coleta completa, deduplicação, extração limpa e gravação condicional do JSON."""
    inicio = time.monotonic()
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    todos_candidatos: list[dict[str, Any]] = []
    for fonte in ORDEM_FILTROS:
        try:
            todos_candidatos.extend(coletar_fonte(fonte))
        except Exception as exc:
            # Garante isolamento total caso ocorra exceção inesperada
            logger.error("[%s] Erro inesperado na coleta da fonte: %s", fonte, exc)

    deduplicados = deduplicar_noticias(todos_candidatos)
    logger.info(
        "Deduplicação concluída: %d -> %d notícias únicas.",
        len(todos_candidatos),
        len(deduplicados),
    )

    # Extração paralela controlada do texto completo e refinamento da data real
    noticias_finais: list[dict[str, Any]] = []
    if deduplicados:
        with ThreadPoolExecutor(max_workers=MAX_WORKERS_EXTRACAO) as pool:
            futuros = [pool.submit(extrair_texto_completo, item) for item in deduplicados]
            for futuro in as_completed(futuros):
                try:
                    noticias_finais.append(futuro.result())
                except Exception as exc:
                    logger.warning("Erro inesperado na extração paralela: %s", exc)

    # Ordenação final estrita: da mais nova para a mais antiga (após refinamento de datas)
    noticias_finais.sort(
        key=lambda n: datetime.fromisoformat(n["publicado_em"]),
        reverse=True,
    )

    # Contagem honesta por fonte (inclusive 0)
    contagem_fontes = {fonte: 0 for fonte in ORDEM_FILTROS}
    for noticia in noticias_finais:
        contagem_fontes[noticia["fonte"]] += 1

    # Guarda contra commits vazios: não reescreve data/noticias.json se nada mudou no conteúdo
    sem_alteracoes = False
    if NOTICIAS_PATH.exists():
        try:
            antigo = json.loads(NOTICIAS_PATH.read_text(encoding="utf-8"))
            if (
                antigo.get("contagem_fontes") == contagem_fontes
                and antigo.get("noticias") == noticias_finais
            ):
                sem_alteracoes = True
                resultado = antigo
        except Exception:
            pass

    if not sem_alteracoes:
        resultado = {
            "atualizado_em": datetime.now(FUSO_BRASILIA).isoformat(),
            "contagem_fontes": contagem_fontes,
            "noticias": noticias_finais,
        }
        NOTICIAS_PATH.write_text(
            json.dumps(resultado, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    else:
        logger.info("Nenhuma alteração nas notícias; atualizado_em e arquivo preservados.")

    atualizar_proximo_jogo()

    com_texto = sum(1 for n in noticias_finais if n["texto_completo"])
    duracao = time.monotonic() - inicio
    logger.info(
        "Coleta finalizada em %.1fs | Total: %d (%d com texto completo) | Fontes: %s",
        duracao,
        len(noticias_finais),
        com_texto,
        contagem_fontes,
    )
    return resultado


if __name__ == "__main__":
    executar_coleta()
