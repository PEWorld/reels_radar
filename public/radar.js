const byId = (id) => document.getElementById(id);
const demo = new URLSearchParams(location.search).has("demo");
const feed = byId("feed");
const player = byId("player");
const video = byId("video");
const profile = byId("profile");
const number = new Intl.NumberFormat("ru");
const ratio = new Intl.NumberFormat("ru", { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short" });
const plurals = new Intl.PluralRules("ru");
const oneDay = 86400;
const now = Math.floor(Date.now() / 1000);
const sampleAccounts = [
  "minolee.mp4", "abigaildaniellla", "kallawaymarketing", "angelinaabalandina", "hunterhasideas",
  "slushai.ksush", "jordanjcreates", "thechefdom", "floofysocials", "danny_fiftyfifty",
].map((handle) => ({ handle, catalog: "", color: null, updated: now }));
const samples = [
  ["Почему твой контент пролистывают", 248000, 4.8, .70, "#d5e0c8", "#253e32"],
  ["Один кадр, который меняет всё", 91200, 2.4, .58, "#353f37", "#f0eee3"],
  ["Идея на 30 секунд", 18400, .8, .79, "#d9c7af", "#432f25"],
  ["Что снимать, когда идей нет", 154000, 3.2, .61, "#bfc9bf", "#213e37"],
  ["Первые три секунды", 72100, 1.6, .73, "#d2d3ac", "#303829"],
  ["Покажи результат первым", 43000, 1.1, .63, "#e1cfc7", "#482d28"],
  ["Сценарий из одной фразы", 32000, .7, .77, "#bcc9cb", "#243e44"],
  ["Почему этот монтаж работает", 66000, 1.9, .7, "#a6bab0", "#1f3732"],
  ["Как удержать внимание", 8200, .4, .62, "#ded8bc", "#3b3826"],
  ["Сними один дубль", 20400, 1.2, .76, "#c8bfaa", "#392e25"],
].map(([caption, views, multiple, aspect, bg, color], index) => ({
  id: "sample-" + index, account: sampleAccounts[index].handle, published: now - index * 34000,
  caption, views, multiple, median: Math.round(views / multiple), aspect, bg, color, video: "/sample.mp4",
  growth: index < 7 ? Math.round(views * (0.25 - index * 0.03)) : null, growthSeconds: oneDay,
}));

const state = { accounts: [], catalogs: [], reels: [], filter: "all", catalog: "", selected: null, refreshing: false };
const accountDialog = byId("account-dialog");
const catalogDialog = byId("catalog-dialog");
const catalogSelect = byId("account-catalog");
const colorToggle = byId("highlight-toggle");
const colorInput = byId("accent-color");
const palette = [
  ["Розовый", "#d45b82"], ["Персиковый", "#db8654"], ["Золотой", "#c79b33"],
  ["Зелёный", "#52997d"], ["Голубой", "#5593d3"], ["Лавандовый", "#916bc9"],
];
const messages = {
  app_unconfigured: "Для ленты нужно подключить проект на Vercel.",
  storage_unavailable: "Не удалось открыть хранилище ленты. Попробуй позже.",
  invalid_password: "Проверь логин и пароль.",
  login_limited: "Слишком много попыток. Попробуй снова через несколько минут.",
  invalid_profile: "Введи @username или ссылку на профиль Instagram.",
  duplicate_profile: "Этот аккаунт уже в списке.",
  unknown_profile: "Аккаунт уже изменился. Обнови страницу и попробуй снова.",
  invalid_catalog: "Введи название каталога длиной до 48 символов.",
  unknown_catalog: "Каталог не найден. Обнови страницу и попробуй снова.",
  duplicate_catalog: "Каталог с таким названием уже есть.",
  invalid_color: "Выбери цвет ещё раз.",
  settings_conflict: "Настройки изменились в другой вкладке. Попробуй сохранить ещё раз.",
  instagram_unconfigured: "В Vercel ещё не задана сессия Instagram.",
  instagram_session_format: "В IG_SESSIONID должно быть только значение sessionid.",
  instagram_session_rejected: "Instagram не принял эту сессию. Проверь, что в Vercel сохранён актуальный sessionid.",
  instagram_account_suspended: "Instagram сообщает, что аккаунт сборщика приостановлен.",
  instagram_challenge: "Instagram просит подтвердить вход в аккаунт сборщика.",
  instagram_rate_limited: "Instagram временно ограничил запросы от аккаунта сборщика.",
  instagram_access_denied: "Instagram отказал в доступе при запросе с Vercel.",
  instagram_connection_failed: "Vercel не удалось связаться с Instagram. Попробуй позже.",
  instagram_session_failed: "Сборщик не смог подтвердить сессию. Проверь её в Vercel.",
  sync_in_progress: "Рилсы уже обновляются. Попробуй чуть позже.",
};

function message(error) {
  return messages[error.message] || "Запрос не удался. Попробуй ещё раз.";
}

async function request(action) {
  const response = await fetch("/api/radar", action ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action),
  } : {});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "request_failed");
  return data;
}

function make(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function option(value, label) {
  return new Option(label, value);
}

function displayView(views) {
  if (views === null) return "Нет данных";
  if (views >= 1e6) return ratio.format(views / 1e6) + " млн";
  if (views >= 1e3) return ratio.format(views / 1e3) + " тыс.";
  return number.format(views);
}

function growthLabel(row) {
  const sign = row.growth < 0 ? "−" : row.growth > 0 ? "+" : "";
  const change = sign + displayView(Math.abs(row.growth));
  const minutes = Math.floor(row.growthSeconds / 60);
  if (minutes < 1) return change + " · <1 мин";
  if (minutes < 60) return change + " за " + minutes + " мин";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return change + " за " + hours + " ч";
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return change + " за " + days + " д" + (rest ? " " + rest + " ч" : "");
}

function handleFrom(input) {
  let handle = input.trim().replace(/^@/, "").toLowerCase();
  if (handle.includes("://")) {
    const url = new URL(handle);
    if (url.protocol !== "https:" || !["www.instagram.com", "instagram.com"].includes(url.host)) throw new Error("invalid_profile");
    const match = url.pathname.match(/^\/([a-z0-9._]{1,30})(?:\/reels)?\/?$/);
    handle = match?.[1] || "";
  }
  if (!/^[a-z0-9._]{1,30}$/.test(handle)) throw new Error("invalid_profile");
  return handle;
}

function playIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", "M9 5.5v13L19 12z");
  svg.append(path);
  return svg;
}

function folderIcon(all) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", all
    ? "M4 5h16v14H4zM4 10h16m-11 5h6"
    : "M3 8a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z");
  svg.append(path);
  return svg;
}

const previewJobs = new WeakMap();
const previewObserver = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    previewObserver.unobserve(target);
    previewJobs.get(target)?.();
    previewJobs.delete(target);
  }
}, { rootMargin: "200px" });

function showPreview(cover, row) {
  const unavailable = make("span", "cover-word", "Превью недоступно");
  unavailable.hidden = Boolean(row.cover || row.video);
  cover.append(unavailable);
  const showVideoFrame = () => {
    if (!row.video) {
      unavailable.hidden = false;
      return;
    }
    const preview = make("video", "clip-preview");
    preview.muted = true;
    preview.playsInline = true;
    preview.preload = "metadata";
    preview.setAttribute("aria-hidden", "true");
    preview.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(preview.duration) && preview.duration > 0) {
        preview.currentTime = Math.min(0.1, preview.duration / 2);
      }
    }, { once: true });
    preview.addEventListener("loadeddata", () => preview.classList.add("ready"), { once: true });
    preview.addEventListener("error", () => {
      preview.remove();
      unavailable.hidden = false;
    }, { once: true });
    preview.src = row.video;
    cover.prepend(preview);
  };
  if (!row.cover) {
    if (row.video) {
      previewJobs.set(cover, showVideoFrame);
      previewObserver.observe(cover);
    }
    return;
  }
  const image = make("img");
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.referrerPolicy = "no-referrer";
  image.addEventListener("error", () => {
    image.addEventListener("error", () => {
      image.remove();
      showVideoFrame();
    }, { once: true });
    const query = new URLSearchParams({ cover: row.id, account: row.account });
    image.src = "/api/radar?" + query;
  }, { once: true });
  image.src = row.cover;
  cover.append(image);
}

function card(row, color) {
  const wrapper = make("article", "card" + (demo ? " sample" : ""));
  if (color) {
    wrapper.classList.add("highlighted");
    wrapper.style.setProperty("--account-accent", color);
  }
  const button = make("button", "card-hit");
  button.type = "button";
  button.setAttribute("aria-label", "Смотреть рилс @" + row.account + (row.caption ? " · " + row.caption : ""));
  const cover = make("span", "cover");
  cover.style.setProperty("--ratio", row.aspect || .66);
  if (demo) {
    cover.style.setProperty("--sample-bg", row.bg);
    cover.style.setProperty("--sample-color", row.color);
    cover.append(make("span", "cover-word", row.caption));
  } else showPreview(cover, row);
  const play = make("span", "play");
  play.append(playIcon());
  cover.append(play);
  button.append(cover);
  button.addEventListener("click", () => openPlayer(row));
  const caption = make("div", "card-caption");
  const viewsLine = make("div", "views-line");
  const views = make("div", "view-count", displayView(row.views));
  if (row.views !== null) {
    views.title = number.format(row.views) + " просмотров";
    views.append(make("span", "view-label", " просмотров"));
  }
  const multiplier = make("span", "multiple" + (row.multiple > 1 ? " above" : ""), row.multiple === null ? "—" : ratio.format(row.multiple) + "×");
  multiplier.title = row.median === null ? "Недостаточно данных для медианы" : "Медиана · " + number.format(row.median);
  viewsLine.append(views, multiplier);
  const byline = make("div", "byline");
  const time = make("time", "", date.format(row.published * 1000));
  time.dateTime = new Date(row.published * 1000).toISOString();
  const author = make("button", "author-link", "@" + row.account);
  author.type = "button";
  author.title = "Топ автора @" + row.account;
  author.addEventListener("click", () => {
    profile.value = row.account;
    renderFeed();
    byId("author-title").focus();
  });
  byline.append(author, time);
  caption.append(viewsLine);
  if (Number.isFinite(row.growth) && Number.isFinite(row.growthSeconds)) {
    const growth = make("p", "reel-growth", growthLabel(row));
    if (row.growth > 0) growth.classList.add("positive");
    growth.title = "Изменение просмотров между последними замерами";
    caption.append(growth);
  }
  caption.append(byline);
  wrapper.append(button, caption);
  return wrapper;
}

const layout = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    target.style.gridRowEnd = "span " + Math.ceil((target.getBoundingClientRect().height + 14) / 4);
  }
});

function renderAccounts() {
  const selection = profile.value;
  const activeCatalog = state.catalogs.find((catalog) => catalog.id === state.catalog);
  const visible = state.accounts.filter((account) => !state.catalog || account.catalog === state.catalog);
  profile.replaceChildren(option("", "Все аккаунты"));
  for (const { handle } of visible) profile.append(option(handle, "@" + handle));
  profile.disabled = !visible.length;
  profile.value = visible.some((account) => account.handle === selection) ? selection : "";
  byId("feed-title").textContent = activeCatalog?.name || "Лента Reels";
  byId("rename-catalog").hidden = !activeCatalog;
  const library = byId("catalog-list");
  const focusedCatalog = library.contains(document.activeElement) ? document.activeElement.dataset.catalog : null;
  library.replaceChildren();
  for (const { id, name } of [{ id: "", name: "Все" }, ...state.catalogs]) {
    const item = make("button", "catalog-item");
    item.type = "button";
    item.dataset.catalog = id;
    item.title = name;
    if (id === state.catalog) item.setAttribute("aria-current", "true");
    const count = id ? state.accounts.filter((account) => account.catalog === id).length : state.accounts.length;
    item.append(folderIcon(!id), make("span", "catalog-label", name), make("span", "catalog-count", count));
    item.addEventListener("click", () => selectCatalog(id));
    library.append(item);
  }
  if (focusedCatalog !== null) {
    [...library.children].find((item) => item.dataset.catalog === focusedCatalog)?.focus();
  }
  const latest = Math.max(0, ...visible.map((account) => account.updated || 0));
  const updated = latest ? " · обновлено " + date.format(latest * 1000) : "";
  const count = visible.length;
  const noun = { one: "аккаунт", few: "аккаунта", many: "аккаунтов" }[plurals.select(count)];
  byId("subtitle").textContent = number.format(count) + " " + noun + updated;
  if (!byId("account-settings").hidden) renderSettings();
}

function renderSettings() {
  const names = new Map(state.catalogs.map((catalog) => [catalog.id, catalog.name]));
  if (!state.accounts.length) {
    byId("account-list").replaceChildren(make("li", "account-row", "Добавь Instagram-аккаунт кнопкой «Аккаунт»."));
    return;
  }
  byId("account-list").replaceChildren(...state.accounts.map((account) => {
    const row = make("li", "account-row");
    const info = make("div", "account-row-info");
    const name = make("span", "account-handle", "@" + account.handle);
    if (account.color) {
      const marker = make("span", "account-color");
      marker.style.setProperty("--account-accent", account.color);
      marker.setAttribute("aria-label", "Выделяется цветом");
      name.prepend(marker);
    }
    info.append(name, make("span", "account-catalog-name", names.get(account.catalog) ?? "Все"));
    const edit = make("button", "button secondary", "Изменить");
    edit.type = "button";
    edit.setAttribute("aria-label", "Изменить @" + account.handle);
    edit.addEventListener("click", () => openAccount(account));
    row.append(info, edit);
    return row;
  }));
}

function toggleSettings(open) {
  byId("account-settings").hidden = !open;
  byId("feed-panel").hidden = open;
  byId("manage-accounts").setAttribute("aria-expanded", String(open));
  if (open) renderSettings();
  else renderFeed();
}

function selectCatalog(id) {
  state.catalog = id;
  profile.value = "";
  renderAccounts();
  toggleSettings(false);
}

function renderAuthor(account) {
  const panel = byId("author-panel");
  panel.hidden = !account;
  if (!account) return;
  const insights = account.insights || { median: null, sampleSize: 0, top: [] };
  byId("author-title").textContent = "Топ автора @" + account.handle;
  const sampleSize = insights.sampleSize;
  const noun = { one: "рилс", few: "рилса", many: "рилсов" }[plurals.select(sampleSize)];
  byId("author-median").textContent = insights.median === null
    ? "Медиана появится после пяти рилсов старше недели"
    : "Медиана " + displayView(insights.median) + " просмотров · " + sampleSize + " " + noun + " старше недели";
  byId("author-top").replaceChildren(...insights.top.map((row) => {
    const day = date.format(row.published * 1000);
    const item = make("li");
    const button = make("button", "author-reel");
    button.type = "button";
    const icon = make("span", "author-play");
    icon.append(playIcon());
    const description = make("span", "author-reel-description");
    const caption = row.caption?.trim();
    description.append(
      make("strong", "", displayView(row.views) + " просмотров"),
      make("span", "author-reel-caption", caption || "Рилс от " + day),
    );
    button.append(icon, description);
    button.title = (caption || "Рилс") + " · " + day;
    button.addEventListener("click", () => openPlayer(row));
    item.append(button);
    return item;
  }));
  byId("author-empty").hidden = insights.top.length > 0;
}

function renderFeed() {
  const selected = profile.value;
  const recentAfter = Math.floor(Date.now() / 1000) - 7 * oneDay;
  const allowed = new Map(state.accounts.filter((account) => (!state.catalog || account.catalog === state.catalog)
    && (!selected || account.handle === selected)).map((account) => [account.handle, account]));
  const rows = state.reels.filter((row) => allowed.has(row.account)
    && (state.filter !== "new" || row.published >= recentAfter)
    && (state.filter !== "above" || row.multiple > 1));
  const sortBy = { recent: "published", views: "views", multiple: "multiple", growth: "growth" }[byId("sort").value];
  rows.sort((a, b) => (b[sortBy] ?? -Infinity) - (a[sortBy] ?? -Infinity) || b.published - a.published);
  const empty = byId("empty");
  const account = allowed.get(selected);
  renderAuthor(account);
  byId("growth-hint").hidden = sortBy !== "growth" || !rows.length || rows.some((row) => Number.isFinite(row.growth));
  empty.hidden = rows.length > 0;
  empty.textContent = !state.accounts.length ? "Добавь первый Instagram-аккаунт кнопкой «Аккаунт»."
    : !allowed.size && state.catalog ? "Этот каталог пока пуст. Добавь аккаунт или перенеси сюда уже отслеживаемый."
    : state.refreshing ? "Рилсы появятся здесь по мере загрузки аккаунтов."
    : account?.error ? "Instagram не отдал данные этого профиля. Проверь имя и обнови ленту."
    : state.reels.length ? "Здесь пока нет рилсов. Попробуй другой аккаунт или фильтр."
    : "Лента пока пуста. Нажми «Обновить», чтобы загрузить рилсы.";
  layout.disconnect();
  previewObserver.disconnect();
  feed.replaceChildren(...rows.map((row) => card(row, allowed.get(row.account).color)));
  for (const item of feed.children) layout.observe(item);
}

function show(data) {
  state.accounts = data.accounts;
  state.catalogs = data.catalogs || [];
  state.reels = data.reels;
  if (!state.catalogs.some((catalog) => catalog.id === state.catalog)) state.catalog = "";
  byId("gate").hidden = true;
  byId("workspace").hidden = false;
  byId("top-actions").hidden = false;
  byId("refresh").disabled = state.refreshing || !state.accounts.length;
  byId("member-box").hidden = !data.profile;
  byId("member-name").textContent = data.profile || "";
  renderAccounts();
  renderFeed();
}

function openPlayer(row) {
  state.selected = row;
  byId("player-title").textContent = "@" + row.account;
  byId("player-stats").textContent = displayView(row.views) + (row.views === null ? "" : " просмотров")
    + (row.multiple === null ? "" : " · " + ratio.format(row.multiple) + "× медианы")
    + (Number.isFinite(row.growth) && Number.isFinite(row.growthSeconds) ? " · " + growthLabel(row) : "");
  byId("player-message").textContent = "";
  byId("download").disabled = !row.video;
  byId("copy").hidden = demo;
  byId("original").hidden = demo;
  byId("original").href = "https://www.instagram.com/reel/" + row.id + "/";
  byId("video-unavailable").hidden = Boolean(row.video);
  video.hidden = !row.video;
  video.poster = row.cover || "";
  player.showModal();
  if (row.video) {
    video.src = row.video;
    video.play().catch(() => {});
  }
}

player.addEventListener("close", () => {
  state.selected = null;
  video.pause();
  video.removeAttribute("src");
  video.load();
});
video.addEventListener("error", () => {
  if (!state.selected || !video.getAttribute("src")) return;
  video.hidden = true;
  byId("video-unavailable").hidden = false;
});

byId("copy").addEventListener("click", async () => {
  const original = byId("original").href;
  try {
    await navigator.clipboard.writeText(original);
    byId("player-message").textContent = "Ссылка скопирована.";
  } catch {
    byId("player-message").textContent = "Копирование недоступно. Скопируй адрес кнопки «Открыть в Instagram».";
  }
});

byId("download").addEventListener("click", async (event) => {
  const row = state.selected;
  if (!row?.video) return;
  const button = event.currentTarget;
  const status = byId("player-message");
  button.disabled = true;
  status.textContent = "Готовим MP4…";
  try {
    const response = await fetch(row.video, { credentials: "omit", signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error("download_failed");
    const blob = await response.blob();
    if (state.selected !== row) return;
    const objectUrl = URL.createObjectURL(blob);
    const link = make("a");
    link.href = objectUrl;
    link.download = row.account + "-" + row.id + ".mp4";
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    status.textContent = "Скачивание началось.";
  } catch {
    if (state.selected !== row) return;
    const fallback = make("a", "", "Открыть MP4");
    fallback.href = row.video;
    fallback.target = "_blank";
    fallback.rel = "noopener noreferrer";
    status.replaceChildren(fallback, " и сохранить через меню плеера.");
  } finally {
    if (state.selected === row) button.disabled = false;
  }
});

function chooseCatalog() {
  const creating = catalogSelect.value === "new";
  byId("inline-catalog").hidden = !creating;
  byId("new-catalog-name").required = creating;
}

function chooseColor() {
  byId("color-picker").hidden = !colorToggle.checked;
  for (const swatch of byId("swatches").children) {
    swatch.setAttribute("aria-pressed", String(swatch.dataset.color === colorInput.value));
  }
}

function openAccount(account) {
  accountDialog.dataset.original = account?.handle || "";
  byId("account-form-title").textContent = account ? "Настройки аккаунта" : "Добавить аккаунт";
  byId("submit-account").textContent = account ? "Сохранить" : "Добавить";
  byId("form-message").textContent = "";
  byId("handle").value = account ? "@" + account.handle : "";
  catalogSelect.replaceChildren(option("", "Все"), ...state.catalogs.map(({ id, name }) => option(id, name)),
    option("new", "＋ Создать каталог"));
  catalogSelect.value = account ? account.catalog || "" : state.catalog;
  byId("new-catalog-name").value = "";
  colorToggle.checked = Boolean(account?.color);
  colorInput.value = account?.color || palette[0][1];
  chooseCatalog();
  chooseColor();
  accountDialog.showModal();
}

function openCatalog(catalog) {
  catalogDialog.dataset.catalog = catalog?.id || "";
  byId("catalog-form-title").textContent = catalog ? "Переименовать каталог" : "Новый каталог";
  byId("submit-catalog").textContent = catalog ? "Сохранить" : "Создать";
  byId("catalog-name").value = catalog?.name || "";
  byId("catalog-message").textContent = "";
  catalogDialog.showModal();
}

function saveDemoCatalog(value, id) {
  const name = value.trim().replace(/\s+/gu, " ");
  if (!name || name.length > 48) throw new Error("invalid_catalog");
  if (name.toLowerCase() === "все" || state.catalogs.some((catalog) =>
    catalog.id !== id && catalog.name.toLowerCase() === name.toLowerCase())) {
    throw new Error("duplicate_catalog");
  }
  const found = state.catalogs.find((catalog) => catalog.id === id);
  if (found) {
    found.name = name;
    return found.id;
  }
  const catalog = { id: crypto.randomUUID(), name };
  state.catalogs.push(catalog);
  return catalog.id;
}

async function saveSettings(payload) {
  if (!demo) {
    const result = await request(payload);
    show(await request());
    return result;
  }
  let result;
  if (payload.action === "catalog") {
    result = { catalog: saveDemoCatalog(payload.name, payload.id) };
  } else {
    const existing = state.accounts.find((account) => account.handle === payload.original);
    if (state.accounts.some((account) => account !== existing && account.handle === payload.handle)) {
      throw new Error("duplicate_profile");
    }
    const catalog = payload.newCatalog === undefined ? payload.catalog : saveDemoCatalog(payload.newCatalog);
    const account = { handle: payload.handle, catalog, color: payload.color };
    if (existing) Object.assign(existing, account);
    else state.accounts.push(account);
    result = { handle: payload.handle, catalog };
  }
  localStorage.setItem("radar-demo-library", JSON.stringify({ accounts: state.accounts, catalogs: state.catalogs }));
  show(state);
  return result;
}

function setSync(text) {
  byId("sync-message").hidden = !text;
  byId("sync-message").textContent = text;
}

async function refresh(handle) {
  if (demo) {
    setSync("Это демо. Для загрузки рилсов нужен сервер с сессией Instagram.");
    return;
  }
  byId("refresh").disabled = true;
  byId("add-toggle").disabled = true;
  state.refreshing = true;
  const targets = new Map(state.accounts.filter((account) => !handle || account.handle === handle)
    .map((account) => [account.handle, account.checkedAt]));
  const loadingText = handle ? "Загружаем рилсы @" + handle + "…" : "Обновляем рилсы…";
  setSync(loadingText);
  renderFeed();
  let polling = false;
  let finished = false;
  let previousCount = 0;
  const timer = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const data = await request();
      if (finished) return;
      const count = data.accounts.filter((account) =>
        targets.has(account.handle) && account.checkedAt !== targets.get(account.handle)).length;
      if (count === previousCount) return;
      previousCount = count;
      show(data);
      setSync(loadingText + " Проверено " + count + " из " + targets.size + ".");
    } catch { /* The refresh request displays its own error. */ }
    finally { polling = false; }
  }, 3000);
  try {
    const result = await request({ action: "sync", handle });
    finished = true;
    state.refreshing = false;
    show(await request());
    const failures = result.failed.length ? " Instagram не отдал данные: " + result.failed.map((item) => "@" + item).join(", ") + "." : "";
    const pending = result.pending ? " Осталось профилей: " + result.pending + ". Нажми «Обновить» ещё раз." : "";
    setSync("Обновлено профилей: " + result.updated.length + "." + failures + pending);
  } catch (error) {
    setSync(message(error));
  } finally {
    finished = true;
    clearInterval(timer);
    if (state.refreshing) {
      state.refreshing = false;
      renderFeed();
    }
    byId("refresh").disabled = false;
    byId("add-toggle").disabled = false;
  }
}

byId("add-toggle").addEventListener("click", () => openAccount());
byId("cancel-add").addEventListener("click", () => accountDialog.close());
byId("new-catalog").addEventListener("click", () => openCatalog());
byId("rename-catalog").addEventListener("click", () => openCatalog(state.catalogs.find((item) => item.id === state.catalog)));
byId("cancel-catalog").addEventListener("click", () => catalogDialog.close());
byId("manage-accounts").addEventListener("click", () => toggleSettings(byId("account-settings").hidden));
byId("close-accounts").addEventListener("click", () => {
  toggleSettings(false);
  byId("manage-accounts").focus();
});
catalogSelect.addEventListener("change", () => {
  chooseCatalog();
  if (catalogSelect.value === "new") byId("new-catalog-name").focus();
});
colorToggle.addEventListener("change", chooseColor);
colorInput.addEventListener("input", chooseColor);
for (const [name, value] of palette) {
  const swatch = make("button", "swatch");
  swatch.type = "button";
  swatch.dataset.color = value;
  swatch.title = name;
  swatch.setAttribute("aria-label", name);
  swatch.style.setProperty("--swatch", value);
  swatch.addEventListener("click", () => {
    colorInput.value = value;
    chooseColor();
  });
  byId("swatches").append(swatch);
}
byId("refresh").addEventListener("click", () => refresh());
byId("add-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = byId("submit-account");
  const original = accountDialog.dataset.original;
  submit.disabled = true;
  byId("form-message").textContent = "";
  try {
    const handle = handleFrom(byId("handle").value);
    const creating = catalogSelect.value === "new";
    const payload = {
      action: original ? "edit" : "add", original, handle,
      catalog: creating ? "" : catalogSelect.value, color: colorToggle.checked ? colorInput.value : null,
    };
    if (creating) payload.newCatalog = byId("new-catalog-name").value;
    const result = await saveSettings(payload);
    accountDialog.close();
    if (!original) selectCatalog(result.catalog || "");
    else if (!byId("account-settings").hidden) byId("manage-accounts").focus();
    if (!demo && handle !== original) await refresh(handle);
  } catch (error) {
    byId("form-message").textContent = message(error);
  } finally {
    submit.disabled = false;
  }
});
byId("catalog-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = byId("submit-catalog");
  submit.disabled = true;
  byId("catalog-message").textContent = "";
  try {
    const result = await saveSettings({
      action: "catalog", id: catalogDialog.dataset.catalog, name: byId("catalog-name").value,
    });
    catalogDialog.close();
    selectCatalog(result.catalog);
    byId("catalog-list").querySelector('[aria-current="true"]')?.focus();
  } catch (error) {
    byId("catalog-message").textContent = message(error);
  } finally {
    submit.disabled = false;
  }
});

for (const tab of document.querySelectorAll("[data-filter]")) {
  tab.addEventListener("click", () => {
    state.filter = tab.dataset.filter;
    for (const button of document.querySelectorAll("[data-filter]")) button.setAttribute("aria-pressed", String(button === tab));
    renderFeed();
  });
}
profile.addEventListener("change", renderFeed);
byId("sort").addEventListener("change", renderFeed);
byId("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  event.submitter.disabled = true;
  try {
    await request({ action: "login", username: byId("username").value, password: byId("password").value });
    byId("password").value = "";
    show(await request());
  } catch (error) {
    byId("gate-message").textContent = message(error);
  } finally {
    event.submitter.disabled = false;
  }
});
byId("logout").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await request({ action: "logout" });
    location.reload();
  } catch (error) {
    setSync(message(error));
    button.disabled = false;
  }
});

if (demo) {
  let library = { accounts: [...sampleAccounts], catalogs: [] };
  try {
    const stored = JSON.parse(localStorage.getItem("radar-demo-library") || "null");
    if (stored) library = stored;
    else {
      const extra = JSON.parse(localStorage.getItem("radar-demo-accounts") || "[]");
      library.accounts.push(...extra.map(({ handle }) => ({ handle, catalog: "", color: null })));
    }
  } catch { /* start with the demo list */ }
  for (const account of library.accounts) {
    const row = samples.find((sample) => sample.account === account.handle);
    if (row) account.insights = { median: row.median, sampleSize: 12, top: [row] };
  }
  byId("demo-label").hidden = false;
  show({ ...library, reels: samples });
} else {
  request().then(show).catch((error) => {
    if (error.message === "unauthorized") {
      byId("login-form").hidden = false;
      byId("gate-message").textContent = "Введи логин и пароль, чтобы открыть свою ленту.";
    } else {
      byId("gate-message").textContent = message(error);
    }
  });
}
