/* Central do Botafogo — lógica client-side sem dependências externas.
 * - Ordem estritamente cronológica (mais nova para a mais antiga).
 * - Busca automática ao vivo nas 5 fontes permitidas (sem token nem ação manual).
 * - Regra de clique único: texto_completo abre leitor interno; caso contrário, link direto.
 * - Swipe horizontal (direita = lida, esquerda = descartar) sem bloquear toques nem scroll vertical.
 * - Estado de lidas/descartadas salvo no localStorage com desfazer e restauração no rodapé.
 */

const FONTES_PERMITIDAS = ["ge", "O Globo", "FogãoNET", "ESPN", "Lance!"];
const PRIORIDADE_FONTES = {
  ge: 1,
  "O Globo": 2,
  ESPN: 3,
  "Lance!": 4,
  "FogãoNET": 5,
};

const DOMINIOS_FONTE = {
  ge: ["ge.globo.com"],
  "O Globo": ["oglobo.globo.com"],
  "FogãoNET": ["fogaonet.com", "www.fogaonet.com"],
  ESPN: ["espn.com.br", "www.espn.com.br"],
  "Lance!": ["lance.com.br", "www.lance.com.br"],
};

const DOMINIOS_PROIBIDOS = [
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
];

const PATHS_EXCLUIDOS = {
  ge: [],
  "O Globo": [],
  "FogãoNET": [],
  ESPN: [
    "/futebol/time/elenco",
    "/futebol/time/calendario",
    "/futebol/time/resultados",
    "/futebol/time/estatisticas",
    "/futebol/time/_/id/",
    "/video/clip/",
  ],
  "Lance!": ["/agenda-de-jogos"],
};

const PARAMS_RASTREAMENTO_EXATOS = new Set([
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
]);

const STOPWORDS_DEDUP = new Set([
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
]);

// Fontes públicas acessíveis diretamente pelo navegador (CORS aberto, sem preflight)
const URL_CORS_PROXY_PREFIX = "https://proxy.cors.dev/";
const URL_RSS_FOGAONET = "https://www.fogaonet.com/feed/";
const URL_RSS_GE = "https://ge.globo.com/rss/ge/futebol/times/botafogo/";
const URL_FALKOR_GE =
  "https://falkor-cda.bastian.globo.com/tenants/ge/instances/6eb9915a-21e1-416a-9305-87d9758a2a25/posts/page/1";
const URL_FALKOR_OGLOBO =
  "https://falkor-cda.bastian.globo.com/tenants/oglobo/instances/95f5499c-7720-4894-9970-f3e514c9c2fc/posts/page/1";
const URL_RSS2JSON_FOGAONET =
  "https://api.rss2json.com/v1/api.json?rss_url=https%3A%2F%2Fwww.fogaonet.com%2Ffeed%2F";
const URL_ESPN_NEWS =
  "https://site.web.api.espn.com/apis/site/v2/sports/soccer/all/news?team=6086&lang=pt&region=br&limit=20";
const URL_ESPN_STORY_BASE = "https://now.core.api.espn.com/v1/sports/news/";
const URL_LANCE_SITEMAP = "https://www.lance.com.br/sitemap/news/today.xml";

const PADRAO_SUFIXO_FONTE =
  /\s*[-–—|]\s*(ge|globo\s*esporte|o\s*globo|espn\s*brasil|espn|lance!|fog[aã]onet)\s*$/i;
const PADRAO_ESPN_ID = /\/(?:news|artigo\/_\/id)\/(\d+)/;
const PADRAO_TAGS_EMBED_ESPN =
  /<\/?(?:video|photo|inline|tweet|instagram|alsosee|chart|poll|podcast)[0-9]*\s*\/?>/gi;
const PADROES_LINHA_BOILERPLATE = [
  /^\s*assine\s+o\s+globo.*$/i,
  /^\s*j[aá]\s+[eé]\s+assinante\??.*$/i,
  /^\s*fa[cç]a\s+login\s+para\s+continuar.*$/i,
  /^\s*exclusivo\s+para\s+assinantes.*$/i,
  /^\s*para\s+continuar\s+lendo.*$/i,
  /^\s*conte[uú]do\s+exclusivo\s+para\s+assinantes.*$/i,
  /^\s*assine\s+para\s+ler.*$/i,
  /^\s*publicidade\s*$/i,
  /^\s*continua\s+depois\s+da\s+publicidade\s*$/i,
  /^\s*clique\s+aqui\s+para\s+seguir.*$/i,
  /^\s*(?:➡️|\u27a1\ufe0f?|\u27a1)/,
  /^\s*siga\s+o\s+(?:lance!?|ge|o\s+globo|fog[aã]onet)\b.*$/i,
  /^\s*receba\s+not[ií]cias\s+do\s+botafogo\b.*$/i,
  /^\s*(?:leia\s+mais|leia\s+tamb[eé]m|veja\s+tamb[eé]m|confira\s+tamb[eé]m|assista)\s*:.*$/i,
];
const PADROES_BYLINE_INICIAL = [
  /^\s*por:\s*fog[aã]onet\b.*$/i,
  /^\s*por\s+o\s+globo\b.*$/i,
  /^\s*por\s+ge\b.*$/i,
  /^\s*por\s+reda[cç][aã]o\b.*$/i,
  /^\s*por\s+.+\s+—\s+.*$/i,
  /^\s*atualizado\b.*$/i,
  /^\s*\d{2}\/\d{2}\/\d{2,4}\s+[àa]s\s+\d{2}:\d{2}.*$/i,
  /^\s*\d{2}\/\d{2}\/\d{4}\s+\d{2}h\d{2}.*$/,
  /^\s*compartilhar\s*$/i,
  /^\s*whatsapp\s*$/i,
];
const PADRAO_LEGENDA_FOTO_INICIO = /^\s*(?:foto|cr[eé]dito)\s*:/i;
const PADRAO_LEGENDA_FOTO_MEIO = /(?:—|–|-)\s*foto\s*:/i;
const TERMOS_PAYWALL_BLOCO = [
  "exclusivo para assinantes",
  "assine para continuar lendo",
  "cadastre-se gratuitamente para ler",
  "faça login para ler esta matéria",
  "você atingiu o limite de matérias",
  "este conteúdo é exclusivo para assinantes",
  "enable javascript and cookies to continue",
  "just a moment...",
  "acesso negado",
];

const STORAGE_OCULTAS = "central_botafogo_ocultas_v1";
const STORAGE_VISTAS = "central_botafogo_vistas_v1";
const STORAGE_FONTE = "central_botafogo_fonte_v1";
const STORAGE_TEMA = "color-scheme";
const TAMANHOS_FONTE_LEITOR = ["1.00rem", "1.13rem", "1.28rem", "1.44rem"];
const LIMITE_OCULTAS = 500;
const LIMITE_VISTAS = 300;
const MAX_IDADE_DIAS = 2;
const JANELA_GRACA_AO_VIVO_MS = 12 * 60 * 60 * 1000;
const JANELA_DEDUP_HORAS = 48;
const MIN_CARACTERES_TEXTO = 350;
const LIMIAR_SIMILARIDADE = 0.68;
const MAX_ENRIQUECIMENTO_AO_VIVO = 10;
const FONTES_EXTRACAO_HTML = new Set(["FogãoNET", "ge", "O Globo", "Lance!"]);
const MAX_ITENS_AO_VIVO_POR_FONTE = 18;
const TEMPO_TOAST_MS = 6000;
const TEMPO_TOAST_AUTO_LIDA_MS = 2200;
const TEMPO_REQUISICAO_MS = 12000;
const TEMPO_LIVE_FETCH_MS = 8000;
const INTERVALO_AUTO_ATUALIZAR_MS = 2 * 60 * 1000;
const INTERVALO_REFRESH_ABERTO_MS = 5 * 60 * 1000;
const TEMPO_MIN_AUTO_LIDA_ROLADA_MS = 1200;
const TEMPO_MIN_AUTO_LIDA_CURTA_MS = 2500;

// ---------------------------------------------------------------------------
// Configuração do Supabase (sincronização de lidas/descartadas entre dispositivos)
// ---------------------------------------------------------------------------
const SUPABASE_URL = "https://hciinamkgxlsvpqzwhjl.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_LuC2zd9XeF9PGwnXMpkm9A_rjl8hCFn";
const SUPABASE_TABELA_STATUS = "status_noticias";
const SUPABASE_ENDPOINT_STATUS = `${SUPABASE_URL}/rest/v1/${SUPABASE_TABELA_STATUS}`;
const SUPABASE_TABELA_PUSH = "push_subscriptions";
const SUPABASE_ENDPOINT_PUSH = `${SUPABASE_URL}/rest/v1/${SUPABASE_TABELA_PUSH}`;
const TEMPO_SUPABASE_MS = 8000;

// Chave pública VAPID (chave privada guardada apenas nos Secrets do GitHub Actions)
const VAPID_PUBLIC_KEY =
  "BEZG0IpmS_DhH6v5eggVGscVqERfusH3qCV_OPvoi6_sN8qwgrj0y6A2onFoIZFxHOWje-fpzi4HPXS5sWGRxUo";

function base64UrlParaUint8Array(base64Url) {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

const VAPID_APPLICATION_SERVER_KEY = base64UrlParaUint8Array(VAPID_PUBLIC_KEY);

const SUPORTA_POPOVER = Object.hasOwn(HTMLElement.prototype, "popover");

const formatadorDataHora = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/Sao_Paulo",
});

const formatadorHora = new Intl.DateTimeFormat("pt-BR", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/Sao_Paulo",
});

const formatadorDiaExtenso = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "long",
  timeZone: "America/Sao_Paulo",
});

const formatadorChaveDia = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "America/Sao_Paulo",
});

const formatadorAtualizacao = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/Sao_Paulo",
});

// ---------------------------------------------------------------------------
// Estado da aplicação
// ---------------------------------------------------------------------------

const state = {
  baseNoticias: [],
  baseAtualizadoEm: "",
  noticias: [],
  atualizadoEm: "",
  verificadoAoVivoEm: "",
  ultimaVerificacaoAoVivoMs: 0,
  contagemBruta: Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, 0])),
  proximoJogo: null,
  filtroAtivo: "Todas",
  ocultas: carregarOcultas(),
  vistas: carregarVistas(),
  liveCache: new Map(),
  operacoesSupabaseEmAndamento: new Map(),
  promessaSyncSupabase: null,
  tamanhoFonteIdx: carregarTamanhoFonte(),
  savedScrollY: 0,
  lastFocusedId: null,
  leituraAtual: null,
  leituraLoadToken: 0,
  leituraAbertaEm: 0,
  autoLidaSuprimida: false,
  leituraObserver: null,
  leituraAutoTimer: null,
  carregando: false,
  atualizandoAoVivo: false,
  liveSyncToken: 0,
  jaCarregouUmaVez: false,
  toastAtivo: null,
  toastTimer: null,
  toastDuracaoMs: TEMPO_TOAST_MS,
  toastPausado: false,
  focoAntesToast: null,
  swRegistration: null,
  pushSubscription: null,
  pushOcupado: false,
  pushRessincronizado: false,
};

// Referências DOM
const dom = {
  statusAtualizacao: document.getElementById("status-atualizacao"),
  btnNotificacoes: document.getElementById("btn-notificacoes"),
  btnTema: document.getElementById("btn-tema"),
  btnAtualizar: document.getElementById("btn-atualizar"),
  viewLista: document.getElementById("view-lista"),
  proximoJogo: document.getElementById("proximo-jogo"),
  jogoConfronto: document.getElementById("jogo-confronto"),
  jogoMeta: document.getElementById("jogo-meta"),
  filterButtons: Array.from(document.querySelectorAll(".filter-btn")),
  listaNoticias: document.getElementById("lista-noticias"),
  estadoVazio: document.getElementById("estado-vazio"),
  estadoVazioTexto: document.getElementById("estado-vazio-texto"),
  estadoVazioDetalhe: document.getElementById("estado-vazio-detalhe"),
  btnTentarNovamente: document.getElementById("btn-tentar-novamente"),
  linkActionsGithub: document.getElementById("link-actions-github"),
  contadorArquivadas: document.getElementById("contador-arquivadas"),
  archiveToolbar: document.getElementById("archive-toolbar"),
  btnRestaurarTodas: document.getElementById("btn-restaurar-todas"),
  listaArquivadas: document.getElementById("lista-arquivadas"),
  arquivadasVazio: document.getElementById("arquivadas-vazio"),
  viewLeitura: document.getElementById("view-leitura"),
  btnVoltar: document.getElementById("btn-voltar"),
  btnVoltarRodape: document.getElementById("btn-voltar-rodape"),
  btnFonteMenor: document.getElementById("btn-fonte-menor"),
  btnFonteMaior: document.getElementById("btn-fonte-maior"),
  leituraFonte: document.getElementById("leitura-fonte"),
  leituraData: document.getElementById("leitura-data"),
  leituraTempo: document.getElementById("leitura-tempo"),
  leituraTitulo: document.getElementById("leitura-titulo"),
  leituraCorpo: document.getElementById("leitura-corpo"),
  leituraFimSentinela: document.getElementById("leitura-fim-sentinela"),
  leituraLinkOriginal: document.getElementById("leitura-link-original"),
  leituraBtnCopiar: document.getElementById("leitura-btn-copiar"),
  leituraBtnLida: document.getElementById("leitura-btn-lida"),
  leituraBtnDescartar: document.getElementById("leitura-btn-descartar"),
  toastRegion: document.getElementById("toast-region"),
  srAnnouncer: document.getElementById("sr-announcer"),
};

// ---------------------------------------------------------------------------
// Utilitários seguros
// ---------------------------------------------------------------------------

function urlSegura(url) {
  if (typeof url !== "string" || !url.trim()) return "#";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    return "#";
  }
  return "#";
}

function timestampSeguro(iso) {
  const ms = Date.parse(iso || "");
  return Number.isFinite(ms) ? ms : 0;
}

function obterChaveDia(ms) {
  const partes = formatadorChaveDia.formatToParts(new Date(ms));
  const ano = partes.find((p) => p.type === "year")?.value || "";
  const mes = partes.find((p) => p.type === "month")?.value || "";
  const dia = partes.find((p) => p.type === "day")?.value || "";
  return `${ano}-${mes}-${dia}`;
}

function obterRotuloDia(iso) {
  const ms = timestampSeguro(iso);
  if (!ms) return "";
  const agora = Date.now();
  const chaveItem = obterChaveDia(ms);
  const chaveHoje = obterChaveDia(agora);
  const chaveOntem = obterChaveDia(agora - 86400000);
  if (chaveItem === chaveHoje) return "Hoje";
  if (chaveItem === chaveOntem) return "Ontem";
  return formatadorDiaExtenso.format(new Date(ms));
}

function formatarData(iso) {
  const ms = timestampSeguro(iso);
  if (!ms) return "Data indisponível";
  return formatadorDataHora.format(new Date(ms));
}

function formatarDataHumana(iso) {
  const ms = timestampSeguro(iso);
  if (!ms) return "Data indisponível";
  const agora = Date.now();
  const diffMin = Math.floor((agora - ms) / 60000);
  const horaStr = formatadorHora.format(new Date(ms));

  if (diffMin >= 0 && diffMin < 1) return "agora";
  if (diffMin >= 1 && diffMin < 60) return `há ${diffMin} min`;

  const chaveItem = obterChaveDia(ms);
  const chaveHoje = obterChaveDia(agora);
  const chaveOntem = obterChaveDia(agora - 86400000);
  if (chaveItem === chaveHoje) {
    const diffHoras = Math.floor(diffMin / 60);
    return diffHoras > 0 && diffHoras < 4 ? `há ${diffHoras} h · ${horaStr}` : `Hoje, ${horaStr}`;
  }
  if (chaveItem === chaveOntem) return `Ontem, ${horaStr}`;
  return formatadorDataHora.format(new Date(ms));
}

function estimarTempoLeitura(texto) {
  const palavras = String(texto || "").trim().split(/\s+/).filter(Boolean).length;
  const minutos = Math.max(1, Math.round(palavras / 200));
  return `${minutos} min de leitura`;
}

function criarIconeSvg(tipo) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("class", "micro-icon");
  svg.setAttribute("aria-hidden", "true");

  const add = (tag, attrs) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  };

  if (tipo === "external") {
    add("path", { d: "M7 17 17 7" });
    add("path", { d: "M8 7h9v9" });
  } else if (tipo === "copy") {
    add("rect", { x: "9", y: "9", width: "11", height: "11", rx: "2" });
    add("path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" });
  } else if (tipo === "check") {
    add("path", { d: "m5 12 4.5 4.5L19 7" });
  } else if (tipo === "x") {
    add("path", { d: "M18 6 6 18" });
    add("path", { d: "m6 6 12 12" });
  }
  return svg;
}

function formatarDataAtualizacao(iso) {
  const ms = timestampSeguro(iso);
  if (!ms) return "Sem coleta registrada";
  return `Atualizado em ${formatadorAtualizacao.format(new Date(ms))}`;
}

function detectarRepoGithub() {
  const { hostname, pathname } = window.location;
  if (!hostname.endsWith(".github.io")) return null;
  const owner = hostname.replace(/\.github\.io$/, "");
  const repo = pathname.split("/").filter(Boolean)[0];
  if (!owner || !repo) return null;
  return { owner, repo };
}

function detectarUrlActionsGithub() {
  const info = detectarRepoGithub();
  if (!info) return null;
  return `https://github.com/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}/actions`;
}

// ---------------------------------------------------------------------------
// Persistência local (localStorage)
// ---------------------------------------------------------------------------

function carregarTamanhoFonte() {
  try {
    const bruto = Number.parseInt(localStorage.getItem(STORAGE_FONTE) || "", 10);
    if (Number.isInteger(bruto) && bruto >= 0 && bruto < TAMANHOS_FONTE_LEITOR.length) {
      return bruto;
    }
  } catch {
    // Usa tamanho padrão
  }
  return 1;
}

function aplicarTamanhoFonte(idx) {
  const seguro = Math.max(0, Math.min(TAMANHOS_FONTE_LEITOR.length - 1, idx));
  state.tamanhoFonteIdx = seguro;
  if (dom.leituraCorpo) {
    dom.leituraCorpo.style.setProperty("--reader-font-size", TAMANHOS_FONTE_LEITOR[seguro]);
  }
  if (dom.btnFonteMenor) {
    dom.btnFonteMenor.disabled = seguro === 0;
  }
  if (dom.btnFonteMaior) {
    dom.btnFonteMaior.disabled = seguro === TAMANHOS_FONTE_LEITOR.length - 1;
  }
  try {
    localStorage.setItem(STORAGE_FONTE, String(seguro));
  } catch {
    // Mantém apenas em memória se o armazenamento estiver bloqueado
  }
}

function ocultaExpirada(entry, limiteMs = Date.now() - MAX_IDADE_DIAS * 86400000) {
  if (!entry || typeof entry !== "object") return true;
  const msPub = entry.publicado_em ? timestampSeguro(entry.publicado_em) : 0;
  if (msPub > 0) return msPub < limiteMs;
  const msMarca = Number.isFinite(entry.timestamp) && entry.timestamp > 0 ? entry.timestamp : 0;
  return msMarca > 0 && msMarca < limiteMs;
}

function limparOcultasAntigas({ salvar = true } = {}) {
  const limiteMs = Date.now() - MAX_IDADE_DIAS * 86400000;
  let alterou = false;
  for (const [id, entry] of Object.entries(state.ocultas)) {
    if (ocultaExpirada(entry, limiteMs)) {
      delete state.ocultas[id];
      alterou = true;
    }
  }
  if (alterou && salvar) {
    salvarOcultas();
  }
  return alterou;
}

function carregarOcultas() {
  try {
    const bruto = localStorage.getItem(STORAGE_OCULTAS);
    if (!bruto) return {};
    const parsed = JSON.parse(bruto);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    const limiteMs = Date.now() - MAX_IDADE_DIAS * 86400000;
    const limpo = {};
    let podou = false;
    for (const [id, entry] of Object.entries(parsed)) {
      if (ocultaExpirada(entry, limiteMs)) {
        podou = true;
        continue;
      }
      limpo[id] = entry;
    }
    if (podou) {
      localStorage.setItem(STORAGE_OCULTAS, JSON.stringify(limpo));
    }
    return limpo;
  } catch {
    return {};
  }
}

function salvarOcultas() {
  try {
    const entradas = Object.entries(state.ocultas);
    if (entradas.length > LIMITE_OCULTAS) {
      const mantidas = entradas
        .toSorted((a, b) => (b[1]?.timestamp || 0) - (a[1]?.timestamp || 0))
        .slice(0, LIMITE_OCULTAS);
      state.ocultas = Object.fromEntries(mantidas);
    }
    localStorage.setItem(STORAGE_OCULTAS, JSON.stringify(state.ocultas));
  } catch {
    // Silencioso caso o navegador bloqueie armazenamento local
  }
}

function carregarVistas() {
  try {
    const bruto = localStorage.getItem(STORAGE_VISTAS);
    if (!bruto) return new Set();
    const parsed = JSON.parse(bruto);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v) => typeof v === "string"));
  } catch {
    return new Set();
  }
}

function registrarVistas(lista) {
  if (!Array.isArray(lista) || lista.length === 0) return;
  let alterou = false;
  for (const item of lista) {
    if (item && typeof item.id === "string" && item.id && !state.vistas.has(item.id)) {
      state.vistas.add(item.id);
      alterou = true;
    }
  }
  if (!alterou) return;

  if (state.vistas.size > LIMITE_VISTAS) {
    state.vistas = new Set(Array.from(state.vistas).slice(-LIMITE_VISTAS));
  }

  try {
    localStorage.setItem(STORAGE_VISTAS, JSON.stringify(Array.from(state.vistas)));
  } catch {
    // Mantém apenas em memória caso o armazenamento esteja bloqueado
  }
}

// ---------------------------------------------------------------------------
// Sincronização de status (lidas/descartadas) com o Supabase via REST API
// ---------------------------------------------------------------------------

/**
 * Monta os cabeçalhos para chamadas REST ao Supabase.
 * Chaves novas (`sb_publishable_*`) não são JWT e devem ser enviadas apenas
 * no header `apikey` (evitando `Authorization: Bearer sb_publishable_...`).
 */
function criarHeadersSupabase(extras = {}) {
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    ...extras,
  };
  if (!SUPABASE_ANON_KEY.startsWith("sb_")) {
    headers.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
  }
  return headers;
}

/**
 * Indexa notícias conhecidas (coleta base + itens ao vivo) por ID para
 * preencher metadados quando um status chega de outro dispositivo.
 */
function buscarMapaNoticiasConhecidas() {
  const mapa = new Map();
  for (const item of state.baseNoticias) {
    if (item?.id) mapa.set(item.id, item);
  }
  for (const item of state.noticias) {
    if (item?.id) mapa.set(item.id, item);
  }
  return mapa;
}

/**
 * Completa título, fonte, URL e data em itens arquivados sincronizados do
 * Supabase que ainda não tinham metadados locais quando chegaram.
 */
function enriquecerMetadadosOcultas() {
  const mapaNoticias = buscarMapaNoticiasConhecidas();
  if (mapaNoticias.size === 0) return;

  let alterou = false;
  for (const [id, entry] of Object.entries(state.ocultas)) {
    if (!entry || entry.titulo) continue;
    const noticia = mapaNoticias.get(id);
    if (!noticia) continue;
    entry.titulo = noticia.titulo || "";
    entry.fonte = noticia.fonte || "";
    entry.url = noticia.url || "";
    entry.publicado_em = noticia.publicado_em || "";
    alterou = true;
  }

  if (alterou) {
    salvarOcultas();
  }
}

/**
 * Busca todos os registros de `status_noticias` no Supabase (GET).
 * Em caso de falha de rede ou erro HTTP, registra aviso e retorna null
 * para preservar o funcionamento local via localStorage.
 */
async function buscarStatusSupabase() {
  try {
    const limiteIso = new Date(Date.now() - MAX_IDADE_DIAS * 86400000).toISOString();
    const url =
      `${SUPABASE_ENDPOINT_STATUS}?select=id_noticia,status,atualizado_em` +
      `&atualizado_em=gte.${encodeURIComponent(limiteIso)}` +
      `&order=atualizado_em.desc&limit=${LIMITE_OCULTAS}`;
    const resp = await fetch(url, {
      method: "GET",
      headers: criarHeadersSupabase({ Accept: "application/json" }),
      cache: "no-store",
      signal: AbortSignal.timeout(TEMPO_SUPABASE_MS),
    });

    if (!resp.ok) {
      console.warn(`[Supabase] Falha no GET de status_noticias (HTTP ${resp.status}).`);
      return null;
    }

    const dados = await resp.json();
    if (!Array.isArray(dados)) {
      console.warn("[Supabase] Resposta inesperada ao consultar status_noticias.");
      return null;
    }

    return dados.filter(
      (row) =>
        row &&
        typeof row.id_noticia === "string" &&
        row.id_noticia.trim().length > 0 &&
        (row.status === "lida" || row.status === "descartada"),
    );
  } catch (err) {
    console.warn("[Supabase] Erro de rede ao buscar status_noticias:", err);
    return null;
  }
}

/**
 * Mescla os registros remotos do Supabase com `state.ocultas` (localStorage).
 * - Preserva operações locais em andamento (`operacoesSupabaseEmAndamento`).
 * - Aplica inclusões/alterações vindas de outros dispositivos (últimos 2 dias).
 * - Remove itens já sincronizados que foram restaurados ou expiraram (> 2 dias).
 * - Mantém itens locais recentes ainda não sincronizados (offline/legado).
 */
function mesclarStatusSupabase(registros) {
  const limiteMs = Date.now() - MAX_IDADE_DIAS * 86400000;
  const mapaRemoto = new Map();
  for (const row of registros) {
    const tsRemoto = timestampSeguro(row.atualizado_em) || Date.now();
    mapaRemoto.set(row.id_noticia, { status: row.status, timestamp: tsRemoto });
  }

  const mapaNoticias = buscarMapaNoticiasConhecidas();
  let alterou = false;

  // 1) Remoto -> Local (novos ou atualizados em outro dispositivo)
  for (const [id, remoto] of mapaRemoto.entries()) {
    const operacaoLocal = state.operacoesSupabaseEmAndamento.get(id);
    if (operacaoLocal === "delete") continue;

    const statusRemoto = remoto.status;
    const local = state.ocultas[id];
    const noticia = mapaNoticias.get(id);

    if (!local) {
      if (noticia?.publicado_em && timestampSeguro(noticia.publicado_em) < limiteMs) {
        continue;
      }
      if (!noticia && remoto.timestamp < limiteMs) {
        continue;
      }
      state.ocultas[id] = {
        status: statusRemoto,
        timestamp: remoto.timestamp,
        titulo: noticia?.titulo || "",
        fonte: noticia?.fonte || "",
        url: noticia?.url || "",
        publicado_em: noticia?.publicado_em || "",
        sincronizado: true,
      };
      alterou = true;
      continue;
    }

    if (local.status !== statusRemoto && operacaoLocal !== "upsert") {
      local.status = statusRemoto;
      alterou = true;
    }
    if (!local.sincronizado) {
      local.sincronizado = true;
      alterou = true;
    }
    if (!local.titulo && noticia?.titulo) {
      local.titulo = noticia.titulo;
      local.fonte = noticia.fonte || "";
      local.url = noticia.url || "";
      local.publicado_em = noticia.publicado_em || "";
      alterou = true;
    }
  }

  // 2) Restaurações feitas em outro dispositivo (apenas para itens já sincronizados)
  for (const [id, entry] of Object.entries(state.ocultas)) {
    if (
      entry?.sincronizado === true &&
      !mapaRemoto.has(id) &&
      !state.operacoesSupabaseEmAndamento.has(id)
    ) {
      delete state.ocultas[id];
      alterou = true;
    }
  }

  // 3) Remove qualquer item expirado (> MAX_IDADE_DIAS)
  if (limparOcultasAntigas({ salvar: false })) {
    alterou = true;
  }

  if (alterou) {
    salvarOcultas();
  }
  return alterou;
}

/**
 * Envia em lotes para o Supabase quaisquer itens locais (lidas/descartadas)
 * que ainda não foram sincronizados — ex.: histórico salvo no localStorage
 * antes da integração ou marcações feitas offline.
 */
async function enviarPendentesSupabase() {
  const pendentes = Object.entries(state.ocultas).filter(
    ([id, entry]) =>
      entry &&
      entry.sincronizado !== true &&
      (entry.status === "lida" || entry.status === "descartada") &&
      !state.operacoesSupabaseEmAndamento.has(id),
  );
  if (pendentes.length === 0) return 0;

  let enviados = 0;
  const TAMANHO_LOTE = 100;

  for (let i = 0; i < pendentes.length; i += TAMANHO_LOTE) {
    const lote = pendentes.slice(i, i + TAMANHO_LOTE);
    for (const [id] of lote) {
      state.operacoesSupabaseEmAndamento.set(id, "upsert");
    }

    try {
      const corpo = lote.map(([id, entry]) => ({
        id_noticia: id,
        status: entry.status,
        atualizado_em:
          Number.isFinite(entry.timestamp) && entry.timestamp > 0
            ? new Date(entry.timestamp).toISOString()
            : new Date().toISOString(),
      }));

      const resp = await fetch(SUPABASE_ENDPOINT_STATUS, {
        method: "POST",
        headers: criarHeadersSupabase({
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates",
        }),
        body: JSON.stringify(corpo),
        signal: AbortSignal.timeout(TEMPO_SUPABASE_MS),
      });

      if (resp.ok) {
        let alterouLocal = false;
        for (const [id, entry] of lote) {
          if (state.ocultas[id] && state.ocultas[id].status === entry.status) {
            state.ocultas[id].sincronizado = true;
            alterouLocal = true;
            enviados += 1;
          }
        }
        if (alterouLocal) {
          salvarOcultas();
        }
      } else {
        console.warn(`[Supabase] Falha ao enviar lote pendente (HTTP ${resp.status}).`);
      }
    } catch (err) {
      console.warn("[Supabase] Erro de rede ao enviar lote pendente:", err);
    } finally {
      for (const [id] of lote) {
        if (state.operacoesSupabaseEmAndamento.get(id) === "upsert") {
          state.operacoesSupabaseEmAndamento.delete(id);
        }
      }
    }
  }

  return enviados;
}

/**
 * Executa um ciclo completo de sincronização com o Supabase:
 * 1) Sobe itens locais ainda não enviados (`enviarPendentesSupabase`).
 * 2) Consulta o estado remoto (`buscarStatusSupabase`) e mescla localmente.
 * 3) Atualiza a interface se houver novidades (sem bloquear o fluxo local).
 */
async function sincronizarStatusSupabase({ renderizar = true } = {}) {
  if (state.promessaSyncSupabase) {
    return state.promessaSyncSupabase;
  }

  state.promessaSyncSupabase = (async () => {
    try {
      await enviarPendentesSupabase();
      const registros = await buscarStatusSupabase();
      if (registros === null) return false;

      const alterou = mesclarStatusSupabase(registros);
      if (alterou) {
        atualizarBotaoLidaLeitor();
        if (renderizar && dom.viewLeitura.hidden) {
          renderizarTudo();
        }
      }
      return alterou;
    } catch (err) {
      console.warn("[Supabase] Erro ao sincronizar status_noticias:", err);
      return false;
    } finally {
      state.promessaSyncSupabase = null;
    }
  })();

  return state.promessaSyncSupabase;
}

/**
 * Grava ou atualiza (upsert) o status de uma notícia no Supabase via POST.
 * Usa `Prefer: resolution=merge-duplicates` para resolver conflito na PK `id_noticia`.
 */
async function enviarStatusSupabase(id, status) {
  if (!id || (status !== "lida" && status !== "descartada")) return;

  state.operacoesSupabaseEmAndamento.set(id, "upsert");
  try {
    const resp = await fetch(SUPABASE_ENDPOINT_STATUS, {
      method: "POST",
      headers: criarHeadersSupabase({
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates",
      }),
      body: JSON.stringify({
        id_noticia: id,
        status,
        atualizado_em: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(TEMPO_SUPABASE_MS),
    });

    if (resp.ok) {
      if (state.ocultas[id] && state.ocultas[id].status === status) {
        state.ocultas[id].sincronizado = true;
        salvarOcultas();
      }
    } else {
      console.warn(`[Supabase] Falha ao gravar status (${id}, HTTP ${resp.status}).`);
    }
  } catch (err) {
    console.warn(`[Supabase] Erro de rede ao gravar status (${id}):`, err);
  } finally {
    if (state.operacoesSupabaseEmAndamento.get(id) === "upsert") {
      state.operacoesSupabaseEmAndamento.delete(id);
    }
  }
}

/**
 * Remove o registro de uma notícia no Supabase (DELETE) ao restaurar ou desfazer.
 */
async function removerStatusSupabase(id) {
  if (!id) return;

  state.operacoesSupabaseEmAndamento.set(id, "delete");
  try {
    const url = `${SUPABASE_ENDPOINT_STATUS}?id_noticia=eq.${encodeURIComponent(id)}`;
    const resp = await fetch(url, {
      method: "DELETE",
      headers: criarHeadersSupabase(),
      signal: AbortSignal.timeout(TEMPO_SUPABASE_MS),
    });

    if (!resp.ok) {
      console.warn(`[Supabase] Falha ao remover status (${id}, HTTP ${resp.status}).`);
    }
  } catch (err) {
    console.warn(`[Supabase] Erro de rede ao remover status (${id}):`, err);
  } finally {
    if (state.operacoesSupabaseEmAndamento.get(id) === "delete") {
      state.operacoesSupabaseEmAndamento.delete(id);
    }
  }
}

/**
 * Remove vários registros no Supabase em lotes (usado em "Restaurar todas").
 */
async function removerVariosStatusSupabase(ids) {
  const unicos = [...new Set((ids || []).filter((id) => typeof id === "string" && id.trim()))];
  if (unicos.length === 0) return;
  if (unicos.length === 1) {
    await removerStatusSupabase(unicos[0]);
    return;
  }

  const TAMANHO_LOTE = 40;
  for (let i = 0; i < unicos.length; i += TAMANHO_LOTE) {
    const lote = unicos.slice(i, i + TAMANHO_LOTE);
    for (const id of lote) {
      state.operacoesSupabaseEmAndamento.set(id, "delete");
    }
    try {
      const listaIn = lote
        .map((id) => `"${String(id).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)
        .join(",");
      const url = `${SUPABASE_ENDPOINT_STATUS}?id_noticia=in.(${encodeURIComponent(listaIn)})`;
      const resp = await fetch(url, {
        method: "DELETE",
        headers: criarHeadersSupabase(),
        signal: AbortSignal.timeout(TEMPO_SUPABASE_MS),
      });
      if (!resp.ok) {
        console.warn(`[Supabase] Falha ao remover lote de status (HTTP ${resp.status}).`);
      }
    } catch (err) {
      console.warn("[Supabase] Erro de rede ao remover lote de status:", err);
    } finally {
      for (const id of lote) {
        if (state.operacoesSupabaseEmAndamento.get(id) === "delete") {
          state.operacoesSupabaseEmAndamento.delete(id);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Badge no ícone (App Badging API) e Web Push via Supabase
// ---------------------------------------------------------------------------

/**
 * Atualiza o número vermelho (emblema) no ícone da PWA instalada quando suportado.
 */
function atualizarBadgeApp(qtdNaoLidas) {
  if (!state.jaCarregouUmaVez) return;
  if (typeof navigator.setAppBadge !== "function") return;

  const qtd =
    Number.isInteger(qtdNaoLidas) && qtdNaoLidas >= 0
      ? qtdNaoLidas
      : state.noticias.filter((item) => !Object.hasOwn(state.ocultas, item.id)).length;

  try {
    if (qtd > 0) {
      Promise.resolve(navigator.setAppBadge(qtd)).catch(() => {});
    } else if (typeof navigator.clearAppBadge === "function") {
      Promise.resolve(navigator.clearAppBadge()).catch(() => {});
    } else {
      Promise.resolve(navigator.setAppBadge(0)).catch(() => {});
    }
  } catch {
    // Silencioso em navegadores sem permissão ou suporte parcial
  }
}

function obterCapacidadePush() {
  const temNotificacao = "Notification" in window;
  const temSwPush = "serviceWorker" in navigator && "PushManager" in window;
  const temWindowPush = "pushManager" in window;
  const ehIosAbaSafari =
    "standalone" in navigator && navigator.standalone === false && !temNotificacao;

  return {
    suportado: temNotificacao && (temSwPush || temWindowPush),
    ehIosAbaSafari,
    permissao: temNotificacao ? Notification.permission : "unsupported",
  };
}

function mesmaChaveVapid(subscription) {
  const existente = subscription?.options?.applicationServerKey;
  if (!existente) return true;
  const bytes = new Uint8Array(existente);
  return (
    bytes.length === VAPID_APPLICATION_SERVER_KEY.length &&
    bytes.every((b, idx) => b === VAPID_APPLICATION_SERVER_KEY[idx])
  );
}

function atualizarBotaoNotificacoes() {
  const btn = dom.btnNotificacoes;
  if (!btn) return;

  const cap = obterCapacidadePush();
  if (!cap.suportado && !cap.ehIosAbaSafari) {
    btn.hidden = true;
    return;
  }

  btn.hidden = false;
  btn.disabled = state.pushOcupado;
  if (state.pushOcupado) {
    btn.dataset.loading = "true";
  } else {
    delete btn.dataset.loading;
  }

  if (cap.ehIosAbaSafari) {
    btn.dataset.pushState = "off";
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "Como ativar avisos no ícone do iPhone");
    btn.title = "Abra pelo ícone da Tela de Início para ativar avisos";
    return;
  }

  if (cap.permissao === "denied") {
    btn.dataset.pushState = "denied";
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "Notificações bloqueadas nos ajustes do aparelho");
    btn.title = "Notificações bloqueadas — ative nos Ajustes";
    return;
  }

  const ativo = Boolean(state.pushSubscription);
  btn.dataset.pushState = ativo ? "on" : "off";
  btn.setAttribute("aria-pressed", String(ativo));
  btn.setAttribute(
    "aria-label",
    ativo ? "Desativar avisos de novas notícias" : "Ativar avisos de novas notícias",
  );
  btn.title = ativo
    ? "Avisos ativados — toque para desativar"
    : "Ativar avisos e destaque no ícone";
}

/**
 * Grava (upsert) a assinatura Web Push deste dispositivo no Supabase.
 * Usa `Prefer: resolution=merge-duplicates` na PK `endpoint`.
 */
async function salvarAssinaturaPushSupabase(subscription) {
  const json = subscription?.toJSON ? subscription.toJSON() : null;
  const endpoint = String(json?.endpoint || "").trim();
  const p256dh = String(json?.keys?.p256dh || "").trim();
  const auth = String(json?.keys?.auth || "").trim();
  if (!endpoint || !p256dh || !auth) return false;

  try {
    const resp = await fetch(`${SUPABASE_ENDPOINT_PUSH}?on_conflict=endpoint`, {
      method: "POST",
      headers: criarHeadersSupabase({
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates",
      }),
      body: JSON.stringify({
        endpoint,
        p256dh,
        auth,
        plataforma: navigator.standalone === true ? "ios-pwa" : "web",
        atualizado_em: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(TEMPO_SUPABASE_MS),
    });
    if (!resp.ok) {
      console.warn(`[Supabase] Falha ao salvar push_subscriptions (HTTP ${resp.status}).`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn("[Supabase] Erro de rede ao salvar push_subscriptions:", err);
    return false;
  }
}

/**
 * Remove a assinatura Web Push deste dispositivo no Supabase ao desativar avisos.
 */
async function removerAssinaturaPushSupabase(endpoint) {
  if (!endpoint) return false;
  try {
    const url = `${SUPABASE_ENDPOINT_PUSH}?endpoint=eq.${encodeURIComponent(endpoint)}`;
    const resp = await fetch(url, {
      method: "DELETE",
      headers: criarHeadersSupabase(),
      signal: AbortSignal.timeout(TEMPO_SUPABASE_MS),
    });
    if (!resp.ok) {
      console.warn(`[Supabase] Falha ao remover push_subscriptions (HTTP ${resp.status}).`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn("[Supabase] Erro de rede ao remover push_subscriptions:", err);
    return false;
  }
}

/**
 * Obtém o PushManager disponível preferindo a registration já em cache para
 * preservar a ativação transitória do toque no Safari/iOS.
 */
function obterPushManagerSincrono() {
  if (state.swRegistration?.pushManager) return state.swRegistration.pushManager;
  if ("pushManager" in window) return window.pushManager;
  return null;
}

const STORAGE_PUSH_DESATIVADO = "central_botafogo_push_desativado_v1";

function pushDesativadoPeloUsuario() {
  try {
    return localStorage.getItem(STORAGE_PUSH_DESATIVADO) === "1";
  } catch {
    return false;
  }
}

function definirPushDesativadoPeloUsuario(valor) {
  try {
    if (valor) {
      localStorage.setItem(STORAGE_PUSH_DESATIVADO, "1");
    } else {
      localStorage.removeItem(STORAGE_PUSH_DESATIVADO);
    }
  } catch {
    // Ignora se localStorage estiver bloqueado
  }
}

/**
 * Mantém a assinatura Web Push atualizada quando a permissão já está concedida.
 * Cobre casos em que o iOS remove assinaturas antigas sem disparar pushsubscriptionchange.
 */
async function ressincronizarPushSubscription({ forcar = false } = {}) {
  if (pushDesativadoPeloUsuario()) return null;
  const cap = obterCapacidadePush();
  if (!cap.suportado || cap.permissao !== "granted") return null;
  if (state.pushRessincronizado && !forcar) return state.pushSubscription;

  try {
    let pushManager = obterPushManagerSincrono();
    if (!pushManager && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      state.swRegistration = reg;
      pushManager = reg.pushManager;
    }
    if (!pushManager) return null;

    let sub = await pushManager.getSubscription();
    if (!sub || !mesmaChaveVapid(sub)) {
      if (sub) {
        await sub.unsubscribe().catch(() => {});
      }
      sub = await pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: VAPID_APPLICATION_SERVER_KEY,
      });
    }

    const salvo = await salvarAssinaturaPushSupabase(sub);
    state.pushSubscription = salvo ? sub : null;
    state.pushRessincronizado = salvo;
    atualizarBotaoNotificacoes();
    return state.pushSubscription;
  } catch (err) {
    console.warn("[Push] Falha ao ressincronizar assinatura:", err);
    return null;
  }
}

async function aoClicarNotificacoes() {
  if (state.pushOcupado) return;

  const cap = obterCapacidadePush();
  if (cap.ehIosAbaSafari) {
    mostrarToast(
      "Para destaque no ícone, abra pelo atalho da Tela de Início (Compartilhar → Adicionar à Tela de Início).",
    );
    return;
  }

  if (cap.permissao === "denied") {
    mostrarToast("Notificações bloqueadas. Ative em Ajustes → Notificações → Botafogo.");
    return;
  }

  if (!cap.suportado) return;

  state.pushOcupado = true;
  atualizarBotaoNotificacoes();

  try {
    // Desativar quando já houver assinatura ativa
    if (state.pushSubscription) {
      const subAtual = state.pushSubscription;
      const endpoint = subAtual.endpoint;
      definirPushDesativadoPeloUsuario(true);
      await removerAssinaturaPushSupabase(endpoint);
      await subAtual.unsubscribe().catch(() => {});
      state.pushSubscription = null;
      state.pushRessincronizado = false;
      mostrarToast("Avisos desativados neste aparelho");
      return;
    }

    definirPushDesativadoPeloUsuario(false);

    // CRÍTICO iOS: acionar pushManager.subscribe() sem await prévio de rede/registro
    let pushManager = obterPushManagerSincrono();
    let subPromise = null;
    if (pushManager) {
      subPromise = pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: VAPID_APPLICATION_SERVER_KEY,
      });
    } else if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      state.swRegistration = reg;
      pushManager = reg.pushManager;
      subPromise = pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: VAPID_APPLICATION_SERVER_KEY,
      });
    }

    if (!subPromise) {
      mostrarToast("Este navegador não suporta avisos em segundo plano.");
      return;
    }

    let subscription;
    try {
      subscription = await subPromise;
    } catch (err) {
      // Se já existia assinatura com chave VAPID antiga, remove e refaz
      if (err?.name === "InvalidStateError" && pushManager) {
        const antiga = await pushManager.getSubscription().catch(() => null);
        if (antiga) await antiga.unsubscribe().catch(() => {});
        subscription = await pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: VAPID_APPLICATION_SERVER_KEY,
        });
      } else {
        throw err;
      }
    }

    const salvo = await salvarAssinaturaPushSupabase(subscription);
    if (salvo) {
      definirPushDesativadoPeloUsuario(false);
      state.pushSubscription = subscription;
      state.pushRessincronizado = true;
      atualizarBadgeApp();
      mostrarToast(
        navigator.standalone === true
          ? "Avisos ativados! Para deixar só o número no ícone, ajuste em Ajustes → Notificações → Botafogo."
          : "Avisos de novas notícias ativados",
      );
    } else {
      state.pushSubscription = null;
      mostrarToast(
        "Permissão concedida, mas falta criar a tabela no Supabase. Tente tocar novamente depois.",
      );
    }
  } catch (err) {
    if (err?.name === "NotAllowedError") {
      mostrarToast("Permissão de notificações não concedida");
    } else {
      console.warn("[Push] Erro ao alternar avisos:", err);
      mostrarToast("Não foi possível ativar os avisos agora");
    }
  } finally {
    state.pushOcupado = false;
    atualizarBotaoNotificacoes();
  }
}

// ---------------------------------------------------------------------------
// Tema claro / escuro (2 estados seguindo o padrão do navegador)
// ---------------------------------------------------------------------------

function obterEsquemaSistema() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function obterEsquemaRenderizado() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const content = meta?.getAttribute("content");
  if (content === "light" || content === "dark") return content;
  return obterEsquemaSistema();
}

function aplicarMetaTema(valor) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = valor === "light" || valor === "dark" ? valor : "light dark";
  }
}

function alternarTema() {
  const atual = obterEsquemaRenderizado();
  const alvo = atual === "dark" ? "light" : "dark";
  const sistema = obterEsquemaSistema();

  try {
    if (alvo === sistema) {
      localStorage.removeItem(STORAGE_TEMA);
      aplicarMetaTema("light dark");
    } else {
      localStorage.setItem(STORAGE_TEMA, alvo);
      aplicarMetaTema(alvo);
    }
  } catch {
    aplicarMetaTema(alvo);
  }
}

// ---------------------------------------------------------------------------
// Notificações Toast (Popover manual + anúncio acessível + desfazer)
// ---------------------------------------------------------------------------

function anunciarLeitorTela(mensagem, temAcoes = false) {
  const texto = temAcoes ? `${mensagem} Ações disponíveis.` : mensagem;
  if (typeof document.ariaNotify === "function") {
    try {
      document.ariaNotify(texto);
      return;
    } catch {
      // Usa fallback via live region
    }
  }
  dom.srAnnouncer.textContent = "";
  window.requestAnimationFrame(() => {
    dom.srAnnouncer.textContent = texto;
  });
}

function limparTimerToast() {
  if (state.toastTimer) {
    window.clearTimeout(state.toastTimer);
    state.toastTimer = null;
  }
}

function agendarFechamentoToast() {
  limparTimerToast();
  if (state.toastPausado || !state.toastAtivo) return;
  state.toastTimer = window.setTimeout(() => {
    if (!state.toastPausado && state.toastAtivo) {
      fecharToast(false);
    }
  }, state.toastDuracaoMs);
}

function fecharToast(manual = false) {
  limparTimerToast();
  const el = state.toastAtivo;
  if (!el) return;

  const tinhaFoco = el.contains(document.activeElement);
  state.toastAtivo = null;
  state.toastPausado = false;

  if (SUPORTA_POPOVER && typeof el.hidePopover === "function") {
    try {
      el.hidePopover();
    } catch {
      // Popover já pode estar fechado
    }
  } else {
    el.classList.remove("is-open");
  }
  el.remove();

  if (manual && tinhaFoco && state.focoAntesToast?.isConnected) {
    state.focoAntesToast.focus();
  }
  state.focoAntesToast = null;
}

function mostrarToast(mensagem, { labelAcao, onAcao, duracaoMs = TEMPO_TOAST_MS } = {}) {
  fecharToast(false);
  state.toastDuracaoMs = duracaoMs;
  state.focoAntesToast = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const toast = document.createElement("div");
  const toastId = `toast-${Date.now()}`;
  toast.id = toastId;
  toast.className = "toast-item";
  toast.setAttribute("role", "status");
  toast.setAttribute("popover", "manual");

  const msgEl = document.createElement("span");
  msgEl.className = "toast-message";
  msgEl.textContent = mensagem;
  toast.append(msgEl);

  const actionsEl = document.createElement("div");
  actionsEl.className = "toast-actions";

  if (labelAcao && typeof onAcao === "function") {
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "toast-undo-btn";
    undoBtn.textContent = labelAcao;
    undoBtn.addEventListener("click", () => {
      fecharToast(true);
      onAcao();
    });
    actionsEl.append(undoBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close-btn";
  closeBtn.setAttribute("aria-label", "Fechar aviso");
  if (SUPORTA_POPOVER) {
    closeBtn.setAttribute("popovertarget", toastId);
    closeBtn.setAttribute("popovertargetaction", "hide");
  }
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => fecharToast(true));
  actionsEl.append(closeBtn);

  toast.append(actionsEl);

  // Pausa auto-fechamento enquanto o usuário estiver focado ou com ponteiro no toast
  const pausar = () => {
    state.toastPausado = true;
    limparTimerToast();
  };
  const retomar = () => {
    if (toast.contains(document.activeElement)) return;
    state.toastPausado = false;
    agendarFechamentoToast();
  };

  toast.addEventListener("focusin", pausar);
  toast.addEventListener("focusout", () => {
    window.setTimeout(() => {
      if (!toast.contains(document.activeElement)) retomar();
    }, 0);
  });
  toast.addEventListener("pointerenter", pausar);
  toast.addEventListener("pointerleave", retomar);

  dom.toastRegion.append(toast);
  state.toastAtivo = toast;

  if (SUPORTA_POPOVER && typeof toast.showPopover === "function") {
    try {
      toast.showPopover();
    } catch {
      toast.classList.add("is-open");
    }
  } else {
    toast.classList.add("is-open");
  }

  anunciarLeitorTela(mensagem, Boolean(labelAcao));
  agendarFechamentoToast();
}

// ---------------------------------------------------------------------------
// Copiar endereço
// ---------------------------------------------------------------------------

async function copiarEndereco(url) {
  const destino = urlSegura(url);
  if (destino === "#") return;

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(destino);
      mostrarToast("Endereço copiado");
      return;
    }
  } catch {
    // Segue para fallback clássico
  }

  const area = document.createElement("textarea");
  area.value = destino;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.insetBlockStart = "-9999px";
  document.body.append(area);
  area.select();
  try {
    document.execCommand("copy");
    mostrarToast("Endereço copiado");
  } catch {
    mostrarToast("Não foi possível copiar o endereço");
  } finally {
    area.remove();
  }
}

// ---------------------------------------------------------------------------
// Normalização, validação estrita e deduplicação (paridade com coletor.py)
// ---------------------------------------------------------------------------

function removerAcentos(texto) {
  return String(texto || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizarTextoComparacao(texto) {
  return removerAcentos(decodificarEntidadesHtml(texto))
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodificarEntidadesHtml(texto) {
  const bruto = String(texto || "");
  if (!bruto || !bruto.includes("&")) return bruto;
  try {
    const doc = new DOMParser().parseFromString(bruto, "text/html");
    return doc.documentElement.textContent || bruto;
  } catch {
    return bruto;
  }
}

function limparTitulo(titulo) {
  if (!titulo) return "";
  return decodificarEntidadesHtml(titulo)
    .replace(/\s+/g, " ")
    .trim()
    .replace(PADRAO_SUFIXO_FONTE, "")
    .replace(/\s*[-–—|]\s*$/, "")
    .trim();
}

function dominioCorresponde(hostname, alvo) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  const domAlvo = String(alvo || "").toLowerCase().replace(/\.$/, "");
  return host === domAlvo || host.endsWith(`.${domAlvo}`);
}

function urlProibida(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (!host) return true;
    return DOMINIOS_PROIBIDOS.some((dom) => dominioCorresponde(host, dom));
  } catch {
    return true;
  }
}

function normalizarUrl(url) {
  if (typeof url !== "string" || !url.trim()) return "";
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    parsed.hash = "";
    const chavesRemover = [];
    for (const key of parsed.searchParams.keys()) {
      const kLower = key.toLowerCase();
      if (kLower.startsWith("utm_") || PARAMS_RASTREAMENTO_EXATOS.has(kLower)) {
        chavesRemover.push(key);
      }
    }
    for (const key of chavesRemover) {
      parsed.searchParams.delete(key);
    }
    return parsed.href;
  } catch {
    return "";
  }
}

function urlValidaParaFonte(url, fonte) {
  if (!url || !FONTES_PERMITIDAS.includes(fonte) || urlProibida(url)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    const dominios = DOMINIOS_FONTE[fonte] || [];
    if (!dominios.some((dom) => dominioCorresponde(host, dom))) return false;
    if (fonte === "O Globo" && host.includes("extra.globo.com")) return false;
    if ((PATHS_EXCLUIDOS[fonte] || []).some((trecho) => path.includes(trecho))) return false;
    if (!path || path === "/") return false;
    return true;
  } catch {
    return false;
  }
}

function ehBotafogoRj(titulo, url, fonte) {
  const tituloNorm = normalizarTextoComparacao(titulo);
  let pathNorm = "";
  try {
    pathNorm = removerAcentos(new URL(url).pathname).toLowerCase();
  } catch {
    return false;
  }
  const textoCheck = `${tituloNorm} ${pathNorm}`;
  const homonimos = [
    "botafogo sp",
    "botafogo-sp",
    "botafogo pb",
    "botafogo-pb",
    "botafogo de ribeirao",
    "botafogo da paraiba",
  ];
  if (
    homonimos.some((h) => textoCheck.includes(h)) &&
    !textoCheck.includes("botafogo rj") &&
    !textoCheck.includes("botafogo-rj") &&
    !textoCheck.includes("glorioso")
  ) {
    return false;
  }

  const termos = ["botafogo", "glorioso", "alvinegro", "nilton santos", "engenhao"];
  if (fonte === "ge") {
    if (pathNorm.includes("/futebol/times/botafogo")) return true;
    return termos.some((t) => tituloNorm.includes(t));
  }
  if (fonte === "FogãoNET") return true;
  return termos.some((t) => tituloNorm.includes(t) || pathNorm.includes(t));
}

function parseIsoSeguro(valor) {
  const limpo = String(valor || "").trim();
  if (limpo.length < 10) return "";
  const ms = Date.parse(limpo);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

function parsePubDateRss2Json(valor) {
  const limpo = String(valor || "").trim();
  if (!limpo) return "";
  // rss2json devolve pubDate em UTC sem sufixo "Z" (ex.: "2026-12-27 14:05:00")
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(limpo)) {
    return parseIsoSeguro(`${limpo.replace(" ", "T")}Z`);
  }
  return parseIsoSeguro(limpo);
}

function extrairEspnId(texto) {
  const match = String(texto || "").match(PADRAO_ESPN_ID);
  return match ? match[1] : null;
}

async function gerarIdNoticia(url) {
  const alvo = String(url || "");
  if (globalThis.crypto?.subtle && typeof TextEncoder === "function") {
    try {
      const bytes = new TextEncoder().encode(alvo);
      const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
        .slice(0, 16);
    } catch {
      // Cai no fallback determinístico abaixo
    }
  }
  let h1 = 0xdeadbeef ^ alvo.length;
  let h2 = 0x41c6ce57 ^ alvo.length;
  for (let i = 0; i < alvo.length; i += 1) {
    const ch = alvo.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

function extrairTokensChave(titulo) {
  const norm = normalizarTextoComparacao(titulo);
  return new Set(
    norm.split(" ").filter((tok) => tok.length >= 3 && !STOPWORDS_DEDUP.has(tok)),
  );
}

function similaridadeBigramas(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const mapaA = new Map();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bi = a.slice(i, i + 2);
    mapaA.set(bi, (mapaA.get(bi) || 0) + 1);
  }
  let intersecao = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bi = b.slice(i, i + 2);
    const qtd = mapaA.get(bi) || 0;
    if (qtd > 0) {
      intersecao += 1;
      mapaA.set(bi, qtd - 1);
    }
  }
  return (2 * intersecao) / (a.length + b.length - 2);
}

function saoDuplicatas(normA, tokensA, msA, normB, tokensB, msB) {
  const sim = similaridadeBigramas(normA, normB);
  if (sim >= LIMIAR_SIMILARIDADE) return true;
  if (Math.abs(msA - msB) / 3600000 > JANELA_DEDUP_HORAS) return false;
  if (tokensA.size < 2 || tokensB.size < 2) return false;

  let inter = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) inter += 1;
  }
  if (inter < 2) return false;

  const contencao = inter / Math.min(tokensA.size, tokensB.size);
  const jaccard = inter / (tokensA.size + tokensB.size - inter);
  return contencao >= 0.65 && (sim >= 0.45 || jaccard >= 0.5);
}

function limparParagrafosExtraidos(paragrafosBrutos, titulo = "") {
  const brutoJunto = paragrafosBrutos.join(" ").toLowerCase();
  if (brutoJunto.length < 900 && TERMOS_PAYWALL_BLOCO.some((t) => brutoJunto.includes(t))) {
    return null;
  }

  const paragrafos = [];
  for (const bruto of paragrafosBrutos) {
    const linha = String(bruto || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    if (!linha) continue;
    if (PADROES_LINHA_BOILERPLATE.some((padrao) => padrao.test(linha))) continue;
    if (
      linha.length < 220 &&
      (PADRAO_LEGENDA_FOTO_INICIO.test(linha) || PADRAO_LEGENDA_FOTO_MEIO.test(linha))
    ) {
      continue;
    }
    paragrafos.push(linha);
  }

  const tituloNorm = normalizarTextoComparacao(titulo);
  let inicio = 0;
  while (inicio < paragrafos.length && inicio < 5) {
    const atual = paragrafos[inicio];
    if (
      inicio === 0 &&
      tituloNorm &&
      similaridadeBigramas(normalizarTextoComparacao(atual), tituloNorm) >= 0.85
    ) {
      inicio += 1;
      continue;
    }
    if (PADROES_BYLINE_INICIAL.some((padrao) => padrao.test(atual))) {
      inicio += 1;
      continue;
    }
    break;
  }

  const finais = paragrafos.slice(inicio);
  if (
    finais.length > 0 &&
    tituloNorm &&
    similaridadeBigramas(normalizarTextoComparacao(finais[0]), tituloNorm) >= 0.85
  ) {
    finais.shift();
  }

  const texto = finais.join("\n\n").trim();
  if (texto.length < MIN_CARACTERES_TEXTO) return null;
  const topoLower = texto.toLowerCase().slice(0, 400);
  if (texto.length < 700 && TERMOS_PAYWALL_BLOCO.some((t) => topoLower.includes(t))) {
    return null;
  }
  return texto;
}

function extrairTextoLimpoEspnHtml(storyHtml, titulo = "") {
  const bruto = String(storyHtml || "").trim();
  if (!bruto) return null;

  const semEmbeds = bruto.replace(PADRAO_TAGS_EMBED_ESPN, "");
  let doc;
  try {
    doc = new DOMParser().parseFromString(`<div>${semEmbeds}</div>`, "text/html");
  } catch {
    return null;
  }

  const paragrafosBrutos = Array.from(doc.querySelectorAll("p, h2, h3, li")).map(
    (el) => el.textContent || "",
  );
  return limparParagrafosExtraidos(paragrafosBrutos, titulo);
}

// ---------------------------------------------------------------------------
// Busca ao vivo nas 5 fontes permitidas (direto do navegador, sem token)
// ---------------------------------------------------------------------------

async function fetchComTimeout(url, options = {}, timeoutMs = TEMPO_LIVE_FETCH_MS) {
  // Evita cache: 'no-store' em CORS para não disparar preflight OPTIONS com Cache-Control/Pragma
  const resp = await fetch(url, {
    referrerPolicy: "no-referrer",
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  return resp;
}

function mapearItensFalkor(dados, fonte) {
  const items = Array.isArray(dados?.items) ? dados.items : [];
  const lista = [];
  for (const item of items) {
    if (!item || item.type !== "materia") continue;
    const titulo = limparTitulo(item.content?.title || "");
    const url = normalizarUrl(item.content?.url || "");
    const publicado_em = parseIsoSeguro(item.publication || "");
    if (!titulo || !url || !publicado_em) continue;
    lista.push({ titulo, fonte, url, publicado_em });
  }
  return lista;
}

function mapearItensRss2Json(dados, fonte) {
  if (dados?.status !== "ok" || !Array.isArray(dados.items)) return [];
  const lista = [];
  for (const item of dados.items) {
    const titulo = limparTitulo(item?.title || "");
    const url = normalizarUrl(item?.link || "");
    const publicado_em = parsePubDateRss2Json(item?.pubDate || "");
    if (!titulo || !url || !publicado_em) continue;
    lista.push({ titulo, fonte, url, publicado_em });
  }
  return lista;
}

function parseXmlRss(xmlText, fonte) {
  const doc = new DOMParser().parseFromString(String(xmlText || ""), "text/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error(`XML RSS inválido para ${fonte}`);
  }

  const lista = [];
  for (const node of doc.querySelectorAll("item")) {
    const titulo = limparTitulo(node.querySelector("title")?.textContent || "");
    const url = normalizarUrl((node.querySelector("link")?.textContent || "").trim());
    const pubRaw = (node.querySelector("pubDate")?.textContent || "").trim();
    const publicado_em = parseIsoSeguro(pubRaw);
    if (!titulo || !url || !publicado_em) continue;
    lista.push({ titulo, fonte, url, publicado_em });
  }
  return lista;
}

async function buscarAoVivoGe() {
  const rssUrl = `${URL_CORS_PROXY_PREFIX}${URL_RSS_GE}?t=${Math.floor(Date.now() / 30000)}`;
  const [resFalkor, resRss] = await Promise.allSettled([
    fetchComTimeout(URL_FALKOR_GE).then((r) => r.json()),
    fetchComTimeout(rssUrl).then((r) => r.text()),
  ]);

  const itens = [];
  let ok = false;
  if (resFalkor.status === "fulfilled") {
    ok = true;
    itens.push(...mapearItensFalkor(resFalkor.value, "ge"));
  }
  if (resRss.status === "fulfilled") {
    try {
      const rssItens = parseXmlRss(resRss.value, "ge");
      if (rssItens.length > 0) {
        ok = true;
        itens.push(...rssItens);
      }
    } catch {
      // Mantém resultados do Falkor se o XML falhar
    }
  }
  if (!ok) throw new Error("ge indisponível");
  return { ok: true, itens };
}

async function buscarAoVivoOGlobo() {
  const resp = await fetchComTimeout(URL_FALKOR_OGLOBO);
  const dados = await resp.json();
  return { ok: true, itens: mapearItensFalkor(dados, "O Globo") };
}

async function buscarAoVivoFogaoNet() {
  // Primário: RSS XML direto via proxy.cors.dev (sem cache de 1h do rss2json)
  try {
    const rssUrl = `${URL_CORS_PROXY_PREFIX}${URL_RSS_FOGAONET}?t=${Math.floor(Date.now() / 15000)}`;
    const resp = await fetchComTimeout(rssUrl);
    const xmlText = await resp.text();
    const itens = parseXmlRss(xmlText, "FogãoNET");
    if (itens.length > 0) {
      return { ok: true, itens };
    }
  } catch {
    // Fallback para rss2json se o proxy oscilar
  }

  const resp = await fetchComTimeout(URL_RSS2JSON_FOGAONET);
  const dados = await resp.json();
  if (dados?.status !== "ok") throw new Error("rss2json indisponível");
  return { ok: true, itens: mapearItensRss2Json(dados, "FogãoNET") };
}

async function buscarAoVivoEspn() {
  const resp = await fetchComTimeout(URL_ESPN_NEWS);
  const dados = await resp.json();
  const articles = Array.isArray(dados?.articles) ? dados.articles : [];
  const itens = [];
  for (const art of articles) {
    if (!art || art.type === "Media") continue;
    const titulo = limparTitulo(art.headline || "");
    const url = normalizarUrl(art.links?.web?.href || "");
    const publicado_em = parseIsoSeguro(art.published || "");
    if (!titulo || !url || !publicado_em) continue;
    const apiSelf = art.links?.api?.self?.href || "";
    const apiNews = art.links?.api?.news?.href || "";
    const espnId = extrairEspnId(apiSelf) || extrairEspnId(apiNews) || extrairEspnId(url);
    itens.push({ titulo, fonte: "ESPN", url, publicado_em, espnId });
  }
  return { ok: true, itens };
}

async function buscarAoVivoLance() {
  const resp = await fetchComTimeout(`${URL_LANCE_SITEMAP}?t=${Math.floor(Date.now() / 60000)}`);
  const xmlText = await resp.text();
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  const urlNodes = Array.from(doc.getElementsByTagNameNS("*", "url"));
  const itens = [];

  for (const node of urlNodes) {
    const loc = (node.getElementsByTagNameNS("*", "loc")[0]?.textContent || "").trim();
    const titleRaw = node.getElementsByTagNameNS("*", "title")[0]?.textContent || "";
    const pubRaw = (node.getElementsByTagNameNS("*", "publication_date")[0]?.textContent || "").trim();
    const url = normalizarUrl(loc);
    const titulo = limparTitulo(titleRaw);
    const publicado_em = parseIsoSeguro(pubRaw);
    if (!titulo || !url || !publicado_em) continue;
    itens.push({ titulo, fonte: "Lance!", url, publicado_em });
  }
  return { ok: true, itens };
}

async function enriquecerNoticiaHtmlAoVivo(item, timeoutMs = 6500) {
  if (!item || !FONTES_EXTRACAO_HTML.has(item.fonte)) return item;
  try {
    const resp = await fetchComTimeout(`${URL_CORS_PROXY_PREFIX}${item.url}`, {}, timeoutMs);
    const htmlText = await resp.text();
    const doc = new DOMParser().parseFromString(htmlText, "text/html");
    for (const el of doc.querySelectorAll("script, style, aside, nav, footer, figcaption, figure, iframe, form, button")) {
      el.remove();
    }
    // Remove cards de "Outras notícias" aninhados em <article>/<main> (ex.: Lance!)
    for (const link of doc.querySelectorAll("article a, main a")) {
      if (link.querySelector("p, h1, h2, h3, h4, div")) {
        link.remove();
      }
    }

    let nodes = [];
    if (item.fonte === "FogãoNET") {
      nodes = Array.from(doc.querySelectorAll(".fn-post__content p, .fn-post-body p"));
      if (nodes.length === 0) {
        nodes = Array.from(doc.querySelectorAll("article p"));
      }
    } else if (item.fonte === "ge" || item.fonte === "O Globo") {
      nodes = Array.from(doc.querySelectorAll("article p.content-text__container"));
    } else if (item.fonte === "Lance!") {
      nodes = Array.from(doc.querySelectorAll("article p"));
      if (nodes.length === 0) {
        nodes = Array.from(doc.querySelectorAll("main p"));
      }
    }

    const texto = limparParagrafosExtraidos(
      nodes.map((el) => el.textContent || ""),
      item.titulo,
    );
    if (texto) {
      return { ...item, texto_completo: true, texto, extracaoTentada: true };
    }
    return { ...item, texto_completo: false, texto: null, extracaoTentada: true };
  } catch {
    return item;
  }
}

async function enriquecerNoticiaEspn(item) {
  const espnId = item.espnId || extrairEspnId(item.url);
  if (!espnId) return item;
  try {
    const resp = await fetchComTimeout(
      `${URL_ESPN_STORY_BASE}${encodeURIComponent(espnId)}?lang=pt&region=br`,
    );
    const dados = await resp.json();
    const hl = Array.isArray(dados?.headlines) && dados.headlines[0] ? dados.headlines[0] : dados;
    const texto = extrairTextoLimpoEspnHtml(hl?.story || "", item.titulo);
    let publicado_em = item.publicado_em;
    const pubRefinado = parseIsoSeguro(hl?.published || "");
    if (pubRefinado) {
      const msRef = timestampSeguro(pubRefinado);
      const msAtual = timestampSeguro(item.publicado_em);
      if (msRef <= Date.now() + 10 * 60000 && Math.abs(msRef - msAtual) <= 7 * 86400000) {
        publicado_em = pubRefinado;
      }
    }
    if (texto) {
      return { ...item, publicado_em, texto_completo: true, texto, extracaoTentada: true };
    }
    return { ...item, publicado_em, extracaoTentada: true };
  } catch {
    return item;
  }
}

async function enriquecerNoticiaAoVivo(item, timeoutMs = 6500) {
  if (!item) return item;
  if (item.texto_completo === true && item.texto) return item;
  if (item.fonte === "ESPN") {
    return enriquecerNoticiaEspn(item);
  }
  if (FONTES_EXTRACAO_HTML.has(item.fonte)) {
    return enriquecerNoticiaHtmlAoVivo(item, timeoutMs);
  }
  return item;
}

async function coletarFontesAoVivo() {
  const resultados = await Promise.allSettled([
    buscarAoVivoGe(),
    buscarAoVivoOGlobo(),
    buscarAoVivoFogaoNet(),
    buscarAoVivoEspn(),
    buscarAoVivoLance(),
  ]);

  const candidatos = [];
  let fontesOk = 0;
  for (const res of resultados) {
    if (res.status === "fulfilled" && res.value?.ok) {
      fontesOk += 1;
      candidatos.push(...(res.value.itens || []));
    }
  }
  return { candidatos, fontesOk, fontesTotal: resultados.length };
}

function atualizarContagemBruta(lista) {
  const contagem = Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, 0]));
  for (const item of lista) {
    if (Object.hasOwn(contagem, item.fonte)) {
      contagem[item.fonte] += 1;
    }
  }
  return contagem;
}

function obterTimestampExibicao() {
  const msBase = timestampSeguro(state.baseAtualizadoEm);
  const msLive = timestampSeguro(state.verificadoAoVivoEm);
  if (msLive > msBase) return state.verificadoAoVivoEm;
  return state.baseAtualizadoEm || state.verificadoAoVivoEm || "";
}

async function mesclarComNoticiasAoVivo(baseNoticias, liveCandidatos) {
  const mapaBasePorId = new Map();
  const mapaBasePorUrl = new Map();
  const assinaturasBase = [];
  const qtdBasePorFonte = Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, 0]));
  const minMsPorFonte = Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, Infinity]));

  for (const item of baseNoticias) {
    const urlNorm = normalizarUrl(item.url) || item.url;
    const ms = timestampSeguro(item.publicado_em);
    mapaBasePorId.set(item.id, item);
    if (urlNorm) mapaBasePorUrl.set(urlNorm, item);
    if (Object.hasOwn(qtdBasePorFonte, item.fonte)) {
      qtdBasePorFonte[item.fonte] += 1;
      if (ms && ms < minMsPorFonte[item.fonte]) {
        minMsPorFonte[item.fonte] = ms;
      }
    }
    assinaturasBase.push({
      item,
      norm: normalizarTextoComparacao(item.titulo),
      tokens: extrairTokensChave(item.titulo),
      ms,
    });
  }

  const agora = Date.now();
  const limiteIdadeMs = agora - MAX_IDADE_DIAS * 86400000;
  const limiteFuturoMs = agora + 10 * 60000;
  const msBaseAtualizado = timestampSeguro(state.baseAtualizadoEm);
  const limiteRecenteAoVivoMs = msBaseAtualizado
    ? msBaseAtualizado - JANELA_GRACA_AO_VIVO_MS
    : 0;

  // Higieniza o cache ao vivo da sessão para evitar oscilação entre atualizações
  for (const [urlCached, cached] of Array.from(state.liveCache.entries())) {
    if (!cached || timestampSeguro(cached.publicado_em) < limiteIdadeMs) {
      state.liveCache.delete(urlCached);
      continue;
    }
    const baseItem = mapaBasePorId.get(cached.id) || mapaBasePorUrl.get(urlCached);
    if (baseItem) {
      const temTextoEnriquecido = cached.texto_completo === true && Boolean(cached.texto);
      if (!(temTextoEnriquecido && !baseItem.texto_completo)) {
        state.liveCache.delete(urlCached);
      }
    }
  }

  // Combina candidatos recém-buscados com itens ao vivo já validados na sessão
  const candidatosCombinados = [];
  const urlsNoLote = new Set();
  for (const cand of liveCandidatos) {
    if (!cand) continue;
    const urlNorm = normalizarUrl(cand.url);
    if (urlNorm) urlsNoLote.add(urlNorm);
    const cached = urlNorm ? state.liveCache.get(urlNorm) : null;
    if (cached && cached.texto_completo === true && cached.texto) {
      candidatosCombinados.push({
        ...cand,
        texto_completo: true,
        texto: cached.texto,
        extracaoTentada: true,
      });
    } else if (cached && cached.extracaoTentada === true) {
      candidatosCombinados.push({
        ...cand,
        texto_completo: false,
        texto: null,
        extracaoTentada: true,
      });
    } else {
      candidatosCombinados.push(cand);
    }
  }
  for (const [urlCached, cached] of state.liveCache.entries()) {
    if (!urlsNoLote.has(urlCached)) {
      candidatosCombinados.push(cached);
    }
  }

  const livePorFonte = Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, []]));
  const urlsLiveVistas = new Set();
  for (const cand of candidatosCombinados) {
    if (!cand || !FONTES_PERMITIDAS.includes(cand.fonte)) continue;
    const url = normalizarUrl(cand.url);
    if (!url || urlsLiveVistas.has(url)) continue;
    if (!urlValidaParaFonte(url, cand.fonte)) continue;
    if (!ehBotafogoRj(cand.titulo, url, cand.fonte)) continue;
    const ms = timestampSeguro(cand.publicado_em);
    if (!ms || ms < limiteIdadeMs || ms > limiteFuturoMs) continue;
    if (qtdBasePorFonte[cand.fonte] >= 12 && ms < minMsPorFonte[cand.fonte]) continue;
    if (qtdBasePorFonte[cand.fonte] > 0 && limiteRecenteAoVivoMs && ms < limiteRecenteAoVivoMs) {
      continue;
    }
    urlsLiveVistas.add(url);
    livePorFonte[cand.fonte].push({ ...cand, url, ms });
  }

  const liveFiltrados = [];
  for (const fonte of FONTES_PERMITIDAS) {
    const ordenados = livePorFonte[fonte].toSorted((a, b) => b.ms - a.ms);
    liveFiltrados.push(...ordenados.slice(0, MAX_ITENS_AO_VIVO_POR_FONTE));
  }

  const liveComId = await Promise.all(
    liveFiltrados.map(async (cand) => ({
      ...cand,
      id: await gerarIdNoticia(cand.url),
    })),
  );

  // Ordena por prioridade editorial e depois por horário mais recente
  liveComId.sort((a, b) => {
    const prioDiff = (PRIORIDADE_FONTES[a.fonte] || 99) - (PRIORIDADE_FONTES[b.fonte] || 99);
    if (prioDiff !== 0) return prioDiff;
    return b.ms - a.ms;
  });

  const idsSubstituidos = new Set();
  const idsEspnBaseEnriquecer = new Map();
  const novosAceitos = [];
  const assinaturasNovos = [];

  for (const cand of liveComId) {
    const existente = mapaBasePorId.get(cand.id) || mapaBasePorUrl.get(cand.url);
    if (existente) {
      if (cand.fonte === "ESPN" && !existente.texto_completo && cand.espnId) {
        idsEspnBaseEnriquecer.set(existente.id, cand.espnId);
      }
      continue;
    }

    const norm = normalizarTextoComparacao(cand.titulo);
    const tokens = extrairTokensChave(cand.titulo);
    if (!norm) continue;

    // Descarta se duplicar um novo item já aceito com maior/igual prioridade
    const dupNovo = assinaturasNovos.some((a) =>
      saoDuplicatas(norm, tokens, cand.ms, a.norm, a.tokens, a.ms),
    );
    if (dupNovo) continue;

    // Verifica colisão com itens já presentes em data/noticias.json
    let descartarPorBase = false;
    const substituirCandidatos = [];
    for (const entry of assinaturasBase) {
      if (!saoDuplicatas(norm, tokens, cand.ms, entry.norm, entry.tokens, entry.ms)) continue;
      const baseItem = entry.item;
      const prioCand = PRIORIDADE_FONTES[cand.fonte] || 99;
      const prioBase = PRIORIDADE_FONTES[baseItem.fonte] || 99;
      if (
        prioBase <= prioCand ||
        baseItem.texto_completo === true ||
        Object.hasOwn(state.ocultas, baseItem.id)
      ) {
        descartarPorBase = true;
        break;
      }
      substituirCandidatos.push(baseItem.id);
    }

    if (descartarPorBase) continue;

    for (const idSub of substituirCandidatos) {
      idsSubstituidos.add(idSub);
    }

    const jaEnriquecido = cand.texto_completo === true && Boolean(cand.texto);
    const novoItem = {
      id: cand.id,
      titulo: cand.titulo,
      fonte: cand.fonte,
      url: cand.url,
      publicado_em: cand.publicado_em,
      texto_completo: jaEnriquecido,
      texto: jaEnriquecido ? cand.texto : null,
      extracaoTentada: Boolean(cand.extracaoTentada || jaEnriquecido),
      ...(cand.espnId ? { espnId: cand.espnId } : {}),
    };
    novosAceitos.push(novoItem);
    assinaturasNovos.push({ norm, tokens, ms: cand.ms });
  }

  // Prioriza as matérias mais recentes ao gastar o orçamento de enriquecimento ao vivo
  novosAceitos.sort((a, b) => timestampSeguro(b.publicado_em) - timestampSeguro(a.publicado_em));

  // Pré-extrai até MAX_ENRIQUECIMENTO_AO_VIVO matérias novas (todas as 5 fontes)
  let orcamentoAoVivo = MAX_ENRIQUECIMENTO_AO_VIVO;
  const novosEnriquecidos = await Promise.all(
    novosAceitos.map(async (item) => {
      if ((item.texto_completo === true && item.texto) || item.extracaoTentada === true) {
        return item;
      }
      if (orcamentoAoVivo <= 0) return item;
      if (item.fonte === "ESPN" || FONTES_EXTRACAO_HTML.has(item.fonte)) {
        orcamentoAoVivo -= 1;
        return enriquecerNoticiaAoVivo(item);
      }
      return item;
    }),
  );

  const listaBaseAjustada = await Promise.all(
    baseNoticias
      .filter((item) => !idsSubstituidos.has(item.id))
      .map(async (item) => {
        if (!item.texto_completo) {
          const urlNorm = normalizarUrl(item.url) || item.url;
          const cachedBase = urlNorm ? state.liveCache.get(urlNorm) : null;
          if (cachedBase && cachedBase.texto_completo === true && cachedBase.texto) {
            return { ...item, texto_completo: true, texto: cachedBase.texto };
          }
        }
        const espnId = idsEspnBaseEnriquecer.get(item.id);
        if (espnId && !item.texto_completo && orcamentoAoVivo > 0) {
          orcamentoAoVivo -= 1;
          const enriquecida = await enriquecerNoticiaEspn({ ...item, espnId });
          delete enriquecida.espnId;
          return enriquecida;
        }
        return item;
      }),
  );

  const novosLimpos = novosEnriquecidos.map((item) => {
    const copia = { ...item };
    delete copia.espnId;
    return copia;
  });

  // Atualiza cache da sessão com os itens novos (cap de 80 mais recentes)
  for (const item of novosLimpos) {
    state.liveCache.set(item.url, item);
  }
  if (state.liveCache.size > 80) {
    const mantidos = Array.from(state.liveCache.entries())
      .toSorted((a, b) => timestampSeguro(b[1].publicado_em) - timestampSeguro(a[1].publicado_em))
      .slice(0, 80);
    state.liveCache = new Map(mantidos);
  }

  return [...novosLimpos, ...listaBaseAjustada].toSorted(
    (a, b) => timestampSeguro(b.publicado_em) - timestampSeguro(a.publicado_em),
  );
}

function obterNovasVisiveis(noticiasAntes, noticiasDepois, vistasAntes) {
  const idsAntes = new Set();
  const urlsAntes = new Set();
  const assinaturasAntes = [];

  for (const item of noticiasAntes) {
    if (!item) continue;
    idsAntes.add(item.id);
    const urlNorm = normalizarUrl(item.url) || item.url;
    if (urlNorm) urlsAntes.add(urlNorm);
    const norm = normalizarTextoComparacao(item.titulo);
    if (norm) {
      assinaturasAntes.push({
        norm,
        tokens: extrairTokensChave(item.titulo),
        ms: timestampSeguro(item.publicado_em),
      });
    }
  }

  const urlsOcultas = new Set();
  const assinaturasOcultas = [];
  for (const entry of Object.values(state.ocultas)) {
    if (!entry) continue;
    const urlNorm = normalizarUrl(entry.url) || entry.url;
    if (urlNorm) urlsOcultas.add(urlNorm);
    if (entry.titulo) {
      const norm = normalizarTextoComparacao(entry.titulo);
      if (norm) {
        assinaturasOcultas.push({
          norm,
          tokens: extrairTokensChave(entry.titulo),
          ms: timestampSeguro(entry.publicado_em),
        });
      }
    }
  }

  return noticiasDepois.filter((item) => {
    if (!item) return false;
    if (Object.hasOwn(state.ocultas, item.id)) return false;
    const urlNorm = normalizarUrl(item.url) || item.url;
    if (urlNorm && urlsOcultas.has(urlNorm)) return false;
    if (idsAntes.has(item.id)) return false;
    if (urlNorm && urlsAntes.has(urlNorm)) return false;
    if (vistasAntes && vistasAntes.has(item.id)) return false;

    const norm = normalizarTextoComparacao(item.titulo);
    if (norm) {
      const tokens = extrairTokensChave(item.titulo);
      const ms = timestampSeguro(item.publicado_em);
      const dupAntes = assinaturasAntes.some((entry) =>
        saoDuplicatas(norm, tokens, ms, entry.norm, entry.tokens, entry.ms),
      );
      if (dupAntes) return false;
      const dupOculta = assinaturasOcultas.some((entry) =>
        saoDuplicatas(norm, tokens, ms, entry.norm, entry.tokens, entry.ms),
      );
      if (dupOculta) return false;
    }

    return true;
  });
}

function formatarMensagemNovasNoticias(novasLista, manual) {
  const total = novasLista.length;
  if (state.filtroAtivo === "Todas") {
    if (manual) {
      return total === 1 ? "1 nova notícia carregada" : `${total} novas notícias carregadas`;
    }
    return total === 1 ? "1 nova notícia" : `${total} novas notícias`;
  }

  const noFiltro = novasLista.filter((item) => item.fonte === state.filtroAtivo).length;
  if (noFiltro === total) {
    return noFiltro === 1
      ? `1 nova notícia em ${state.filtroAtivo}`
      : `${noFiltro} novas notícias em ${state.filtroAtivo}`;
  }
  if (noFiltro > 0) {
    return `${total} novas notícias (${noFiltro} em ${state.filtroAtivo})`;
  }

  const fontes = [...new Set(novasLista.map((item) => item.fonte))];
  if (fontes.length === 1) {
    return total === 1
      ? `1 nova notícia em ${fontes[0]}`
      : `${total} novas notícias em ${fontes[0]}`;
  }
  return `${total} novas notícias em outras fontes`;
}

// ---------------------------------------------------------------------------
// Carregamento de dados (data/noticias.json, data/proximo_jogo.json e fontes ao vivo)
// ---------------------------------------------------------------------------

async function fetchJsonSemCache(caminho) {
  const caminhoLimpo = caminho.replace(/^\.\//, "");
  const repoInfo = detectarRepoGithub();

  if (repoInfo) {
    const { owner, repo } = repoInfo;

    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${caminhoLimpo}?ref=main`;
    try {
      const resp = await fetch(apiUrl, {
        headers: {
          Accept: "application/vnd.github.raw+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(TEMPO_REQUISICAO_MS),
      });
      if (resp.ok) return resp.json();
    } catch {
      // Fallback para raw.githubusercontent.com
    }

    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/main/${caminhoLimpo}?t=${Date.now()}`;
    try {
      const resp = await fetch(rawUrl, {
        cache: "no-store",
        signal: AbortSignal.timeout(TEMPO_REQUISICAO_MS),
      });
      if (resp.ok) return resp.json();
    } catch {
      // Fallback silencioso para o arquivo publicado no GitHub Pages
    }
  }

  const separador = caminho.includes("?") ? "&" : "?";
  const resp = await fetch(`${caminho}${separador}t=${Date.now()}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(TEMPO_REQUISICAO_MS),
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ao carregar ${caminho}`);
  }
  return resp.json();
}

function aplicarPayloadBase(resNoticias, resJogo) {
  let noticiasOk = false;
  if (
    resNoticias.status === "fulfilled" &&
    resNoticias.value &&
    typeof resNoticias.value === "object"
  ) {
    noticiasOk = true;
    const payload = resNoticias.value;
    const listaBruta = Array.isArray(payload.noticias) ? payload.noticias : [];
    const limiteIdadeMs = Date.now() - MAX_IDADE_DIAS * 86400000;
    state.baseNoticias = listaBruta
      .filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          FONTES_PERMITIDAS.includes(item.fonte) &&
          timestampSeguro(item.publicado_em) >= limiteIdadeMs,
      )
      .map((item) => ({ ...item, extracaoTentada: true }))
      .toSorted((a, b) => timestampSeguro(b.publicado_em) - timestampSeguro(a.publicado_em));
    state.baseAtualizadoEm = typeof payload.atualizado_em === "string" ? payload.atualizado_em : "";
  }

  if (resJogo.status === "fulfilled" && resJogo.value && typeof resJogo.value === "object") {
    state.proximoJogo = resJogo.value;
  }

  return noticiasOk;
}

function atualizarEstadoNoticiasMescladas(mescladas, { renderizar = true } = {}) {
  state.noticias = mescladas;
  registrarVistas(mescladas);
  enriquecerMetadadosOcultas();
  state.contagemBruta = atualizarContagemBruta(mescladas);
  state.atualizadoEm = obterTimestampExibicao();
  if (renderizar && dom.viewLeitura.hidden) {
    renderizarTudo();
  } else {
    dom.statusAtualizacao.textContent = state.carregando
      ? "Buscando novidades..."
      : formatarDataAtualizacao(state.atualizadoEm);
  }
}

async function sincronizarFontesAoVivo({ silencioso = false } = {}) {
  if (state.atualizandoAoVivo) return { fontesOk: 0, novas: 0 };

  const token = ++state.liveSyncToken;
  const noticiasAntes = state.noticias.slice();
  const vistasAntes = new Set(state.vistas);
  state.atualizandoAoVivo = true;

  try {
    const { candidatos, fontesOk } = await coletarFontesAoVivo();
    if (token !== state.liveSyncToken) return { fontesOk: 0, novas: 0 };

    if (fontesOk > 0) {
      state.ultimaVerificacaoAoVivoMs = Date.now();
      state.verificadoAoVivoEm = new Date().toISOString();
    }

    if (candidatos.length > 0 || state.liveCache.size > 0) {
      const mescladas = await mesclarComNoticiasAoVivo(state.baseNoticias, candidatos);
      if (token !== state.liveSyncToken) return { fontesOk, novas: 0 };
      const novasLista = obterNovasVisiveis(noticiasAntes, mescladas, vistasAntes);
      const novas = novasLista.length;
      atualizarEstadoNoticiasMescladas(mescladas, { renderizar: true });
      if (!silencioso && noticiasAntes.length > 0 && novas > 0 && dom.viewLeitura.hidden) {
        mostrarToast(formatarMensagemNovasNoticias(novasLista, false));
      }
      return { fontesOk, novas };
    }

    state.atualizadoEm = obterTimestampExibicao();
    dom.statusAtualizacao.textContent = formatarDataAtualizacao(state.atualizadoEm);
    return { fontesOk, novas: 0 };
  } finally {
    if (token === state.liveSyncToken) {
      state.atualizandoAoVivo = false;
    }
  }
}

async function carregarDados({ manual = false, silencioso = false, esperarAoVivo = false } = {}) {
  if (state.carregando && manual) return { noticiasOk: false, fontesOk: 0, novas: 0 };

  const noticiasAntes = state.noticias.slice();
  const vistasAntes = new Set(state.vistas);
  const token = ++state.liveSyncToken;
  state.carregando = true;

  if (manual) {
    dom.btnAtualizar.disabled = true;
    dom.btnAtualizar.dataset.loading = "true";
    dom.statusAtualizacao.textContent = "Buscando novidades...";
  }

  let noticiasOk = false;
  let fontesOk = 0;

  try {
    if (manual || esperarAoVivo) {
      // Ao clicar em "Atualizar" (ou no refresh automático), consulta também o Supabase em paralelo
      const [resNoticias, resJogo, resLive] = await Promise.allSettled([
        fetchJsonSemCache("./data/noticias.json"),
        fetchJsonSemCache("./data/proximo_jogo.json"),
        coletarFontesAoVivo(),
        sincronizarStatusSupabase({ renderizar: false }),
      ]);
      if (token !== state.liveSyncToken) return { noticiasOk: false, fontesOk: 0, novas: 0 };

      noticiasOk = aplicarPayloadBase(
        resNoticias.status === "fulfilled" ? { status: "fulfilled", value: resNoticias.value } : { status: "rejected" },
        resJogo.status === "fulfilled" ? { status: "fulfilled", value: resJogo.value } : { status: "rejected" },
      );

      let candidatos = [];
      if (resLive.status === "fulfilled" && resLive.value) {
        fontesOk = resLive.value.fontesOk || 0;
        candidatos = resLive.value.candidatos || [];
        if (fontesOk > 0) {
          state.ultimaVerificacaoAoVivoMs = Date.now();
          state.verificadoAoVivoEm = new Date().toISOString();
        }
      }

      const mescladas =
        candidatos.length > 0 || state.liveCache.size > 0
          ? await mesclarComNoticiasAoVivo(state.baseNoticias, candidatos)
          : state.baseNoticias;
      if (token !== state.liveSyncToken) return { noticiasOk, fontesOk, novas: 0 };

      state.carregando = false;
      state.jaCarregouUmaVez = true;
      atualizarEstadoNoticiasMescladas(mescladas, { renderizar: true });
    } else {
      // Abertura inicial: exibe o JSON e o cache local imediatamente,
      // e dispara a sincronização com o Supabase + fontes ao vivo em paralelo
      const [resNoticias, resJogo] = await Promise.allSettled([
        fetchJsonSemCache("./data/noticias.json"),
        fetchJsonSemCache("./data/proximo_jogo.json"),
      ]);
      if (token !== state.liveSyncToken) return { noticiasOk: false, fontesOk: 0, novas: 0 };

      noticiasOk = aplicarPayloadBase(resNoticias, resJogo);
      state.carregando = false;
      state.jaCarregouUmaVez = true;
      atualizarEstadoNoticiasMescladas(state.baseNoticias, { renderizar: true });

      // Sincroniza status entre dispositivos sem bloquear a primeira pintura
      sincronizarStatusSupabase({ renderizar: true });
      // Dispara checagem ao vivo sem bloquear a primeira pintura
      sincronizarFontesAoVivo({ silencioso });
      return { noticiasOk, fontesOk: 0, novas: 0 };
    }
  } finally {
    if (token === state.liveSyncToken) {
      state.carregando = false;
    }
    if (manual) {
      dom.btnAtualizar.disabled = false;
      delete dom.btnAtualizar.dataset.loading;
      dom.statusAtualizacao.textContent = formatarDataAtualizacao(state.atualizadoEm);
    }
  }

  const novasLista = obterNovasVisiveis(noticiasAntes, state.noticias, vistasAntes);
  const novas = novasLista.length;
  if (manual && !silencioso) {
    if (noticiasAntes.length > 0 && novas > 0) {
      mostrarToast(formatarMensagemNovasNoticias(novasLista, true));
    } else if (fontesOk > 0) {
      mostrarToast("Tudo em dia");
    } else if (noticiasOk) {
      mostrarToast("Última coleta carregada");
    } else {
      mostrarToast("Não foi possível atualizar agora");
    }
  }

  return { noticiasOk, fontesOk, novas };
}

function aoClicarAtualizar() {
  carregarDados({ manual: true });
}

function verificarAtualizacaoAutomatica() {
  if (document.visibilityState !== "visible") return;
  if (state.carregando || state.atualizandoAoVivo) return;
  if (Date.now() - state.ultimaVerificacaoAoVivoMs < INTERVALO_AUTO_ATUALIZAR_MS) return;
  carregarDados({ manual: false, silencioso: true, esperarAoVivo: true });
}

function atualizarTemposRelativosVisiveis() {
  if (document.visibilityState !== "visible" || !dom.viewLeitura.hidden) return;
  for (const timeEl of dom.listaNoticias.querySelectorAll("time[data-pub-iso]")) {
    const iso = timeEl.dataset.pubIso;
    if (iso) {
      timeEl.textContent = formatarDataHumana(iso);
    }
  }
}

// ---------------------------------------------------------------------------
// Ações de ocultar (lida / descartada) e restaurar
// ---------------------------------------------------------------------------

function ocultarNoticia(item, status, { fecharLeitor = false } = {}) {
  const estadoAnterior = state.ocultas[item.id];
  state.ocultas[item.id] = {
    status,
    timestamp: Date.now(),
    titulo: item.titulo,
    fonte: item.fonte,
    url: item.url,
    publicado_em: item.publicado_em,
    sincronizado: false,
  };
  salvarOcultas();
  enviarStatusSupabase(item.id, status);

  if (fecharLeitor) {
    fecharLeitura();
  }

  renderizarTudo();

  const mensagem = status === "lida" ? "Marcada como lida" : "Notícia descartada";
  mostrarToast(mensagem, {
    labelAcao: "Desfazer",
    onAcao: () => {
      if (estadoAnterior) {
        state.ocultas[item.id] = estadoAnterior;
        salvarOcultas();
        renderizarTudo();
        enviarStatusSupabase(item.id, estadoAnterior.status);
      } else {
        delete state.ocultas[item.id];
        salvarOcultas();
        renderizarTudo();
        removerStatusSupabase(item.id);
      }
    },
  });
}

function restaurarNoticia(id) {
  if (!Object.hasOwn(state.ocultas, id)) return;
  delete state.ocultas[id];
  salvarOcultas();
  renderizarTudo();
  removerStatusSupabase(id);
  mostrarToast("Notícia restaurada");
}

function restaurarTodas() {
  const ids = Object.keys(state.ocultas);
  if (ids.length === 0) return;
  state.ocultas = {};
  salvarOcultas();
  renderizarTudo();
  removerVariosStatusSupabase(ids);
  mostrarToast("Todas as notícias foram restauradas");
}

// ---------------------------------------------------------------------------
// Gesto de swipe horizontal (Pointer Events sem engolir clique nem scroll)
// ---------------------------------------------------------------------------

function conectarSwipe(articleEl, surfaceEl, item) {
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let currentX = 0;
  let eixoTravado = null; // null | "x" | "y"
  let suppressClickUntil = 0;

  const limparTransformacao = () => {
    articleEl.dataset.swiping = "false";
    delete articleEl.dataset.swipeDir;
    surfaceEl.style.setProperty("--swipe-x", "0px");
  };

  surfaceEl.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || pointerId !== null) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    currentX = 0;
    eixoTravado = null;
    articleEl.dataset.swiping = "false";
  });

  surfaceEl.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;

    const dx = event.clientX - startX;
    const dy = event.clientY - startY;

    if (eixoTravado === null) {
      if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        eixoTravado = "x";
        articleEl.dataset.swiping = "true";
        // Captura apenas após confirmar arraste horizontal real
        try {
          surfaceEl.setPointerCapture(pointerId);
        } catch {
          // Alguns navegadores podem ignorar captura opcional
        }
      } else if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        eixoTravado = "y";
        return;
      } else {
        return;
      }
    }

    if (eixoTravado !== "x") return;

    currentX = dx;
    surfaceEl.style.setProperty("--swipe-x", `${dx}px`);
    articleEl.dataset.swipeDir = dx > 0 ? "right" : "left";
  });

  const finalizar = (event) => {
    if (event.pointerId !== pointerId) return;
    const foiHorizontal = eixoTravado === "x";
    const deslocamento = currentX;

    if (foiHorizontal) {
      try {
        surfaceEl.releasePointerCapture(pointerId);
      } catch {
        // Ignora se não capturado
      }
      suppressClickUntil = performance.now() + 320;
    }

    pointerId = null;
    eixoTravado = null;
    currentX = 0;

    if (!foiHorizontal) {
      limparTransformacao();
      return;
    }

    const largura = surfaceEl.getBoundingClientRect().width || 320;
    const limiar = Math.min(110, Math.max(76, largura * 0.28));

    if (deslocamento >= limiar || deslocamento <= -limiar) {
      const status = deslocamento > 0 ? "lida" : "descartada";
      const destinoX = deslocamento > 0 ? largura : -largura;
      articleEl.dataset.swiping = "false";
      articleEl.dataset.removing = "true";
      surfaceEl.style.setProperty("--swipe-x", `${destinoX}px`);

      window.setTimeout(() => {
        ocultarNoticia(item, status);
      }, 170);
    } else {
      limparTransformacao();
    }
  };

  surfaceEl.addEventListener("pointerup", finalizar);
  surfaceEl.addEventListener("pointercancel", finalizar);

  // Suprime apenas o clique fantasma logo após um arraste horizontal confirmado
  surfaceEl.addEventListener(
    "click",
    (event) => {
      if (performance.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true },
  );
}

// ---------------------------------------------------------------------------
// Navegação da tela de leitura interna (preservando filtro e rolagem)
// ---------------------------------------------------------------------------

function pararObservadorLeitura() {
  if (state.leituraAutoTimer) {
    window.clearTimeout(state.leituraAutoTimer);
    state.leituraAutoTimer = null;
  }
  if (state.leituraObserver) {
    state.leituraObserver.disconnect();
    state.leituraObserver = null;
  }
}

function atualizarBotaoLidaLeitor() {
  const item = state.leituraAtual;
  if (!dom.leituraBtnLida) return;
  const jaLida = Boolean(item && Object.hasOwn(state.ocultas, item.id));
  dom.leituraBtnLida.textContent = jaLida ? "✓ Lida · Desmarcar" : "Marcar como lida";
  dom.leituraBtnLida.setAttribute("aria-pressed", String(jaLida));
  dom.leituraBtnLida.classList.toggle("is-read-state", jaLida);
}

function marcarLidaAutomaticamente(item) {
  if (!item || state.leituraAtual?.id !== item.id) return;
  if (state.autoLidaSuprimida || Object.hasOwn(state.ocultas, item.id)) return;

  state.ocultas[item.id] = {
    status: "lida",
    timestamp: Date.now(),
    titulo: item.titulo,
    fonte: item.fonte,
    url: item.url,
    publicado_em: item.publicado_em,
    sincronizado: false,
  };
  salvarOcultas();
  enviarStatusSupabase(item.id, "lida");
  atualizarBotaoLidaLeitor();
  atualizarBadgeApp();

  mostrarToast("Marcada como lida", {
    labelAcao: "Desfazer",
    duracaoMs: TEMPO_TOAST_AUTO_LIDA_MS,
    onAcao: () => {
      state.autoLidaSuprimida = true;
      delete state.ocultas[item.id];
      salvarOcultas();
      removerStatusSupabase(item.id);
      if (state.leituraAtual?.id === item.id) {
        atualizarBotaoLidaLeitor();
      }
      renderizarTudo();
    },
  });
}

function iniciarObservadorLeitura(item) {
  pararObservadorLeitura();
  if (!dom.leituraFimSentinela || typeof IntersectionObserver !== "function") return;

  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;

      if (!entry.isIntersecting) {
        if (state.leituraAutoTimer) {
          window.clearTimeout(state.leituraAutoTimer);
          state.leituraAutoTimer = null;
        }
        return;
      }

      if (
        state.leituraAtual?.id !== item.id ||
        state.autoLidaSuprimida ||
        Object.hasOwn(state.ocultas, item.id) ||
        state.leituraAutoTimer
      ) {
        return;
      }

      const decorrido = performance.now() - state.leituraAbertaEm;
      const houveRolagem = window.scrollY > 40;
      const espera = houveRolagem
        ? Math.max(0, TEMPO_MIN_AUTO_LIDA_ROLADA_MS - decorrido)
        : Math.max(0, TEMPO_MIN_AUTO_LIDA_CURTA_MS - decorrido);

      state.leituraAutoTimer = window.setTimeout(() => {
        state.leituraAutoTimer = null;
        if (document.visibilityState !== "visible") return;
        marcarLidaAutomaticamente(item);
      }, espera);
    },
    { threshold: 0.1 },
  );

  observer.observe(dom.leituraFimSentinela);
  state.leituraObserver = observer;
}

function renderizarParagrafosLeitura(texto) {
  const paragrafos = String(texto || "")
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((conteudo) => {
      const p = document.createElement("p");
      p.textContent = conteudo;
      return p;
    });
  dom.leituraCorpo.replaceChildren(...paragrafos);
}

function renderizarFallbackLeitura(item) {
  const box = document.createElement("div");
  box.className = "reader-fallback";

  const texto = document.createElement("p");
  texto.className = "reader-fallback-text";
  texto.textContent =
    "Esta matéria não pôde ser aberta no modo leitura (conteúdo exclusivo, vídeo ou bloqueio do site).";

  const link = document.createElement("a");
  link.className = "reader-fallback-btn";
  link.href = urlSegura(item.url);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Abrir matéria original ↗";

  box.append(texto, link);
  dom.leituraCorpo.replaceChildren(box);
}

async function abrirLeitura(item) {
  const temTextoCompleto =
    item?.texto_completo === true && typeof item.texto === "string" && item.texto.trim().length > 0;
  if (!item || (!temTextoCompleto && item.extracaoTentada)) return;

  pararObservadorLeitura();
  const loadToken = ++state.leituraLoadToken;
  state.savedScrollY = window.scrollY;
  state.lastFocusedId = item.id;
  state.leituraAtual = item;
  state.leituraAbertaEm = performance.now();
  state.autoLidaSuprimida = false;

  dom.leituraFonte.textContent = item.fonte;
  dom.leituraData.dateTime = item.publicado_em || "";
  dom.leituraData.textContent = formatarDataHumana(item.publicado_em);
  dom.leituraTitulo.textContent = item.titulo;
  dom.leituraLinkOriginal.href = urlSegura(item.url);

  if (temTextoCompleto) {
    if (dom.leituraTempo) {
      dom.leituraTempo.textContent = estimarTempoLeitura(item.texto);
    }
    renderizarParagrafosLeitura(item.texto);
  } else {
    if (dom.leituraTempo) {
      dom.leituraTempo.textContent = "Carregando...";
    }
    const carregando = document.createElement("p");
    carregando.className = "reader-loading";
    carregando.textContent = "Carregando texto da matéria...";
    dom.leituraCorpo.replaceChildren(carregando);
  }

  aplicarTamanhoFonte(state.tamanhoFonteIdx);
  atualizarBotaoLidaLeitor();

  dom.viewLista.hidden = true;
  dom.viewLeitura.hidden = false;

  try {
    window.history.pushState({ view: "leitura", id: item.id }, "", `#noticia-${item.id}`);
  } catch {
    // Em contextos restritos, continua sem alterar histórico
  }

  window.scrollTo({ top: 0, behavior: "instant" });
  dom.leituraTitulo.focus({ preventScroll: true });

  if (temTextoCompleto) {
    window.requestAnimationFrame(() => {
      if (loadToken === state.leituraLoadToken && state.leituraAtual?.id === item.id) {
        iniciarObservadorLeitura(item);
      }
    });
    return;
  }

  // Extração sob demanda para notícias ao vivo fora do lote inicial de pré-carregamento
  const enriquecida = await enriquecerNoticiaAoVivo(item, 8000);
  const urlNorm = normalizarUrl(item.url) || item.url;
  if (enriquecida?.texto_completo === true && enriquecida.texto) {
    item.texto_completo = true;
    item.texto = enriquecida.texto;
    item.extracaoTentada = true;
    if (urlNorm) state.liveCache.set(urlNorm, item);
  } else if (enriquecida?.extracaoTentada) {
    item.extracaoTentada = true;
    if (urlNorm) state.liveCache.set(urlNorm, item);
  }

  if (loadToken !== state.leituraLoadToken || state.leituraAtual?.id !== item.id) {
    return;
  }

  if (item.texto_completo === true && item.texto) {
    if (dom.leituraTempo) {
      dom.leituraTempo.textContent = estimarTempoLeitura(item.texto);
    }
    renderizarParagrafosLeitura(item.texto);
    state.leituraAbertaEm = performance.now();
    window.requestAnimationFrame(() => {
      if (loadToken === state.leituraLoadToken && state.leituraAtual?.id === item.id) {
        iniciarObservadorLeitura(item);
      }
    });
  } else {
    if (dom.leituraTempo) {
      dom.leituraTempo.textContent = "Abre no site";
    }
    renderizarFallbackLeitura(item);
  }
}

function fecharLeitura({ fromPopstate = false } = {}) {
  if (dom.viewLeitura.hidden) return;

  state.leituraLoadToken += 1;
  pararObservadorLeitura();

  const lastId = state.lastFocusedId;
  const targetY = state.savedScrollY;

  state.leituraAtual = null;
  state.autoLidaSuprimida = false;
  dom.viewLeitura.hidden = true;
  dom.viewLista.hidden = false;

  if (!fromPopstate && window.location.hash.startsWith("#noticia-")) {
    try {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    } catch {
      // Silencioso
    }
  }

  // Atualiza a lista (contadores, seção Lidas / Descartadas) antes de restaurar a rolagem
  renderizarTudo();

  // Restaura posição exata de rolagem (inclusive após repintura no Safari iOS)
  window.scrollTo({ top: targetY, behavior: "instant" });
  window.requestAnimationFrame(() => {
    window.scrollTo({ top: targetY, behavior: "instant" });
    if (lastId) {
      const btn = dom.listaNoticias.querySelector(`[data-headline-id="${CSS.escape(lastId)}"]`);
      if (btn instanceof HTMLElement) {
        btn.focus({ preventScroll: true });
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Renderização
// ---------------------------------------------------------------------------

function renderizarProximoJogo() {
  const jogo = state.proximoJogo;
  if (!jogo || typeof jogo !== "object") {
    dom.proximoJogo.hidden = true;
    return;
  }

  const adversario = String(jogo.adversario || "").trim();
  const competicao = String(jogo.competicao || "").trim();
  const data = String(jogo.data || "").trim();
  const hora = String(jogo.hora || "").trim();
  const estadio = String(jogo.estadio || "").trim();
  const mando = String(jogo.mando || "casa").toLowerCase();

  if (!adversario && !competicao && !data) {
    dom.proximoJogo.hidden = true;
    return;
  }

  dom.proximoJogo.hidden = false;
  if (!adversario) {
    dom.jogoConfronto.textContent = "Botafogo — adversário a definir";
  } else if (mando === "fora") {
    dom.jogoConfronto.textContent = `${adversario} × Botafogo`;
  } else {
    dom.jogoConfronto.textContent = `Botafogo × ${adversario}`;
  }

  const detalhes = [];
  if (competicao) detalhes.push(competicao);
  if (data && hora) {
    detalhes.push(`${data} às ${hora}`);
  } else if (data) {
    detalhes.push(data);
  }
  if (estadio) detalhes.push(estadio);

  dom.jogoMeta.textContent = detalhes.join(" · ");
}

function criarItemNoticia(item) {
  const li = document.createElement("li");
  li.className = "news-item";
  li.dataset.swiping = "false";

  // Fundo revelado durante o swipe horizontal
  const swipeBg = document.createElement("div");
  swipeBg.className = "swipe-actions-bg";
  swipeBg.setAttribute("aria-hidden", "true");

  const cueRead = document.createElement("span");
  cueRead.className = "swipe-cue swipe-cue-read";
  cueRead.textContent = "✓ Lida";

  const cueDiscard = document.createElement("span");
  cueDiscard.className = "swipe-cue swipe-cue-discard";
  cueDiscard.textContent = "Descartar ✕";

  swipeBg.append(cueRead, cueDiscard);

  // Superfície principal do card
  const surface = document.createElement("div");
  surface.className = "news-card-surface";

  // Regra de CLIQUE ÚNICO: leitor interno (ou extração sob demanda se ainda não verificada)
  const temTextoCompleto = item.texto_completo === true && typeof item.texto === "string" && item.texto.trim().length > 0;
  const podeTentarLeitor = temTextoCompleto || (!item.extracaoTentada && FONTES_PERMITIDAS.includes(item.fonte));
  let mancheteEl;
  if (podeTentarLeitor) {
    mancheteEl = document.createElement("button");
    mancheteEl.type = "button";
    mancheteEl.className = "news-headline-btn";
    mancheteEl.dataset.headlineId = item.id;
    mancheteEl.textContent = item.titulo;
    mancheteEl.addEventListener("click", () => abrirLeitura(item));
  } else {
    mancheteEl = document.createElement("a");
    mancheteEl.className = "news-headline-link";
    mancheteEl.dataset.headlineId = item.id;
    mancheteEl.href = urlSegura(item.url);
    mancheteEl.target = "_blank";
    mancheteEl.rel = "noopener noreferrer";
    mancheteEl.textContent = item.titulo;
  }

  // Metadados enxutos: fonte (+ indicador ↗ apenas quando confirmada externa) e horário
  const meta = document.createElement("p");
  meta.className = "news-meta";

  const fonteSpan = document.createElement("span");
  fonteSpan.className = "news-source";
  fonteSpan.textContent = item.fonte;
  if (!podeTentarLeitor) {
    const ext = document.createElement("span");
    ext.className = "ext-indicator";
    ext.textContent = "↗";
    ext.setAttribute("aria-label", "abre no navegador");
    fonteSpan.append(ext);
  }

  const sep = document.createElement("span");
  sep.setAttribute("aria-hidden", "true");
  sep.textContent = "·";

  const timeEl = document.createElement("time");
  timeEl.dateTime = item.publicado_em || "";
  timeEl.dataset.pubIso = item.publicado_em || "";
  timeEl.title = formatarData(item.publicado_em);
  timeEl.textContent = formatarDataHumana(item.publicado_em);

  meta.append(fonteSpan, sep, timeEl);

  // Micro-ações discretas com ícones SVG monocromáticos e rótulos acessíveis
  const actionsRow = document.createElement("div");
  actionsRow.className = "news-actions";

  const groupLinks = document.createElement("div");
  groupLinks.className = "news-actions-group";

  const openOriginal = document.createElement("a");
  openOriginal.className = "micro-action";
  openOriginal.href = urlSegura(item.url);
  openOriginal.target = "_blank";
  openOriginal.rel = "noopener noreferrer";
  openOriginal.setAttribute("aria-label", `Abrir no navegador: ${item.titulo}`);
  const openLabel = document.createElement("span");
  openLabel.textContent = "Abrir";
  openOriginal.append(criarIconeSvg("external"), openLabel);

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "micro-action";
  copyBtn.setAttribute("aria-label", `Copiar endereço: ${item.titulo}`);
  const copyLabel = document.createElement("span");
  copyLabel.textContent = "Copiar";
  copyBtn.append(criarIconeSvg("copy"), copyLabel);
  copyBtn.addEventListener("click", () => copiarEndereco(item.url));

  groupLinks.append(openOriginal, copyBtn);

  const groupStatus = document.createElement("div");
  groupStatus.className = "news-actions-group";

  const readBtn = document.createElement("button");
  readBtn.type = "button";
  readBtn.className = "micro-action";
  readBtn.setAttribute("aria-label", `Marcar como lida: ${item.titulo}`);
  const readLabel = document.createElement("span");
  readLabel.textContent = "Lida";
  readBtn.append(criarIconeSvg("check"), readLabel);
  readBtn.addEventListener("click", () => ocultarNoticia(item, "lida"));

  const discardBtn = document.createElement("button");
  discardBtn.type = "button";
  discardBtn.className = "micro-action";
  discardBtn.setAttribute("aria-label", `Descartar: ${item.titulo}`);
  const discardLabel = document.createElement("span");
  discardLabel.textContent = "Descartar";
  discardBtn.append(criarIconeSvg("x"), discardLabel);
  discardBtn.addEventListener("click", () => ocultarNoticia(item, "descartada"));

  groupStatus.append(readBtn, discardBtn);
  actionsRow.append(groupLinks, groupStatus);

  surface.append(mancheteEl, meta, actionsRow);
  li.append(swipeBg, surface);

  conectarSwipe(li, surface, item);
  return li;
}

function renderizarFiltros(ativas) {
  const contagemAtiva = Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, 0]));
  for (const item of ativas) {
    contagemAtiva[item.fonte] += 1;
  }

  for (const btn of dom.filterButtons) {
    const fonte = btn.dataset.fonte;
    btn.setAttribute("aria-pressed", String(fonte === state.filtroAtivo));
    const countEl = btn.querySelector(".filter-count");
    if (countEl) {
      countEl.textContent = String(fonte === "Todas" ? ativas.length : contagemAtiva[fonte]);
    }
  }
}

function renderizarLista(ativas) {
  const visiveis =
    state.filtroAtivo === "Todas"
      ? ativas
      : ativas.filter((item) => item.fonte === state.filtroAtivo);

  if (visiveis.length === 0) {
    dom.listaNoticias.replaceChildren();
    dom.estadoVazio.hidden = false;

    const urlActions = detectarUrlActionsGithub();
    if (urlActions && state.noticias.length === 0) {
      dom.linkActionsGithub.href = urlActions;
      dom.linkActionsGithub.hidden = false;
    } else {
      dom.linkActionsGithub.hidden = true;
    }

    if (state.noticias.length === 0) {
      dom.estadoVazioTexto.textContent = "Nenhuma notícia disponível ainda.";
      dom.estadoVazioDetalhe.textContent =
        "Toque em Atualizar ou execute o workflow no GitHub Actions para fazer a primeira coleta.";
    } else if (state.filtroAtivo !== "Todas" && state.contagemBruta[state.filtroAtivo] === 0) {
      dom.estadoVazioTexto.textContent = `Sem notícias de ${state.filtroAtivo} nesta coleta.`;
      dom.estadoVazioDetalhe.textContent = "Esta fonte retornou 0 notícias após a última atualização.";
    } else {
      dom.estadoVazioTexto.textContent = "Tudo em dia por aqui.";
      dom.estadoVazioDetalhe.textContent =
        "Todas as notícias deste filtro já foram marcadas como lidas ou descartadas. Você pode restaurá-las no rodapé.";
    }
    return;
  }

  dom.estadoVazio.hidden = true;

  // Insere divisores cronológicos discretos (Hoje / Ontem / Data) sem agrupar temas
  const nos = [];
  let ultimoDia = "";
  for (const item of visiveis) {
    const ms = timestampSeguro(item.publicado_em);
    const chaveDia = ms ? obterChaveDia(ms) : "";
    if (chaveDia && chaveDia !== ultimoDia) {
      ultimoDia = chaveDia;
      const divider = document.createElement("li");
      divider.className = "day-divider";
      divider.setAttribute("aria-hidden", "true");
      divider.textContent = obterRotuloDia(item.publicado_em);
      nos.push(divider);
    }
    nos.push(criarItemNoticia(item));
  }

  dom.listaNoticias.replaceChildren(...nos);
}

function renderizarArquivadas() {
  const limiteMs = Date.now() - MAX_IDADE_DIAS * 86400000;
  const entradas = Object.entries(state.ocultas)
    .filter(([, meta]) => !ocultaExpirada(meta, limiteMs))
    .toSorted((a, b) => (b[1]?.timestamp || 0) - (a[1]?.timestamp || 0));

  dom.contadorArquivadas.textContent = String(entradas.length);
  dom.archiveToolbar.hidden = entradas.length < 2;
  dom.arquivadasVazio.hidden = entradas.length > 0;

  if (entradas.length === 0) {
    dom.listaArquivadas.replaceChildren();
    return;
  }

  const itens = entradas.map(([id, meta]) => {
    const li = document.createElement("li");
    li.className = "archive-item";

    const info = document.createElement("div");
    info.className = "archive-item-info";

    const title = document.createElement("p");
    title.className = "archive-item-title";
    title.textContent = meta?.titulo || "Notícia arquivada";

    const details = document.createElement("p");
    details.className = "archive-item-meta";
    const statusLabel = meta?.status === "descartada" ? "Descartada" : "Lida";
    const partes = [statusLabel];
    if (meta?.fonte) partes.push(meta.fonte);
    if (meta?.publicado_em) partes.push(formatarData(meta.publicado_em));
    details.textContent = partes.join(" · ");

    info.append(title, details);

    const restoreBtn = document.createElement("button");
    restoreBtn.type = "button";
    restoreBtn.className = "restore-btn";
    restoreBtn.textContent = "Restaurar";
    restoreBtn.setAttribute("aria-label", `Restaurar: ${meta?.titulo || "notícia"}`);
    restoreBtn.addEventListener("click", () => restaurarNoticia(id));

    li.append(info, restoreBtn);
    return li;
  });

  dom.listaArquivadas.replaceChildren(...itens);
}

function renderizarTudo() {
  dom.statusAtualizacao.textContent = state.carregando
    ? "Buscando novidades..."
    : formatarDataAtualizacao(state.atualizadoEm);
  renderizarProximoJogo();

  const ativas = state.noticias.filter((item) => !Object.hasOwn(state.ocultas, item.id));
  renderizarFiltros(ativas);
  renderizarLista(ativas);
  renderizarArquivadas();
  atualizarBadgeApp(ativas.length);
}

// ---------------------------------------------------------------------------
// Eventos e inicialização
// ---------------------------------------------------------------------------

dom.btnNotificacoes?.addEventListener("click", aoClicarNotificacoes);
dom.btnTema.addEventListener("click", alternarTema);
dom.btnAtualizar.addEventListener("click", aoClicarAtualizar);
dom.btnTentarNovamente.addEventListener("click", aoClicarAtualizar);
dom.btnRestaurarTodas.addEventListener("click", restaurarTodas);

dom.btnFonteMenor?.addEventListener("click", () => {
  aplicarTamanhoFonte(state.tamanhoFonteIdx - 1);
});

dom.btnFonteMaior?.addEventListener("click", () => {
  aplicarTamanhoFonte(state.tamanhoFonteIdx + 1);
});

for (const btn of dom.filterButtons) {
  btn.addEventListener("click", () => {
    const fonte = btn.dataset.fonte;
    if (!fonte || fonte === state.filtroAtivo) return;
    state.filtroAtivo = fonte;
    renderizarTudo();
  });
}

dom.btnVoltar.addEventListener("click", () => fecharLeitura());
dom.btnVoltarRodape.addEventListener("click", () => fecharLeitura());

dom.leituraBtnCopiar.addEventListener("click", () => {
  if (state.leituraAtual) copiarEndereco(state.leituraAtual.url);
});

dom.leituraBtnLida.addEventListener("click", () => {
  const item = state.leituraAtual;
  if (!item) return;

  if (Object.hasOwn(state.ocultas, item.id)) {
    state.autoLidaSuprimida = true;
    delete state.ocultas[item.id];
    salvarOcultas();
    removerStatusSupabase(item.id);
    atualizarBotaoLidaLeitor();
    renderizarTudo();
    mostrarToast("Desmarcada como lida");
    return;
  }

  ocultarNoticia(item, "lida", { fecharLeitor: true });
});

dom.leituraBtnDescartar.addEventListener("click", () => {
  if (state.leituraAtual) {
    ocultarNoticia(state.leituraAtual, "descartada", { fecharLeitor: true });
  }
});

window.addEventListener("popstate", () => {
  if (!dom.viewLeitura.hidden) {
    fecharLeitura({ fromPopstate: true });
  }
});

// Atalhos de teclado no modo leitura: Alt + ← ou Alt + < para voltar à lista
window.addEventListener("keydown", (event) => {
  if (dom.viewLeitura.hidden) return;
  if (!event.altKey || event.ctrlKey || event.metaKey) return;

  const alvo = event.target;
  if (
    alvo instanceof HTMLElement &&
    (alvo.isContentEditable ||
      alvo.tagName === "INPUT" ||
      alvo.tagName === "TEXTAREA" ||
      alvo.tagName === "SELECT")
  ) {
    return;
  }

  const ehAltSetaEsquerda = !event.shiftKey && event.key === "ArrowLeft";
  const ehAltMenorQue = event.key === "<" || event.code === "Comma";

  if (ehAltSetaEsquerda || ehAltMenorQue) {
    event.preventDefault();
    fecharLeitura();
  }
});

window.addEventListener("storage", (event) => {
  if (event.key === STORAGE_TEMA) {
    aplicarMetaTema(event.newValue);
  } else if (event.key === STORAGE_OCULTAS) {
    state.ocultas = carregarOcultas();
    atualizarBotaoLidaLeitor();
    renderizarTudo();
  } else if (event.key === STORAGE_FONTE) {
    aplicarTamanhoFonte(carregarTamanhoFonte());
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    verificarAtualizacaoAutomatica();
    ressincronizarPushSubscription();
  }
});

window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    verificarAtualizacaoAutomatica();
  }
});

window.setInterval(() => {
  atualizarTemposRelativosVisiveis();
  if (
    document.visibilityState === "visible" &&
    dom.viewLeitura.hidden &&
    Date.now() - state.ultimaVerificacaoAoVivoMs >= INTERVALO_REFRESH_ABERTO_MS
  ) {
    verificarAtualizacaoAutomatica();
  }
}, 60 * 1000);

if ("serviceWorker" in navigator) {
  const { protocol, hostname } = window.location;
  if (protocol === "https:" || hostname === "localhost" || hostname === "127.0.0.1") {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let recarregandoPorSw = false;

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || recarregandoPorSw) return;
      recarregandoPorSw = true;
      window.location.reload();
    });

    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "PUSH_OPENED") {
        carregarDados({ manual: false, silencioso: true, esperarAoVivo: true });
      }
    });

    // Registra imediatamente (sem esperar window.load) para ter registration
    // pronta antes do toque no botão de avisos no Safari/iOS.
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((reg) => {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            reg.update().catch(() => {});
          }
        });
        return navigator.serviceWorker.ready;
      })
      .then(async (readyReg) => {
        state.swRegistration = readyReg;
        if (readyReg?.pushManager) {
          state.pushSubscription = await readyReg.pushManager.getSubscription().catch(() => null);
        }
        atualizarBotaoNotificacoes();
        if ("Notification" in window && Notification.permission === "granted") {
          ressincronizarPushSubscription({ forcar: true });
        }
      })
      .catch(() => {
        // Falha silenciosa não impede o uso da aplicação
      });
  }
}

atualizarBotaoNotificacoes();
aplicarTamanhoFonte(state.tamanhoFonteIdx);
carregarDados({ silencioso: true });
