/* Central do Botafogo — lógica client-side sem dependências externas.
 * - Ordem estritamente cronológica (mais nova para a mais antiga).
 * - Regra de clique único: texto_completo abre leitor interno; caso contrário, link direto.
 * - Swipe horizontal (direita = lida, esquerda = descartar) sem bloquear toques nem scroll vertical.
 * - Estado de lidas/descartadas salvo no localStorage com desfazer e restauração no rodapé.
 */

const FONTES_PERMITIDAS = ["ge", "O Globo", "FogãoNET", "ESPN", "Lance!"];
const STORAGE_OCULTAS = "central_botafogo_ocultas_v1";
const STORAGE_GH_TOKEN = "central_botafogo_gh_token_v1";
const STORAGE_TEMA = "color-scheme";
const WORKFLOW_FILE = "atualizar.yml";
const LIMITE_OCULTAS = 500;
const TEMPO_TOAST_MS = 6000;
const TEMPO_REQUISICAO_MS = 12000;
const POLL_INTERVAL_MS = 5000;
const POLL_MAX_TENTATIVAS = 30;

const SUPORTA_POPOVER = Object.hasOwn(HTMLElement.prototype, "popover");

const formatadorDataHora = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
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
  noticias: [],
  atualizadoEm: "",
  contagemBruta: Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, 0])),
  proximoJogo: null,
  filtroAtivo: "Todas",
  ocultas: carregarOcultas(),
  ghToken: carregarGhToken(),
  savedScrollY: 0,
  lastFocusedId: null,
  leituraAtual: null,
  carregando: false,
  coletandoGithub: false,
  jaCarregouUmaVez: false,
  toastAtivo: null,
  toastTimer: null,
  toastPausado: false,
  focoAntesToast: null,
};

// Referências DOM
const dom = {
  statusAtualizacao: document.getElementById("status-atualizacao"),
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
  statusTokenGh: document.getElementById("status-token-gh"),
  formGhToken: document.getElementById("form-gh-token"),
  inputGhToken: document.getElementById("input-gh-token"),
  btnRemoverToken: document.getElementById("btn-remover-token"),
  viewLeitura: document.getElementById("view-leitura"),
  btnVoltar: document.getElementById("btn-voltar"),
  btnVoltarRodape: document.getElementById("btn-voltar-rodape"),
  leituraFonte: document.getElementById("leitura-fonte"),
  leituraData: document.getElementById("leitura-data"),
  leituraTitulo: document.getElementById("leitura-titulo"),
  leituraCorpo: document.getElementById("leitura-corpo"),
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

function formatarData(iso) {
  const ms = timestampSeguro(iso);
  if (!ms) return "Data indisponível";
  return formatadorDataHora.format(new Date(ms));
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

function carregarGhToken() {
  try {
    return (localStorage.getItem(STORAGE_GH_TOKEN) || "").trim();
  } catch {
    return "";
  }
}

function salvarGhToken(token) {
  state.ghToken = token.trim();
  try {
    if (state.ghToken) {
      localStorage.setItem(STORAGE_GH_TOKEN, state.ghToken);
    } else {
      localStorage.removeItem(STORAGE_GH_TOKEN);
    }
  } catch {
    // Mantém em memória caso o armazenamento local esteja bloqueado
  }
  atualizarUiToken();
}

function atualizarUiToken() {
  const ativo = Boolean(state.ghToken);
  if (dom.statusTokenGh) {
    dom.statusTokenGh.textContent = ativo ? "Ativa" : "Opcional";
  }
  if (dom.btnRemoverToken) {
    dom.btnRemoverToken.hidden = !ativo;
  }
}

function carregarOcultas() {
  try {
    const bruto = localStorage.getItem(STORAGE_OCULTAS);
    if (!bruto) return {};
    const parsed = JSON.parse(bruto);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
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
  }, TEMPO_TOAST_MS);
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

function mostrarToast(mensagem, { labelAcao, onAcao } = {}) {
  fecharToast(false);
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
// Carregamento de dados (data/noticias.json e data/proximo_jogo.json)
// ---------------------------------------------------------------------------

async function fetchJsonSemCache(caminho, { commitSha = null } = {}) {
  const caminhoLimpo = caminho.replace(/^\.\//, "");
  const repoInfo = detectarRepoGithub();

  if (repoInfo) {
    const { owner, repo } = repoInfo;
    if (commitSha) {
      const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(commitSha)}/${caminhoLimpo}`;
      try {
        const resp = await fetch(rawUrl, {
          cache: "no-store",
          signal: AbortSignal.timeout(TEMPO_REQUISICAO_MS),
        });
        if (resp.ok) return resp.json();
      } catch {
        // Fallback para API ou arquivo local do Pages
      }
    }

    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${caminhoLimpo}?ref=main`;
    const headers = {
      Accept: "application/vnd.github.raw+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (state.ghToken) {
      headers.Authorization = `Bearer ${state.ghToken}`;
    }

    try {
      const resp = await fetch(apiUrl, {
        headers,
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

async function carregarDados({ manual = false, tentativa = 1, commitSha = null, silencioso = false } = {}) {
  if (state.carregando && manual) return { noticiasOk: false, novas: 0 };

  state.carregando = true;
  if (!state.coletandoGithub) {
    dom.btnAtualizar.disabled = true;
    dom.btnAtualizar.dataset.loading = "true";
  }

  const idsAnteriores = new Set(state.noticias.map((n) => n.id));
  let noticiasOk = false;

  const [resNoticias, resJogo] = await Promise.allSettled([
    fetchJsonSemCache("./data/noticias.json", { commitSha }),
    fetchJsonSemCache("./data/proximo_jogo.json", { commitSha }),
  ]);

  if (resNoticias.status === "fulfilled" && resNoticias.value && typeof resNoticias.value === "object") {
    noticiasOk = true;
    const payload = resNoticias.value;
    const listaBruta = Array.isArray(payload.noticias) ? payload.noticias : [];

    // Garante estritamente as 5 fontes permitidas e ordenação cronológica decrescente
    const listaValida = listaBruta
      .filter((item) => item && typeof item.id === "string" && FONTES_PERMITIDAS.includes(item.fonte))
      .toSorted((a, b) => timestampSeguro(b.publicado_em) - timestampSeguro(a.publicado_em));

    state.noticias = listaValida;
    state.atualizadoEm = typeof payload.atualizado_em === "string" ? payload.atualizado_em : "";

    const contagem = Object.fromEntries(FONTES_PERMITIDAS.map((f) => [f, 0]));
    for (const item of listaValida) {
      contagem[item.fonte] += 1;
    }
    state.contagemBruta = contagem;
  }

  if (resJogo.status === "fulfilled" && resJogo.value && typeof resJogo.value === "object") {
    state.proximoJogo = resJogo.value;
  }

  state.carregando = false;
  if (!state.coletandoGithub) {
    dom.btnAtualizar.disabled = false;
    delete dom.btnAtualizar.dataset.loading;
  }

  // Se abrir com lista vazia pela primeira vez, faz uma segunda tentativa limpa
  if (!manual && !silencioso && tentativa === 1 && noticiasOk && state.noticias.length === 0 && !state.jaCarregouUmaVez) {
    state.jaCarregouUmaVez = true;
    renderizarTudo();
    return carregarDados({ manual: false, tentativa: 2 });
  }

  state.jaCarregouUmaVez = true;
  renderizarTudo();

  const novas = state.noticias.filter((n) => !idsAnteriores.has(n.id)).length;
  if (manual && !silencioso) {
    if (!noticiasOk) {
      mostrarToast("Não foi possível atualizar agora");
    } else if (idsAnteriores.size > 0 && novas > 0) {
      mostrarToast(novas === 1 ? "1 nova notícia carregada" : `${novas} novas notícias carregadas`);
    } else {
      mostrarToast("Lista atualizada");
    }
  }

  return { noticiasOk, novas };
}

function esperar(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function dispararColetaGithub() {
  const repoInfo = detectarRepoGithub();
  if (!repoInfo || !state.ghToken) {
    await carregarDados({ manual: true });
    return;
  }
  if (state.coletandoGithub) return;

  const { owner, repo } = repoInfo;
  const idsAntes = new Set(state.noticias.map((n) => n.id));
  const headersApi = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${state.ghToken}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
  const baseRepo = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  state.coletandoGithub = true;
  dom.btnAtualizar.disabled = true;
  dom.btnAtualizar.dataset.loading = "true";

  try {
    // 1. Garante que já exibimos o que houver de mais novo antes do disparo
    await carregarDados({ manual: false, silencioso: true });
    dom.statusAtualizacao.textContent = "Coletando no GitHub...";

    const inicioMs = Date.now() - 15000;
    const respDispatch = await fetch(
      `${baseRepo}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      {
        method: "POST",
        headers: headersApi,
        body: JSON.stringify({ ref: "main" }),
        signal: AbortSignal.timeout(TEMPO_REQUISICAO_MS),
      },
    );

    if (respDispatch.status === 401 || respDispatch.status === 403 || respDispatch.status === 404) {
      mostrarToast("Token sem permissão. Confira Actions: Read and write em Coleta pelo GitHub.");
      return;
    }
    if (!respDispatch.ok) {
      mostrarToast(`Não foi possível iniciar a coleta (HTTP ${respDispatch.status})`);
      return;
    }

    mostrarToast("Coleta iniciada no GitHub (~40s)");

    // 2. Acompanha a execução recém-disparada até concluir
    let concluida = null;
    for (let i = 0; i < POLL_MAX_TENTATIVAS; i += 1) {
      await esperar(POLL_INTERVAL_MS);
      dom.statusAtualizacao.textContent = "Coletando no GitHub...";

      try {
        const respRuns = await fetch(
          `${baseRepo}/actions/workflows/${WORKFLOW_FILE}/runs?event=workflow_dispatch&per_page=3`,
          {
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${state.ghToken}`,
              "X-GitHub-Api-Version": "2022-11-28",
            },
            cache: "no-store",
            signal: AbortSignal.timeout(TEMPO_REQUISICAO_MS),
          },
        );
        if (!respRuns.ok) continue;

        const dataRuns = await respRuns.json();
        const runs = Array.isArray(dataRuns.workflow_runs) ? dataRuns.workflow_runs : [];
        const recente = runs.find((run) => Date.parse(run.created_at || "") >= inicioMs);
        if (recente && recente.status === "completed") {
          concluida = recente;
          break;
        }
      } catch {
        // Ignora falha transitória de rede durante o polling
      }
    }

    if (!concluida) {
      await carregarDados({ manual: false, silencioso: true });
      mostrarToast("Coleta ainda em andamento. Toque em Atualizar em instantes.");
      return;
    }

    if (concluida.conclusion !== "success") {
      mostrarToast("A coleta no GitHub falhou. Verifique a aba Actions.");
      return;
    }

    // 3. Busca o SHA mais recente da branch main para evitar qualquer cache de CDN
    let commitSha = null;
    try {
      const respCommit = await fetch(`${baseRepo}/commits/main`, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${state.ghToken}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(TEMPO_REQUISICAO_MS),
      });
      if (respCommit.ok) {
        const commitData = await respCommit.json();
        if (typeof commitData.sha === "string") commitSha = commitData.sha;
      }
    } catch {
      // Sem SHA, carregarDados cai automaticamente na API raw/fallback
    }

    await carregarDados({ manual: false, commitSha, silencioso: true });
    const novasTotal = state.noticias.filter((n) => !idsAntes.has(n.id)).length;
    if (idsAntes.size > 0 && novasTotal > 0) {
      mostrarToast(novasTotal === 1 ? "Coleta concluída — 1 nova notícia" : `Coleta concluída — ${novasTotal} novas notícias`);
    } else {
      mostrarToast("Coleta concluída — tudo em dia");
    }
  } catch {
    mostrarToast("Não foi possível disparar a coleta no GitHub");
  } finally {
    state.coletandoGithub = false;
    dom.btnAtualizar.disabled = false;
    delete dom.btnAtualizar.dataset.loading;
    dom.statusAtualizacao.textContent = formatarDataAtualizacao(state.atualizadoEm);
  }
}

function aoClicarAtualizar() {
  if (detectarRepoGithub() && state.ghToken) {
    dispararColetaGithub();
  } else {
    carregarDados({ manual: true });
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
  };
  salvarOcultas();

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
      } else {
        delete state.ocultas[item.id];
      }
      salvarOcultas();
      renderizarTudo();
    },
  });
}

function restaurarNoticia(id) {
  if (!Object.hasOwn(state.ocultas, id)) return;
  delete state.ocultas[id];
  salvarOcultas();
  renderizarTudo();
  mostrarToast("Notícia restaurada");
}

function restaurarTodas() {
  if (Object.keys(state.ocultas).length === 0) return;
  state.ocultas = {};
  salvarOcultas();
  renderizarTudo();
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

function abrirLeitura(item) {
  if (!item || !item.texto_completo || !item.texto) return;

  state.savedScrollY = window.scrollY;
  state.lastFocusedId = item.id;
  state.leituraAtual = item;

  dom.leituraFonte.textContent = item.fonte;
  dom.leituraData.dateTime = item.publicado_em || "";
  dom.leituraData.textContent = formatarData(item.publicado_em);
  dom.leituraTitulo.textContent = item.titulo;
  dom.leituraLinkOriginal.href = urlSegura(item.url);

  const paragrafos = String(item.texto)
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((texto) => {
      const p = document.createElement("p");
      p.textContent = texto;
      return p;
    });

  dom.leituraCorpo.replaceChildren(...paragrafos);

  dom.viewLista.hidden = true;
  dom.viewLeitura.hidden = false;

  try {
    window.history.pushState({ view: "leitura", id: item.id }, "", `#noticia-${item.id}`);
  } catch {
    // Em contextos restritos, continua sem alterar histórico
  }

  window.scrollTo({ top: 0, behavior: "instant" });
  dom.leituraTitulo.focus({ preventScroll: true });
}

function fecharLeitura({ fromPopstate = false } = {}) {
  if (dom.viewLeitura.hidden) return;

  const lastId = state.lastFocusedId;
  const targetY = state.savedScrollY;

  state.leituraAtual = null;
  dom.viewLeitura.hidden = true;
  dom.viewLista.hidden = false;

  if (!fromPopstate && window.location.hash.startsWith("#noticia-")) {
    try {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    } catch {
      // Silencioso
    }
  }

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

  if (!adversario && !competicao && !data) {
    dom.proximoJogo.hidden = true;
    return;
  }

  dom.proximoJogo.hidden = false;
  dom.jogoConfronto.textContent = adversario
    ? `Botafogo × ${adversario}`
    : "Botafogo — adversário a definir";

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

  // Regra de CLIQUE ÚNICO (sem tela intermediária)
  const temTextoCompleto = item.texto_completo === true && typeof item.texto === "string" && item.texto.trim().length > 0;
  let mancheteEl;
  if (temTextoCompleto) {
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

  // Metadados enxutos: fonte (+ indicador ↗ quando externa) e data/hora
  const meta = document.createElement("p");
  meta.className = "news-meta";

  const fonteSpan = document.createElement("span");
  fonteSpan.className = "news-source";
  fonteSpan.textContent = item.fonte;
  if (!temTextoCompleto) {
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
  timeEl.textContent = formatarData(item.publicado_em);

  meta.append(fonteSpan, sep, timeEl);

  // Ações discretas e acessíveis
  const actionsRow = document.createElement("div");
  actionsRow.className = "news-actions";

  const groupLinks = document.createElement("div");
  groupLinks.className = "news-actions-group";

  const openOriginal = document.createElement("a");
  openOriginal.className = "micro-action";
  openOriginal.href = urlSegura(item.url);
  openOriginal.target = "_blank";
  openOriginal.rel = "noopener noreferrer";
  openOriginal.textContent = "Abrir no navegador";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "micro-action";
  copyBtn.textContent = "Copiar endereço";
  copyBtn.addEventListener("click", () => copiarEndereco(item.url));

  groupLinks.append(openOriginal, copyBtn);

  const groupStatus = document.createElement("div");
  groupStatus.className = "news-actions-group";

  const readBtn = document.createElement("button");
  readBtn.type = "button";
  readBtn.className = "micro-action";
  readBtn.setAttribute("aria-label", `Marcar como lida: ${item.titulo}`);
  readBtn.textContent = "Lida";
  readBtn.addEventListener("click", () => ocultarNoticia(item, "lida"));

  const discardBtn = document.createElement("button");
  discardBtn.type = "button";
  discardBtn.className = "micro-action";
  discardBtn.setAttribute("aria-label", `Descartar: ${item.titulo}`);
  discardBtn.textContent = "Descartar";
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
  dom.listaNoticias.replaceChildren(...visiveis.map(criarItemNoticia));
}

function renderizarArquivadas() {
  const entradas = Object.entries(state.ocultas).toSorted(
    (a, b) => (b[1]?.timestamp || 0) - (a[1]?.timestamp || 0),
  );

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
  dom.statusAtualizacao.textContent = state.coletandoGithub
    ? "Coletando no GitHub..."
    : formatarDataAtualizacao(state.atualizadoEm);
  renderizarProximoJogo();

  const ativas = state.noticias.filter((item) => !Object.hasOwn(state.ocultas, item.id));
  renderizarFiltros(ativas);
  renderizarLista(ativas);
  renderizarArquivadas();
}

// ---------------------------------------------------------------------------
// Eventos e inicialização
// ---------------------------------------------------------------------------

dom.btnTema.addEventListener("click", alternarTema);
dom.btnAtualizar.addEventListener("click", aoClicarAtualizar);
dom.btnTentarNovamente.addEventListener("click", aoClicarAtualizar);
dom.btnRestaurarTodas.addEventListener("click", restaurarTodas);

dom.formGhToken?.addEventListener("submit", (event) => {
  event.preventDefault();
  const valor = (dom.inputGhToken?.value || "").trim();
  if (!valor) {
    mostrarToast("Cole um token válido do GitHub");
    return;
  }
  salvarGhToken(valor);
  if (dom.inputGhToken) dom.inputGhToken.value = "";
  mostrarToast("Token salvo neste aparelho");
});

dom.btnRemoverToken?.addEventListener("click", () => {
  salvarGhToken("");
  if (dom.inputGhToken) dom.inputGhToken.value = "";
  mostrarToast("Token removido deste aparelho");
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
  if (state.leituraAtual) {
    ocultarNoticia(state.leituraAtual, "lida", { fecharLeitor: true });
  }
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

window.addEventListener("storage", (event) => {
  if (event.key === STORAGE_TEMA) {
    aplicarMetaTema(event.newValue);
  } else if (event.key === STORAGE_OCULTAS) {
    state.ocultas = carregarOcultas();
    renderizarTudo();
  } else if (event.key === STORAGE_GH_TOKEN) {
    state.ghToken = carregarGhToken();
    atualizarUiToken();
  }
});

if ("serviceWorker" in navigator) {
  const { protocol, hostname } = window.location;
  if (protocol === "https:" || hostname === "localhost" || hostname === "127.0.0.1") {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Falha silenciosa não impede o uso da aplicação
      });
    });
  }
}

atualizarUiToken();
carregarDados();
