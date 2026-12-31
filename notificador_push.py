#!/usr/bin/env python3
"""
Notificador Web Push da Central do Botafogo (VAPID / RFC 8030 + Declarative Web Push).

- Lê o diff gerado por coletor.py (PUSH_DIFF_PATH) após cada coleta.
- Filtra apenas notícias realmente novas, recentes (últimas 18h), ainda não lidas
  no Supabase e que não sejam duplicatas de matérias anteriores (ex.: troca de
  vencedor na deduplicação FogãoNET -> ge).
- Busca assinaturas em public.push_subscriptions no Supabase e envia notificações
  compatíveis com iOS Safari PWA (Declarative Web Push + fallback via Service Worker)
  e Desktop (Chrome/Edge/Firefox).
- Remove automaticamente assinaturas expiradas (HTTP 404/410).
- Nunca interrompe o workflow do GitHub Actions em caso de falha de rede/push.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta
import json
import logging
import os
from pathlib import Path
import sys
from typing import Any
from urllib.parse import quote, urlparse

from py_vapid import Vapid02
from pywebpush import WebPushException, webpush
import requests

from coletor import (
    FUSO_BRASILIA,
    MAX_IDADE_DIAS,
    NOTICIAS_PATH,
    _parse_iso_seguro,
    _sao_duplicatas,
    extrair_tokens_chave,
    normalizar_titulo,
)

# ---------------------------------------------------------------------------
# Configurações (podem ser sobrescritas por variáveis de ambiente)
# ---------------------------------------------------------------------------

SUPABASE_URL = os.environ.get(
    "SUPABASE_URL",
    "https://hciinamkgxlsvpqzwhjl.supabase.co",
).rstrip("/")
SUPABASE_ANON_KEY = os.environ.get(
    "SUPABASE_ANON_KEY",
    "sb_publishable_LuC2zd9XeF9PGwnXMpkm9A_rjl8hCFn",
).strip()
VAPID_SUBJECT = os.environ.get(
    "VAPID_SUBJECT",
    "https://hevinho.github.io",
).strip()
APP_URL = "https://hevinho.github.io/central-do-botafogo/"

SUPABASE_ENDPOINT_STATUS = f"{SUPABASE_URL}/rest/v1/status_noticias"
SUPABASE_ENDPOINT_PUSH = f"{SUPABASE_URL}/rest/v1/push_subscriptions"

JANELA_RECENTE_PUSH_HORAS = 18
TTL_PUSH_SEGUNDOS = 14400  # 4h (> 0 obrigatório no Apple APNs e Edge WNS)
TIMEOUT_SUPABASE = 10
TIMEOUT_PUSH = 15
LIMITE_PAYLOAD_BYTES = 3900  # Limite RFC 8291 é 3993 bytes de plaintext

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("notificador_push")


# ---------------------------------------------------------------------------
# Supabase REST API helpers
# ---------------------------------------------------------------------------

def criar_headers_supabase(extras: dict[str, str] | None = None) -> dict[str, str]:
    """
    Monta headers REST do Supabase.
    Chaves novas (`sb_publishable_*`) não são JWT e devem ir apenas em `apikey`.
    """
    headers: dict[str, str] = {"apikey": SUPABASE_ANON_KEY}
    if not SUPABASE_ANON_KEY.startswith("sb_"):
        headers["Authorization"] = f"Bearer {SUPABASE_ANON_KEY}"
    if extras:
        headers.update(extras)
    return headers


def buscar_ids_ocultas_supabase(sessao: requests.Session) -> set[str] | None:
    """Consulta IDs já marcados como lidos/descartados no Supabase."""
    try:
        url = f"{SUPABASE_ENDPOINT_STATUS}?select=id_noticia&order=atualizado_em.desc&limit=1000"
        resp = sessao.get(
            url,
            headers=criar_headers_supabase({"Accept": "application/json"}),
            timeout=TIMEOUT_SUPABASE,
        )
        if not resp.ok:
            logger.warning(
                "[Supabase] Falha no GET de status_noticias (HTTP %s).",
                resp.status_code,
            )
            return None
        dados = resp.json()
        if not isinstance(dados, list):
            return None
        return {
            str(row["id_noticia"])
            for row in dados
            if isinstance(row, dict) and row.get("id_noticia")
        }
    except Exception as exc:
        logger.warning("[Supabase] Erro de rede ao buscar status_noticias: %s", exc)
        return None


def limpar_status_antigos_supabase(
    sessao: requests.Session | None = None,
    dias: int = MAX_IDADE_DIAS,
) -> bool:
    """Remove registros de status_noticias mais antigos que `dias` para manter a tabela enxuta."""
    cliente = sessao or requests.Session()
    limite_iso = (datetime.now(FUSO_BRASILIA) - timedelta(days=dias)).isoformat()
    try:
        url = f"{SUPABASE_ENDPOINT_STATUS}?atualizado_em=lt.{quote(limite_iso, safe='')}"
        resp = cliente.delete(
            url,
            headers=criar_headers_supabase(),
            timeout=TIMEOUT_SUPABASE,
        )
        if not resp.ok:
            logger.warning(
                "[Supabase] Falha ao limpar status_noticias antigos (HTTP %s).",
                resp.status_code,
            )
            return False
        return True
    except Exception as exc:
        logger.warning("[Supabase] Erro de rede ao limpar status_noticias antigos: %s", exc)
        return False


def buscar_assinaturas_supabase(sessao: requests.Session) -> list[dict[str, str]]:
    """Consulta assinaturas Web Push em public.push_subscriptions."""
    try:
        url = f"{SUPABASE_ENDPOINT_PUSH}?select=endpoint,p256dh,auth"
        resp = sessao.get(
            url,
            headers=criar_headers_supabase({"Accept": "application/json"}),
            timeout=TIMEOUT_SUPABASE,
        )
        if resp.status_code == 404:
            logger.info(
                "[Supabase] Tabela push_subscriptions ainda não existe (HTTP 404). Nenhum push enviado."
            )
            return []
        if not resp.ok:
            logger.warning(
                "[Supabase] Falha no GET de push_subscriptions (HTTP %s).",
                resp.status_code,
            )
            return []
        dados = resp.json()
        if not isinstance(dados, list):
            return []
        validas: list[dict[str, str]] = []
        for row in dados:
            if not isinstance(row, dict):
                continue
            endpoint = str(row.get("endpoint") or "").strip()
            p256dh = str(row.get("p256dh") or "").strip()
            auth = str(row.get("auth") or "").strip()
            if endpoint.startswith("https://") and p256dh and auth:
                validas.append({"endpoint": endpoint, "p256dh": p256dh, "auth": auth})
        return validas
    except Exception as exc:
        logger.warning("[Supabase] Erro de rede ao buscar push_subscriptions: %s", exc)
        return []


def remover_assinatura_supabase(sessao: requests.Session, endpoint: str) -> None:
    """Remove do Supabase uma assinatura expirada/inválida (404/410)."""
    try:
        url = f"{SUPABASE_ENDPOINT_PUSH}?endpoint=eq.{quote(endpoint, safe='')}"
        resp = sessao.delete(
            url,
            headers=criar_headers_supabase(),
            timeout=TIMEOUT_SUPABASE,
        )
        if resp.ok:
            logger.info("[Supabase] Assinatura expirada removida com sucesso.")
        else:
            logger.warning(
                "[Supabase] Falha ao remover assinatura expirada (HTTP %s).",
                resp.status_code,
            )
    except Exception as exc:
        logger.warning("[Supabase] Erro de rede ao remover assinatura expirada: %s", exc)


# ---------------------------------------------------------------------------
# Detecção de notícias realmente novas e payload Declarative Web Push
# ---------------------------------------------------------------------------

def detectar_novas_para_push(
    antigas: list[dict[str, Any]],
    atuais: list[dict[str, Any]],
    ids_ocultas: set[str] | None = None,
    agora: datetime | None = None,
) -> list[dict[str, Any]]:
    """
    Retorna apenas notícias realmente novas e recentes que merecem push:
      1. Ignora se `antigas` estiver vazia (primeira coleta).
      2. Ignora IDs/URLs já presentes em `antigas`.
      3. Ignora IDs já lidos/descartados no Supabase.
      4. Ignora matérias mais antigas que `JANELA_RECENTE_PUSH_HORAS`.
      5. Ignora duplicatas por título/tokens-chave (evita falso aviso quando
         muda o vencedor da deduplicação entre fontes).
    """
    if not antigas:
        return []

    ocultas = ids_ocultas or set()
    ref_agora = agora.astimezone(FUSO_BRASILIA) if agora else datetime.now(FUSO_BRASILIA)
    limite_data = ref_agora - timedelta(hours=JANELA_RECENTE_PUSH_HORAS)

    ids_antigos: set[str] = set()
    urls_antigas: set[str] = set()
    assinaturas_antigas: list[tuple[str, set[str], datetime]] = []

    for item in antigas:
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("id") or "").strip()
        item_url = str(item.get("url") or "").strip()
        if item_id:
            ids_antigos.add(item_id)
        if item_url:
            urls_antigas.add(item_url)
        norm = normalizar_titulo(str(item.get("titulo") or ""))
        dt = _parse_iso_seguro(str(item.get("publicado_em") or ""))
        if norm and dt:
            assinaturas_antigas.append(
                (norm, extrair_tokens_chave(str(item.get("titulo") or "")), dt)
            )

    novas: list[tuple[datetime, dict[str, Any]]] = []
    for item in atuais:
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("id") or "").strip()
        item_url = str(item.get("url") or "").strip()
        if not item_id:
            continue
        if item_id in ids_antigos or (item_url and item_url in urls_antigas):
            continue
        if item_id in ocultas:
            continue

        dt_pub = _parse_iso_seguro(str(item.get("publicado_em") or ""))
        if not dt_pub or dt_pub < limite_data:
            continue

        titulo = str(item.get("titulo") or "").strip()
        norm = normalizar_titulo(titulo)
        if not norm:
            continue
        tokens = extrair_tokens_chave(titulo)

        eh_duplicata = any(
            _sao_duplicatas(norm, tokens, dt_pub, norm_a, tokens_a, dt_a)
            for norm_a, tokens_a, dt_a in assinaturas_antigas
        )
        if eh_duplicata:
            continue

        novas.append((dt_pub, item))

    novas.sort(key=lambda par: par[0], reverse=True)
    return [par[1] for par in novas]


def montar_payload_push(
    novas: list[dict[str, Any]],
    badge_count: int,
    teste: bool = False,
) -> dict[str, Any]:
    """
    Monta payload JSON no formato Declarative Web Push (iOS 18.4+ / Safari 26+)
    retrocompatível com o handler `push` do Service Worker em qualquer navegador.
    """
    badge_seguro = max(0, int(badge_count))

    if teste:
        titulo = "Central do Botafogo"
        if novas:
            fonte = str(novas[0].get("fonte") or "").strip()
            manchete = str(novas[0].get("titulo") or "").strip()
            resumo = f"{fonte}: {manchete}" if fonte else manchete
            corpo = f"Avisos ativados! Última: {resumo[:130]}"
        else:
            corpo = "Avisos ativados! Quando sair notícia nova, o destaque aparecerá no ícone."
    elif len(novas) == 1:
        fonte = str(novas[0].get("fonte") or "Notícia").strip()
        titulo = f"Central do Botafogo · {fonte}"
        corpo = str(novas[0].get("titulo") or "").strip()[:180]
    else:
        fonte = str(novas[0].get("fonte") or "").strip()
        manchete = str(novas[0].get("titulo") or "").strip()[:140]
        titulo = f"Central do Botafogo ({len(novas)} novas)"
        corpo = f"{fonte}: {manchete}" if fonte else manchete

    payload: dict[str, Any] = {
        "web_push": 8030,
        "notification": {
            "title": titulo,
            "body": corpo,
            "navigate": APP_URL,
            "tag": "central-botafogo-novidades",
            "lang": "pt-BR",
            "dir": "auto",
            "silent": False,
            "data": {
                "url": APP_URL,
                "novas": len(novas),
                "badge": badge_seguro,
            },
        },
        "app_badge": badge_seguro,
    }

    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if len(encoded) > LIMITE_PAYLOAD_BYTES:
        payload["notification"]["body"] = corpo[:80]
    return payload


def carregar_vapid_privada(chave_str: str) -> Vapid02:
    """Aceita chave privada VAPID em base64url raw (32 bytes) ou PEM."""
    limpa = chave_str.strip()
    if "-----BEGIN" in limpa:
        return Vapid02.from_pem(limpa.encode("utf-8"))
    return Vapid02.from_raw(limpa.encode("ascii"))


# ---------------------------------------------------------------------------
# Disparo de notificações
# ---------------------------------------------------------------------------

def _ler_json_seguro(caminho: Path) -> dict[str, Any] | None:
    if not caminho.exists():
        return None
    try:
        dados = json.loads(caminho.read_text(encoding="utf-8"))
        return dados if isinstance(dados, dict) else None
    except Exception as exc:
        logger.warning("Falha ao ler JSON %s: %s", caminho, exc)
        return None


def enviar_notificacoes_push(diff_path: str | None = None, teste: bool = False) -> int:
    """Executa o fluxo completo de detecção e envio. Retorna total de envios com sucesso."""
    vapid_priv_raw = os.environ.get("VAPID_PRIVATE_KEY", "").strip()
    if not vapid_priv_raw:
        logger.info("VAPID_PRIVATE_KEY não configurada; etapa de push ignorada.")
        return 0

    try:
        vapid_obj = carregar_vapid_privada(vapid_priv_raw)
    except Exception as exc:
        logger.warning("Falha ao carregar VAPID_PRIVATE_KEY: %s", exc)
        return 0

    antigas: list[dict[str, Any]] = []
    atuais: list[dict[str, Any]] = []
    alterou = False

    if diff_path:
        diff_dados = _ler_json_seguro(Path(diff_path))
        if diff_dados:
            alterou = bool(diff_dados.get("alterou"))
            antigas = diff_dados.get("antigas") or []
            atuais = diff_dados.get("atuais") or []

    if teste and not atuais:
        base_dados = _ler_json_seguro(NOTICIAS_PATH)
        if base_dados:
            atuais = base_dados.get("noticias") or []

    if not teste and not alterou:
        logger.info("Nenhuma alteração na coleta; nenhum push a enviar.")
        return 0

    sessao = requests.Session()
    ids_ocultas = buscar_ids_ocultas_supabase(sessao)

    if teste:
        novas = atuais[:1]
    else:
        novas = detectar_novas_para_push(antigas, atuais, ids_ocultas)
        if not novas:
            logger.info("Nenhuma notícia realmente nova e recente para push.")
            return 0

    if ids_ocultas is not None:
        nao_lidas = sum(1 for n in atuais if str(n.get("id") or "") not in ids_ocultas)
        badge_count = max(len(novas) if not teste else 1, nao_lidas)
    else:
        badge_count = max(1, len(novas))

    assinaturas = buscar_assinaturas_supabase(sessao)
    if not assinaturas:
        logger.info("Nenhuma assinatura Web Push registrada no momento.")
        return 0

    payload = montar_payload_push(novas, badge_count=badge_count, teste=teste)
    payload_json = json.dumps(payload, ensure_ascii=False)

    enviados = 0
    for sub in assinaturas:
        endpoint = sub["endpoint"]
        parsed = urlparse(endpoint)
        if parsed.scheme != "https" or not parsed.netloc:
            continue

        # Cria um dict novo a cada envio: pywebpush muta vapid_claims com aud/exp.
        vapid_claims = {
            "sub": VAPID_SUBJECT,
            "aud": f"{parsed.scheme}://{parsed.netloc}",
        }
        subscription_info = {
            "endpoint": endpoint,
            "keys": {
                "p256dh": sub["p256dh"],
                "auth": sub["auth"],
            },
        }

        try:
            resp = webpush(
                subscription_info=subscription_info,
                data=payload_json,
                vapid_private_key=vapid_obj,
                vapid_claims=vapid_claims,
                ttl=TTL_PUSH_SEGUNDOS,
                headers={
                    "Topic": "central-botafogo-novas",
                    "Urgency": "normal",
                },
                timeout=TIMEOUT_PUSH,
                requests_session=sessao,
            )
            enviados += 1
            apns_id = getattr(resp, "headers", {}).get("apns-id") if resp is not None else None
            if apns_id:
                logger.info("Push enviado para %s (apns-id=%s).", parsed.netloc, apns_id)
            else:
                logger.info("Push enviado para %s (badge=%d).", parsed.netloc, badge_count)
        except WebPushException as exc:
            resp_err = exc.response
            status_code = getattr(resp_err, "status_code", None)
            apns_id = getattr(resp_err, "headers", {}).get("apns-id") if resp_err is not None else None
            logger.warning(
                "Falha ao enviar push para %s (HTTP %s%s): %s",
                parsed.netloc,
                status_code,
                f", apns-id={apns_id}" if apns_id else "",
                exc,
            )
            if status_code in (404, 410):
                remover_assinatura_supabase(sessao, endpoint)
        except Exception as exc:
            logger.warning("Erro inesperado ao enviar push para %s: %s", parsed.netloc, exc)

    logger.info(
        "Etapa Web Push concluída: %d/%d envio(s) | novas=%d | badge=%d | teste=%s",
        enviados,
        len(assinaturas),
        len(novas),
        badge_count,
        teste,
    )
    return enviados


def main() -> int:
    parser = argparse.ArgumentParser(description="Envia notificações Web Push da Central do Botafogo.")
    parser.add_argument(
        "--diff",
        default=os.environ.get("PUSH_DIFF_PATH", "").strip(),
        help="Caminho do JSON de diff gerado por coletor.py",
    )
    parser.add_argument(
        "--teste",
        action="store_true",
        default=os.environ.get("PUSH_TESTE", "").strip().lower() in {"1", "true", "sim", "yes"},
        help="Dispara uma notificação de teste mesmo sem notícias novas",
    )
    args = parser.parse_args()

    try:
        limpar_status_antigos_supabase()
        enviar_notificacoes_push(diff_path=args.diff or None, teste=args.teste)
    except Exception as exc:
        logger.warning("Erro não fatal no notificador_push: %s", exc)
    return 0


if __name__ == "__main__":
    sys.exit(main())
