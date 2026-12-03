(function () {
  const config = window.INVENTORY_CONFIG || {};
  const I18n = window.InventoryI18n;
  const t = I18n.t;
  const root = document.getElementById("root");
  // The chosen order stays in this browser. Storage may be off (a private
  // window), and then the list simply starts by number (the box address).
  // The open source project of this page, linked from the sign-in page.
  const REPOSITORY = "https://github.com/Tozapid/terraform-aws-inventory-serverless";
  const SORT_KEY = "inventory-sort";
  const SORTS = ["number", "name", "updated", "created"];
  const state = {
    email: "",
    mode: "list",
    query: "",
    searchHistory: false,
    sort: savedSort(),
    items: [],
    cursor: null,
    loading: false,
    selected: null,
    detail: null,
    history: [],
    lightbox: -1,
    editing: false,
    showHidden: false,
    historyOpen: false,
    awaitRecognition: null,
    urlsExpireAt: null,
    // Unsaved edits the API keeps: by box number, and the new box form.
    drafts: new Map(),
    newDraft: null,
    // The draft savers of the card being edited and of the new box form.
    editSaver: null,
    composerSaver: null,
  };
  let pool = null;


  function savedSort() {
    try {
      const value = window.localStorage.getItem(SORT_KEY);
      return SORTS.includes(value) ? value : "number";
    } catch (error) {
      return "number";
    }
  }

  function setSort(value) {
    state.sort = SORTS.includes(value) ? value : "number";
    try {
      window.localStorage.setItem(SORT_KEY, state.sort);
    } catch (error) {
      // Kept for this page only.
    }
    state.cursor = null;
    loadBoxes(false);
  }
  let searchTimer = null;
  let refreshTimer = null;
  let toastTimer = null;

  function copyIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.7");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("d", "M8 8.5V6.2A1.2 1.2 0 0 1 9.2 5h8.6A1.2 1.2 0 0 1 19 6.2v8.6a1.2 1.2 0 0 1-1.2 1.2H16M6.2 8H14a1.2 1.2 0 0 1 1.2 1.2v8.6A1.2 1.2 0 0 1 14 19H6.2A1.2 1.2 0 0 1 5 17.8V9.2A1.2 1.2 0 0 1 6.2 8Z");
    svg.append(path);
    return svg;
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value == null || value === false) return;
      if (key === "class") node.className = value;
      // The site's CSP (style-src 'self') drops style attributes, but not
      // styles set through the DOM.
      else if (key === "style") node.style.cssText = value;
      else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
      else if (key === "value") node.value = value;
      else node.setAttribute(key, value === true ? "" : value);
    });
    [].concat(children || []).forEach((child) => {
      if (child == null || child === false) return;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    });
    return node;
  }

  function toast(message) {
    let node = document.querySelector(".toast");
    if (!node) {
      node = el("div", { class: "toast" });
      document.body.append(node);
    }
    node.textContent = message;
    node.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.add("hidden"), 4200);
  }

  function authMessage(error) {
    const code = error && (error.code || error.name);
    if (code === "NotAuthorizedException" || code === "UserNotFoundException") return t("Неверная почта или пароль");
    if (code === "InvalidPasswordException") return t("Пароль должен быть от 12 символов и содержать буквы разного регистра, цифру и знак");
    if (code === "CodeMismatchException" || code === "EnableSoftwareTokenMFAException" || code === "ExpiredCodeException") return t("Неверный код");
    return (error && error.message) || t("Не получилось");
  }

  function userPool() {
    if (!pool) {
      pool = new window.AmazonCognitoIdentity.CognitoUserPool({
        UserPoolId: config.userPoolId,
        ClientId: config.clientId,
      });
    }
    return pool;
  }

  function currentSession() {
    return new Promise((resolve, reject) => {
      const user = userPool().getCurrentUser();
      if (!user) return reject(new Error("auth"));
      user.getSession((error, session) => {
        if (error || !session || !session.isValid()) reject(error || new Error("auth"));
        else resolve(session);
      });
    });
  }

  // A saved session keeps the groups it was issued with for up to an hour.
  // Fresh tokens from the refresh token carry the current groups, so a new
  // administrator gets the user settings without signing out.
  function freshSession() {
    return currentSession().then((session) => new Promise((resolve) => {
      const user = userPool().getCurrentUser();
      if (!user) return resolve(session);
      user.refreshSession(session.getRefreshToken(), (error, fresh) => resolve(error || !fresh ? session : fresh));
    }));
  }

  function applySession(session) {
    const payload = session.getIdToken().payload;
    state.email = payload.email || "";
    state.admin = [].concat(payload["cognito:groups"] || []).includes("admins");
  }

  function sessionExpired() {
    return new Error(t("Сессия закончилась"));
  }

  async function api(path, options) {
    const session = await currentSession();
    const token = session.getIdToken().getJwtToken();
    const response = await fetch(config.apiBase + path, {
      method: (options && options.method) || "GET",
      headers: {
        Authorization: "Bearer " + token,
        "X-Inventory-Lang": I18n.lang,
        ...(options && options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options && options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await response.text();
    let data = {};
    if (text) {
      try { data = JSON.parse(text); } catch (error) { data = { error: text }; }
    }
    if (response.status === 401) {
      signOut();
      throw new Error(t("Сессия закончилась"));
    }
    if (!response.ok) {
      const error = new Error(data.error || t("Запрос не выполнен"));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function imageKind(file) {
    const type = (file.type || "").toLowerCase();
    if (type === "image/jpg" || type === "image/jpeg") return "image/jpeg";
    if (type === "image/png" || type === "image/webp") return type;
    const name = file.name.toLowerCase();
    if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
    if (name.endsWith(".png")) return "image/png";
    if (name.endsWith(".webp")) return "image/webp";
    return null;
  }

  // A portrait photo is turned this way to lie horizontally. The turn buttons
  // on the card fix the direction when it is wrong.
  const PORTRAIT_TURN = 90;

  // turn: degrees clockwise, a multiple of 90, or "auto" to lay a portrait
  // photo horizontally. The browser has already applied the EXIF orientation.
  async function encodeJpeg(file, maxEdge, quality, turn) {
    const bitmap = await createImageBitmap(file);
    if (turn === "auto") turn = bitmap.height > bitmap.width ? PORTRAIT_TURN : 0;
    const sideways = Math.abs(turn) % 180 === 90;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = sideways ? height : width;
    canvas.height = sideways ? width : height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((turn * Math.PI) / 180);
    ctx.drawImage(bitmap, -width / 2, -height / 2, width, height);
    if (bitmap.close) bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error(t("Не удалось подготовить фотографию"));
    return blob;
  }

  async function postFile(post, file) {
    const form = new FormData();
    Object.entries(post.fields).forEach(([key, value]) => form.append(key, value));
    form.append("file", file);
    const response = await fetch(post.url, { method: "POST", body: form });
    if (!response.ok) throw new Error(t("Хранилище не приняло файл"));
  }

  function imageFromClipboard(data) {
    if (!data) return null;
    const files = Array.from(data.files || []);
    const named = files.find((file) => imageKind(file));
    if (named) return named;
    for (const item of Array.from(data.items || [])) {
      if (item.kind !== "file" || !String(item.type || "").startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file && imageKind(file)) return file;
    }
    return null;
  }

  function putPhotoFile(input, file) {
    const kind = imageKind(file);
    if (!kind) throw new Error(t("Нужна фотография JPEG, PNG или WebP"));
    const named = new File([file], file.name || "clipboard.png", { type: kind });
    const transfer = new DataTransfer();
    transfer.items.add(named);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function readClipboardImage() {
    if (!navigator.clipboard || !navigator.clipboard.read) {
      throw new Error(t("Браузер не отдал буфер. Нажмите ⌘V или Ctrl+V"));
    }
    let items = [];
    try {
      items = await navigator.clipboard.read();
    } catch (error) {
      throw new Error(t("Нет доступа к буферу. Нажмите ⌘V или Ctrl+V"));
    }
    for (const item of items) {
      const type = item.types.find((entry) => entry === "image/png" || entry === "image/jpeg" || entry === "image/webp");
      if (!type) continue;
      const blob = await item.getType(type);
      const extension = type === "image/jpeg" ? "jpg" : type === "image/webp" ? "webp" : "png";
      return new File([blob], "clipboard." + extension, { type: type });
    }
    throw new Error(t("В буфере нет изображения"));
  }

  // Fills the canvas with the photo, cropped to its shape.
  async function drawPreview(canvas, file) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    if (bitmap.close) bitmap.close();
  }

  function photoPicker(caption) {
    const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
    // The preview is drawn on a canvas from the file itself: no address made
    // from the picked file goes into the page.
    const preview = el("canvas", { class: "paste-preview", width: "144", height: "108", "aria-hidden": "true" });
    preview.hidden = true;
    const status = el("span", { class: "muted small" }, t("Файл или ⌘V / Ctrl+V"));
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        await drawPreview(preview, file);
        preview.hidden = false;
      } catch (error) {
        preview.hidden = true;
      }
      status.textContent = file.name && !file.name.startsWith("clipboard.") ? file.name : t("Изображение из буфера");
    });
    const node = el("div", { class: "photo-picker" }, [
      el("span", { class: "small" }, caption),
      el("div", { class: "paste-row" }, [
        input,
        el("button", {
          class: "ghost",
          type: "button",
          onclick: async () => {
            try {
              putPhotoFile(input, await readClipboardImage());
            } catch (error) {
              status.textContent = error.message;
            }
          },
        }, t("Из буфера")),
        preview,
      ]),
      status,
    ]);
    return { input: input, node: node };
  }

  function photoInputForPaste() {
    const active = document.activeElement;
    const form = active && active.closest && active.closest("form.composer");
    if (form) return form.querySelector("input[type=file]");
    return document.querySelector(".composer input[type=file]");
  }

  let photoBusy = false;

  // The card may be being edited while the photo is saved: only the photo,
  // its description and the history are redrawn, never the form.
  async function saveCardPhoto(file, turn) {
    const number = state.selected;
    if (!number || photoBusy) return;
    const status = document.querySelector("#detail .photo-status");
    photoBusy = true;
    if (status) status.textContent = t("Сохраняю фотографию…");
    try {
      const saved = await uploadPhoto(number, file, turn);
      if (state.selected !== number) return;
      if (state.detail && state.detail.number === saved.number) {
        state.detail.photo_url = saved.photo_url;
        state.detail.thumb_url = saved.thumb_url;
        state.detail.has_photo = true;
        state.detail.version = saved.version;
        state.detail.updated_at = saved.updated_at;
        state.detail.updated_by = saved.updated_by;
        state.detail.hidden_text = saved.hidden_text || "";
      }
      const frame = document.querySelector("#detail .frame");
      if (frame && saved.photo_url) {
        frame.replaceChildren(el("button", {
          type: "button",
          onclick: () => openOriginal(state.detail),
        }, [
          el("img", { src: saved.photo_url, alt: t("Коробка {number}", { number: saved.number }) }),
        ]));
      }
      refreshRecognition();
      const savedMessage = saved.recognition_pending
        ? t("Фотография сохранена, распознавание запущено")
        : t("Фотография сохранена");
      if (status) status.textContent = savedMessage;
      toast(savedMessage);
      if (saved.recognition_pending) {
        state.awaitRecognition = number;
        refreshRecognition();
        watchRecognition(number);
      }
      await reloadHistory(number);
      await loadBoxes(false);
    } catch (error) {
      if (status) status.textContent = error.message;
      toast(error.message);
    } finally {
      photoBusy = false;
    }
  }

  // A new photo is laid horizontally; a turned one keeps its description.
  // The saved photo is read back through /media, turned and saved again.
  async function turnCardPhoto(turn) {
    const card = state.detail;
    if (!card || !card.photo_url || photoBusy) return;
    const status = document.querySelector("#detail .photo-status");
    if (status) status.textContent = t("Поворачиваю фотографию…");
    try {
      const reply = await fetch(card.photo_url, { credentials: "same-origin" });
      if (!reply.ok) throw new Error(t("Не удалось подготовить фотографию"));
      const blob = await reply.blob();
      await saveCardPhoto(new File([blob], "photo.jpg", { type: "image/jpeg" }), turn);
    } catch (error) {
      if (status) status.textContent = error.message;
      toast(error.message);
    }
  }

  async function uploadPhoto(number, file, turn) {
    const kind = imageKind(file);
    if (!kind) throw new Error(t("Нужна фотография JPEG, PNG или WebP"));
    if (file.size > 40 * 1024 * 1024) throw new Error(t("Файл больше 40 МБ"));
    const view = await encodeJpeg(file, 2560, 0.82, turn === undefined ? "auto" : turn);
    const thumb = await encodeJpeg(file, 1280, 0.8, turn === undefined ? "auto" : turn);
    const signed = await api("/boxes/" + encodeURIComponent(number) + "/photo", {
      method: "POST",
      body: { content_type: "image/jpeg" },
    });
    await postFile(signed.original, new File([view], "photo.jpg", { type: "image/jpeg" }));
    await postFile(signed.thumb, new File([thumb], "thumb.jpg", { type: "image/jpeg" }));
    return api("/boxes/" + encodeURIComponent(number) + "/photo/complete", {
      method: "POST",
      body: { original_key: signed.original.key, thumb_key: signed.thumb.key, keep_description: turn !== undefined },
    });
  }

  function languagePicker() {
    return el("select", {
      class: "lang-select",
      "aria-label": t("Язык"),
      onchange: (event) => switchLanguage(event.target.value),
    }, I18n.languages.map(([code, name]) => el("option", { value: code, selected: code === I18n.lang ? "selected" : null }, name)));
  }

  // The page is built in the chosen language, so switching reloads it.
  function switchLanguage(code) {
    if (code === I18n.lang) return;
    I18n.setLang(code);
    window.location.reload();
  }

  function showLogin(message) {
    const error = el("p", { class: "error" }, message || "");
    const demo = config.demo || {};
    const email = el("input", { type: "email", autocomplete: "username", required: "required", value: demo.email || "" });
    const password = el("input", { type: "password", autocomplete: "current-password", required: "required", value: demo.password || "" });
    const form = el("form", {
      onsubmit: (event) => {
        event.preventDefault();
        signIn(email.value.trim(), password.value, error);
      },
    }, [
      el("label", {}, [t("Почта"), email]),
      el("label", {}, [t("Пароль"), password]),
      el("button", { class: "primary", type: "submit" }, t("Войти")),
      error,
    ]);
    root.replaceChildren(el("main", { class: "login" }, [
      el("section", { class: "login-card" }, [
        el("img", { class: "login-mark", src: "/favicon.svg", alt: "" }),
        el("h1", {}, t("Инвентарь коробок")),
        demo.email ? el("p", { class: "demo-note" }, [
          t("Демо: {email} / {password}.", { email: demo.email, password: demo.password }),
          demo.reset ? " " + t("Через {hours} ч после изменений все данные и пользователи стираются.", { hours: demo.reset }) : "",
        ]) : null,
        form,
        el("div", { class: "login-lang" }, [
          el("a", { href: REPOSITORY, rel: "noopener" }, t("Исходный код на GitHub")),
          languagePicker(),
        ]),
      ]),
    ]));
  }

  function showNewPassword(user, attributes, message) {
    const error = el("p", { class: "error" }, message || "");
    const password = el("input", { type: "password", autocomplete: "new-password", required: "required", minlength: "12" });
    root.replaceChildren(el("main", { class: "login" }, [
      el("section", { class: "login-card" }, [
        el("h1", {}, t("Новый пароль")),
        el("p", { class: "lede" }, t("Временный пароль нужно сменить перед входом.")),
        el("form", {
          onsubmit: (event) => {
            event.preventDefault();
            user.completeNewPasswordChallenge(password.value, {}, {
              onSuccess: () => boot(),
              onFailure: (err) => { error.textContent = authMessage(err); },
              totpRequired: () => showTotp(user),
            });
          },
        }, [
          el("label", {}, [t("Новый пароль"), password]),
          el("button", { class: "primary", type: "submit" }, t("Сохранить и войти")),
          error,
        ]),
      ]),
    ]));
  }

  // A user with an authenticator app is asked for its code after the password.
  // Cognito gives three minutes for it; after that the password is asked again.
  function showTotp(user) {
    const error = el("p", { class: "error", role: "alert" });
    const code = el("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}", maxlength: "6", required: true });
    root.replaceChildren(el("main", { class: "login" }, [
      el("section", { class: "login-card" }, [
        el("h1", {}, t("Код из приложения")),
        el("p", { class: "lede" }, t("Введите шестизначный код из приложения-аутентификатора.")),
        el("form", {
          onsubmit: (event) => {
            event.preventDefault();
            user.sendMFACode(code.value.trim(), {
              onSuccess: () => boot(),
              onFailure: (err) => {
                if ((err && (err.code || err.name)) === "NotAuthorizedException") {
                  showLogin(t("Время на ввод кода вышло. Войдите ещё раз."));
                  return;
                }
                error.textContent = authMessage(err);
                code.value = "";
                code.focus();
              },
            }, "SOFTWARE_TOKEN_MFA");
          },
        }, [
          el("label", {}, [t("Код"), code]),
          el("button", { class: "primary", type: "submit" }, t("Войти")),
          error,
        ]),
        el("button", { type: "button", class: "link-button", onclick: () => showLogin() }, t("Назад")),
      ]),
    ]));
    code.focus();
  }

  function signIn(email, password, errorNode) {
    const user = new window.AmazonCognitoIdentity.CognitoUser({ Username: email, Pool: userPool() });
    user.authenticateUser(new window.AmazonCognitoIdentity.AuthenticationDetails({
      Username: email,
      Password: password,
    }), {
      onSuccess: () => boot(),
      onFailure: (error) => { errorNode.textContent = authMessage(error); },
      newPasswordRequired: (attributes) => showNewPassword(user, attributes),
      totpRequired: () => showTotp(user),
    });
  }

  function signOut() {
    stopSavers();
    const user = pool && pool.getCurrentUser();
    if (user) user.signOut();
    clearTimeout(refreshTimer);
    showLogin();
  }

  function boxPath(number) {
    return "/box/" + encodeURIComponent(number);
  }

  function numberFromLocation() {
    let path = location.pathname || "/";
    try { path = decodeURIComponent(path); } catch (error) { return null; }
    if (path.length > 1) path = path.replace(/\/+$/, "");
    const match = path.match(/^\/box\/([^/]+)$/);
    return match ? match[1] : null;
  }

  // Shortcuts: ⌘Enter (Ctrl+Enter) saves the card or creates the box; I, J and
  // L sit like arrow keys: I edits the open card, J opens the previous box of
  // the list and L the next one. Esc leaves editing, asking first if anything
  // was changed, and then closes the card.
  const SAVE_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌘Enter" : "Ctrl+Enter";

  function plainClick(event) {
    return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  }

  function setRoute(number, mode) {
    const path = number ? boxPath(number) : "/";
    document.title = number ? t("Коробка {number} — Инвентарь", { number }) : t("Инвентарь коробок");
    if (location.pathname === path || mode === "none") return;
    if (mode === "replace") history.replaceState(null, "", path);
    else history.pushState(null, "", path);
  }

  function followLink(event, action) {
    if (!plainClick(event)) return;
    event.preventDefault();
    action();
  }

  function renderApp() {
    const search = el("input", {
      type: "search",
      placeholder: t("Поиск по номеру, описанию и содержимому"),
      value: state.query,
      oninput: (event) => {
        state.query = event.target.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadBoxes(false), 250);
      },
    });
    const inHistory = el("label", { class: "search-history", title: t("Искать и в прежних версиях содержимого и описаний фото") }, [
      el("input", {
        type: "checkbox",
        onchange: (event) => {
          state.searchHistory = event.target.checked;
          if (state.query.trim()) loadBoxes(false);
        },
      }),
      t("в истории"),
    ]);
    inHistory.querySelector("input").checked = state.searchHistory;
    root.replaceChildren(el("div", { class: "app" }, [
      el("header", { class: "top" }, [
        el("a", {
          class: "brand",
          href: "/",
          onclick: (event) => followLink(event, closeDetail),
        }, [
          el("img", { class: "brand-mark", src: "/favicon.svg", alt: "" }),
          el("strong", {}, t("Коробки")),
          el("span", {}, t("инвентарь")),
        ]),
        el("div", { class: "search" }, [search, inHistory]),
        el("div", { class: "seg" }, [
          el("button", { type: "button", class: state.mode === "list" ? "active" : "", onclick: () => setMode("list") }, t("Список")),
          el("button", { type: "button", class: state.mode === "photos" ? "active" : "", onclick: () => setMode("photos") }, t("Фото")),
        ]),
        el("div", { class: "who" }, [
          el("span", {}, state.email),
          el("button", { class: "icon-button", type: "button", onclick: () => showSettings() }, t("Настройки")),
          el("button", { class: "icon-button", type: "button", onclick: async () => { await flushDrafts(); signOut(); } }, t("Выйти")),
        ]),
      ]),
      el("div", { class: "workspace" }, [
        el("section", { class: "catalog", id: "catalog" }),
        columnSplitter(),
        el("aside", { class: "detail is-empty", id: "detail" }),
      ]),
    ]));
    applyListWidth(savedListWidth());
    renderCatalog();
    renderDetail();
  }

  // The list column is as wide as it was dragged to, with a card open or not;
  // the width stays in this browser. A double click (or Home) goes back to
  // the default, the arrow keys move it by steps.
  const LIST_WIDTH_KEY = "inventory-list-width";
  const LIST_MIN = 220;

  function savedListWidth() {
    try {
      const value = parseInt(window.localStorage.getItem(LIST_WIDTH_KEY), 10);
      return value >= LIST_MIN ? value : null;
    } catch (error) {
      return null;
    }
  }

  function applyListWidth(width) {
    const workspace = document.querySelector(".workspace");
    if (!workspace) return;
    if (width) workspace.style.setProperty("--list-width", width + "px");
    else workspace.style.removeProperty("--list-width");
  }

  function saveListWidth(width) {
    applyListWidth(width);
    try {
      if (width) window.localStorage.setItem(LIST_WIDTH_KEY, String(width));
      else window.localStorage.removeItem(LIST_WIDTH_KEY);
    } catch (error) {
      // Kept for this page only.
    }
  }

  function columnSplitter() {
    const list = () => document.getElementById("catalog");
    const clamp = (width) => {
      const workspace = document.querySelector(".workspace");
      const max = workspace ? workspace.clientWidth - 400 : width;
      return Math.round(Math.max(LIST_MIN, Math.min(width, max)));
    };
    let start = null;
    return el("div", {
      class: "splitter",
      role: "separator",
      tabindex: "0",
      "aria-orientation": "vertical",
      "aria-label": t("Ширина списка"),
      title: t("Перетащите, чтобы изменить ширину; двойной щелчок вернёт обычную"),
      onpointerdown: (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        start = { x: event.clientX, width: list().getBoundingClientRect().width };
        event.currentTarget.setPointerCapture(event.pointerId);
        document.body.classList.add("resizing");
      },
      onpointermove: (event) => {
        if (start) applyListWidth(clamp(start.width + event.clientX - start.x));
      },
      onpointerup: (event) => {
        if (!start) return;
        const width = clamp(start.width + event.clientX - start.x);
        start = null;
        document.body.classList.remove("resizing");
        saveListWidth(width);
      },
      onpointercancel: () => {
        start = null;
        document.body.classList.remove("resizing");
        applyListWidth(savedListWidth());
      },
      ondblclick: () => saveListWidth(null),
      onkeydown: (event) => {
        const step = event.shiftKey ? 80 : 20;
        const width = list().getBoundingClientRect().width;
        if (event.key === "ArrowLeft") saveListWidth(clamp(width - step));
        else if (event.key === "ArrowRight") saveListWidth(clamp(width + step));
        else if (event.key === "Home") saveListWidth(null);
        else return;
        event.preventDefault();
      },
    });
  }

  function setMode(mode) {
    state.mode = mode;
    renderApp();
  }

  function renderCatalog() {
    const catalog = document.getElementById("catalog");
    if (!catalog) return;
    if (!document.getElementById("catalog-head")) {
      catalog.replaceChildren(
        el("div", { class: "toolbar", id: "catalog-head" }),
        el("div", { id: "composer-slot" }),
        el("div", { id: "catalog-body" })
      );
    }
    document.getElementById("catalog-head").replaceChildren(
      el("h2", {}, state.query ? t("Найдено") : t("Все коробки")),
      el("span", { class: "muted small" }, state.items.length ? String(state.items.length) : ""),
      el("select", {
        class: "sort-select",
        "aria-label": t("Сортировка"),
        onchange: (event) => setSort(event.target.value),
      }, [
        ["number", t("По индексу")],
        ["name", t("По имени")],
        ["updated", t("Сначала изменённые")],
        ["created", t("Сначала новые")],
      ].map(([value, label]) => el("option", { value, selected: state.sort === value ? "selected" : null }, label))),
      el("button", { class: "primary", type: "button", onclick: toggleComposer }, composerOpen
        ? t("Скрыть форму")
        : [t("Новая коробка"), state.newDraft ? el("span", { class: "draft-mark" }, t("черновик")) : null])
    );
    const slot = document.getElementById("composer-slot");
    if (!composerOpen) slot.replaceChildren();
    else if (!slot.querySelector("form")) {
      slot.replaceChildren(composerNode());
      slot.querySelectorAll("textarea").forEach(fitHeight);
    }
    const body = state.loading
      ? el("p", { class: "muted" }, t("Загрузка…"))
      : state.items.length
        ? (state.mode === "photos" ? renderGallery() : renderList())
        : el("div", { class: "empty" }, [
          el("h3", {}, state.query ? t("Ничего не нашлось") : t("Пока пусто")),
          el("p", { class: "lede" }, state.query ? t("Попробуйте другое слово или номер.") : t("Добавьте первую коробку: номер, описание и фотографию.")),
        ]);
    const holder = document.getElementById("catalog-body");
    holder.replaceChildren(body);
    if (state.cursor) holder.append(el("button", { class: "ghost", type: "button", onclick: () => loadBoxes(true) }, t("Показать ещё")));
  }

  let composerOpen = false;

  // Hiding the new box form keeps what is typed in it as a draft.
  function toggleComposer() {
    if (composerOpen) keepComposer();
    composerOpen = !composerOpen;
    renderCatalog();
  }

  function keepComposer() {
    if (state.composerSaver) state.composerSaver.finish();
    state.composerSaver = null;
  }

  // Cancel (Esc) throws the typed text and its draft away, asking first.
  async function discardComposer() {
    const form = document.querySelector("form.composer");
    if (form && formHasText(form) && !window.confirm(t("Отменить несохранённые изменения?"))) return;
    const saver = state.composerSaver;
    state.composerSaver = null;
    composerOpen = false;
    renderCatalog();
    await discardDraft(null, saver);
  }

  function composerNode() {
    if (!composerOpen) return null;
    const kept = state.newDraft;
    const number = el("input", { required: "required", maxlength: "41", autocomplete: "off", value: kept ? kept.number : "" });
    const description = el("textarea", { maxlength: "4000" }, kept ? kept.description : "");
    const contents = el("textarea", { maxlength: "20000" }, kept ? kept.contents : "");
    const photo = photoPicker(t("Фотография"));
    const error = el("p", { class: "error" });
    // The photo is not part of the draft: it is only in this browser.
    const saver = draftSaver(null, () => {
      const values = { number: number.value, description: description.value, contents: contents.value };
      return Object.values(values).some((value) => value.trim()) ? values : null;
    });
    if (state.composerSaver) state.composerSaver.finish();
    state.composerSaver = saver;
    return el("form", {
      class: "composer",
      oninput: (event) => { if (event.target.type !== "file") saver.schedule(); },
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = "";
        const button = event.target.querySelector("button[type=submit]");
        button.disabled = true;
        // Creating the box deletes the draft; none may be sent after it.
        await saver.stop();
        let created = null;
        try {
          created = await api("/boxes", {
            method: "POST",
            body: {
              number: number.value.trim(),
              description: description.value,
              contents: contents.value,
            },
          });
          setDraft(null, null);
          if (state.composerSaver === saver) state.composerSaver = null;
          if (photo.input.files[0]) {
            button.textContent = t("Загрузка фотографии…");
            await uploadPhoto(created.number, photo.input.files[0]);
          }
          composerOpen = false;
          state.query = "";
          await loadBoxes(false);
          await openBox(created.number);
        } catch (err) {
          error.textContent = err.message;
          button.disabled = false;
          button.textContent = t("Создать");
          // Not created: the edits go on into the draft.
          if (!created) {
            saver.resume();
            saver.schedule();
          }
        }
      },
    }, [
      el("h3", {}, t("Новая коробка")),
      draftNote(kept),
      el("label", {}, [t("Номер"), number]),
      markdownField(t("Описание"), description, el("div", { class: "md" })),
      markdownField(t("Содержимое"), contents, el("div", { class: "md" })),
      photo.node,
      el("div", { class: "row-actions" }, [
        el("button", { class: "primary", type: "submit", title: SAVE_KEYS }, t("Создать")),
        el("button", { class: "ghost", type: "button", onclick: discardComposer }, t("Отмена")),
      ]),
      error,
    ]);
  }

  function renderList() {
    return el("div", { class: "list" }, state.items.map((item) => el("a", {
      class: "box-row" + (item.number === state.selected ? " selected" : ""),
      href: boxPath(item.number),
      onclick: (event) => followLink(event, () => openBox(item.number)),
    }, [
      photoSlot(item.thumb_url, item.number, "thumb", true),
      el("span", { class: "box-copy" }, listText(item)),
    ])));
  }

  function renderGallery() {
    return el("div", { class: "gallery" }, state.items.map((item, index) => el("div", { class: "tile" }, [
      el("button", {
        class: "photo",
        type: "button",
        onclick: () => (item.photo_url || item.thumb_url ? openLightbox(index) : openBox(item.number)),
      }, [photoSlot(item.thumb_url || item.photo_url, item.number, "frame", true)]),
      el("a", {
        class: "tile-link",
        href: boxPath(item.number),
        onclick: (event) => followLink(event, () => openBox(item.number)),
      }, [el("span", { class: "plate" }, item.number), " ", plainTitle(item.description) || t("Без описания")]),
    ])));
  }

  function photoSlot(url, number, className, lazy) {
    if (!url) return el("span", { class: className }, t("нет фото"));
    const image = { src: url, alt: t("Коробка {number}", { number }) };
    if (lazy) image.loading = "lazy";
    return el("span", { class: className }, [
      el("img", image),
    ]);
  }

  async function loadBoxes(append) {
    state.loading = !append && state.items.length === 0;
    renderCatalog();
    try {
      const params = new URLSearchParams();
      if (state.query.trim()) params.set("q", state.query.trim());
      if (state.query.trim() && state.searchHistory) params.set("history", "1");
      if (state.sort !== "number") params.set("sort", state.sort);
      if (append && state.cursor) params.set("cursor", state.cursor);
      const data = await api("/boxes?" + params.toString());
      // Searching the history, a box can come back on the next page again.
      const seen = new Set(append ? state.items.map((item) => item.number) : []);
      const fresh = data.items.filter((item) => !seen.has(item.number));
      state.items = append ? state.items.concat(fresh) : fresh;
      state.cursor = data.next_cursor;
      state.urlsExpireAt = data.urls_expire_at;
      scheduleRefresh();
    } catch (error) {
      toast(error.message);
    } finally {
      state.loading = false;
      renderCatalog();
      if (state.detail) refreshDetailPhoto();
    }
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    const when = state.urlsExpireAt ? new Date(state.urlsExpireAt).getTime() - Date.now() - 60000 : 12 * 60 * 1000;
    refreshTimer = setTimeout(() => loadBoxes(false), Math.max(when, 20000));
  }

  // The number and the name on one line; the rest of a longer description
  // below it.
  function listText(item) {
    const title = plainTitle(item.description);
    const rest = descriptionRest(item.description);
    const parts = [el("span", { class: "box-title" }, [
      el("span", { class: "plate" }, item.number),
      title ? el("strong", {}, title) : el("span", { class: "muted small" }, t("Без описания")),
    ])];
    if (rest) parts.push(markdownNode(rest, true));
    if (item.history_match) parts.push(el("span", { class: "history-match" }, t("найдено в истории")));
    if (state.drafts.has(item.number)) parts.push(el("span", { class: "draft-mark" }, t("черновик")));
    if (state.sort === "updated") parts.push(el("span", { class: "muted small" }, t("Изменена {when}", { when: formatWhen(item.updated_at) })));
    if (state.sort === "created") parts.push(el("span", { class: "muted small" }, t("Добавлена {when}", { when: formatWhen(item.created_at) })));
    return parts;
  }

  // Each opening gets a ticket; only the latest one may draw the card. Going
  // 2 → 3 → 2 quickly leaves the first answer for 2 in flight, and without the
  // ticket it would redraw the card over an edit started since.
  let openTicket = 0;

  // mode: how the address changes ("push", "replace", "none"); "reload"
  // redraws the card being edited with what the API has now.
  async function openBox(number, mode) {
    if (state.editing && state.selected === number && mode !== "reload") return;
    const ticket = ++openTicket;
    if (state.selected !== number) {
      keepEdit();
      state.editing = false;
      state.showHidden = false;
      state.historyOpen = false;
    }
    state.selected = number;
    setRoute(number, mode || "push");
    renderCatalog();
    const detail = document.getElementById("detail");
    if (detail) {
      detail.classList.remove("is-empty");
      detail.replaceChildren(el("p", { class: "muted" }, t("Открываю карточку…")));
    }
    try {
      const [card, history] = await Promise.all([
        api("/boxes/" + encodeURIComponent(number)),
        api("/boxes/" + encodeURIComponent(number) + "/history"),
      ]);
      if (ticket !== openTicket) return;
      state.detail = card;
      state.history = history.items || [];
      // A card with a draft opens being edited, with the draft's text.
      if (state.drafts.has(number)) state.editing = true;
      renderDetail();
    } catch (error) {
      if (ticket !== openTicket) return;
      state.detail = null;
      state.history = [];
      showMissingCard(number, error.message);
    }
  }

  function showMissingCard(number, message) {
    const detail = document.getElementById("detail");
    if (!detail) return;
    detail.classList.remove("is-empty");
    detail.replaceChildren(
      el("button", { class: "ghost back", type: "button", onclick: closeDetail }, t("К списку")),
      el("h2", {}, number),
      el("p", { class: "lede" }, message)
    );
  }

  function closeDetail() {
    keepEdit();
    state.selected = null;
    state.detail = null;
    state.history = [];
    state.editing = false;
    state.showHidden = false;
    state.historyOpen = false;
    state.awaitRecognition = null;
    clearTimeout(recognitionTimer);
    setRoute(null, "push");
    renderCatalog();
    renderDetail();
  }

  // The history is redrawn in place, so a card being edited keeps its text.
  async function reloadHistory(number) {
    try {
      const history = await api("/boxes/" + encodeURIComponent(number) + "/history");
      if (state.selected !== number) return;
      state.history = history.items || [];
      document.querySelector("#detail .history-block")?.replaceWith(historyBlock());
    } catch (error) {
      // The card keeps the history it has.
    }
  }

  function refreshRecognition() {
    const slot = document.querySelector("#detail .recognition-slot");
    if (slot && state.detail) slot.replaceChildren(...[recognitionControl(state.detail)].filter(Boolean));
  }

  let recognitionTimer = null;

  function watchRecognition(number) {
    clearTimeout(recognitionTimer);
    let tries = 0;
    const tick = async () => {
      if (state.selected !== number || state.awaitRecognition !== number) return;
      tries += 1;
      try {
        const fresh = await api("/boxes/" + encodeURIComponent(number));
        if (state.selected !== number) return;
        // Only the description is taken: recognition changes nothing else, and
        // redrawing the whole card would throw away an edit in progress.
        if (String(fresh.hidden_text || "").trim()) {
          state.awaitRecognition = null;
          if (state.detail && state.detail.number === number) state.detail.hidden_text = fresh.hidden_text;
          refreshRecognition();
          reloadHistory(number);
          return;
        }
      } catch (error) {
        return;
      }
      if (tries < 12) recognitionTimer = setTimeout(tick, 5000);
      else {
        state.awaitRecognition = null;
        refreshRecognition();
      }
    };
    recognitionTimer = setTimeout(tick, 5000);
  }

  function recognitionControl(card) {
    const hidden = String(card.hidden_text || "").trim();
    if (!hidden) {
      if (state.awaitRecognition === card.number) return el("p", { class: "muted small" }, t("Распознавание…"));
      return null;
    }
    return el("div", { class: "hidden-text" }, [
      el("button", {
        class: "ghost tiny",
        type: "button",
        onclick: () => {
          state.showHidden = !state.showHidden;
          refreshRecognition();
        },
      }, state.showHidden ? t("Скрыть") : t("Распознавание")),
      state.showHidden ? markdownNode(hidden) : null,
    ].filter(Boolean));
  }

  function renderDetail() {
    const node = document.getElementById("detail");
    if (!node) return;
    const card = state.detail;
    if (!card || card.number !== state.selected) {
      node.classList.add("is-empty");
      node.replaceChildren(
        el("h2", {}, t("Карточка")),
        el("p", { class: "lede" }, t("Выберите коробку в списке или откройте фотографию."))
      );
      return;
    }
    node.classList.remove("is-empty");
    const fileInput = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (file) saveCardPhoto(file);
    });
    const image = card.photo_url
      ? el("button", { type: "button", onclick: () => openOriginal(card) }, [
        el("img", { src: card.photo_url, alt: t("Коробка {number}", { number: card.number }) }),
      ])
      : el("span", { class: "muted" }, t("Фотографии пока нет"));
    const tools = el("div", { class: "detail-tools" }, [
      state.editing ? null : el("button", {
        class: "primary",
        type: "button",
        title: "I",
        onclick: startEditing,
      }, t("Редактировать")),
      el("button", {
        class: "ghost",
        type: "button",
        title: t("Закрыть карточку; несохранённый текст останется черновиком"),
        onclick: closeDetail,
      }, t("Закрыть")),
    ]);
    const head = el("div", { class: "detail-head" }, [
      el("span", { class: "plate" }, card.number),
      el("div", {}, [
        el("h2", {}, plainTitle(card.description) || t("Без описания")),
        el("div", { class: "link-line" }, [
          el("a", {
            class: "card-link",
            href: boxPath(card.number),
            onclick: (event) => followLink(event, () => {}),
          }, boxPath(card.number)),
          el("button", {
            class: "copy",
            type: "button",
            title: t("Скопировать ссылку"),
            "aria-label": t("Скопировать ссылку"),
            onclick: async () => {
              const url = location.origin + boxPath(card.number);
              try {
                await navigator.clipboard.writeText(url);
                toast(t("Ссылка скопирована"));
              } catch (copyError) {
                toast(url);
              }
            },
          }, [copyIcon()]),
        ]),
        el("p", { class: "muted small" }, t("Обновил {who} · {when}", { who: card.updated_by || "—", when: formatWhen(card.updated_at) })),
      ]),
    ]);
    const frame = el("div", { class: "frame" }, image);
    // The photo description, redrawn on its own when recognition finishes.
    const recognition = el("div", { class: "recognition-slot" }, [recognitionControl(card)].filter(Boolean));
    const photoActions = el("div", { class: "photo-actions" }, [
      el("button", {
        class: "primary",
        type: "button",
        onclick: async () => {
          try {
            await saveCardPhoto(await readClipboardImage());
          } catch (pasteError) {
            const status = document.querySelector("#detail .photo-status");
            if (status) status.textContent = pasteError.message;
          }
        },
      }, t("Вставить и сохранить")),
      el("label", { class: "ghost file-label" }, [t("Файл"), fileInput]),
      card.photo_url ? el("button", {
        class: "ghost",
        type: "button",
        title: t("Повернуть против часовой стрелки"),
        "aria-label": t("Повернуть против часовой стрелки"),
        onclick: () => turnCardPhoto(-90),
      }, "↺") : null,
      card.photo_url ? el("button", {
        class: "ghost",
        type: "button",
        title: t("Повернуть по часовой стрелке"),
        "aria-label": t("Повернуть по часовой стрелке"),
        onclick: () => turnCardPhoto(90),
      }, "↻") : null,
      el("span", { class: "photo-status muted small" }, t("⌘V тоже сохраняет фотографию сразу")),
    ].filter(Boolean));
    // On a wide card the photo and the text stand side by side.
    const body = (media, text) => el("div", { class: "card-body" }, [
      el("div", { class: "card-media" }, media),
      el("div", { class: "card-text" }, text),
    ]);
    if (!state.editing) {
      const description = String(card.description || "");
      const formattedDescription = description.trim() && description.trim() !== plainTitle(description)
        ? markdownNode(description)
        : null;
      node.replaceChildren(
        el("div", { class: "detail-top" }, [head, tools]),
        body([frame, recognition], [formattedDescription, markdownNode(card.contents || "")].filter(Boolean)),
        historyBlock()
      );
      return;
    }
    // A form drawn again takes the text its draft has now.
    if (state.editSaver) state.editSaver.finish();
    const kept = state.drafts.get(card.number);
    const description = el("textarea", { maxlength: "4000", rows: "3" }, kept ? kept.description : card.description || "");
    const contents = el("textarea", { maxlength: "20000", rows: "8" }, kept ? kept.contents : card.contents || "");
    const note = el("input", { maxlength: "500", placeholder: t("Зачем поменяли содержимое"), value: kept ? kept.note : "" });
    const error = el("p", { class: "error" });
    // The draft remembers the version of the card it began from.
    const base = kept && kept.version ? kept.version : card.version;
    const saver = draftSaver(card.number, () => (description.value !== (card.description || "") || contents.value !== (card.contents || "") || note.value.trim()
      ? { description: description.value, contents: contents.value, note: note.value, version: base }
      : null));
    state.editSaver = saver;
    const form = el("form", {
      class: "stack",
      oninput: (event) => { if (event.target.type !== "file") saver.schedule(); },
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = "";
        // Saving deletes the draft; none may be sent after it.
        await saver.stop();
        try {
          const saved = await api("/boxes/" + encodeURIComponent(card.number), {
            method: "PATCH",
            body: {
              description: description.value,
              contents: contents.value,
              note: note.value,
              version: card.version,
            },
          });
          setDraft(card.number, null);
          if (state.editSaver === saver) state.editSaver = null;
          state.editing = false;
          state.detail = saved;
          await openBox(card.number);
          await loadBoxes(false);
          toast(t("Карточка сохранена"));
        } catch (err) {
          error.textContent = err.message;
          saver.resume();
          // The card changed elsewhere: it is drawn again with the draft.
          if (err.status === 409) {
            saver.flush();
            openBox(card.number, "reload");
          } else saver.schedule();
        }
      },
    }, [
      el("label", {}, [t("Описание"), description]),
      el("label", {}, [t("Содержимое, можно с markdown"), contents]),
      el("label", {}, [t("Комментарий к изменению содержимого"), note]),
      el("div", { class: "row-actions" }, [
        el("button", { class: "primary", type: "submit", title: SAVE_KEYS }, t("Сохранить")),
        el("button", {
          class: "ghost",
          type: "button",
          onclick: discardEdit,
        }, t("Отмена")),
        el("button", {
          class: "danger",
          type: "button",
          onclick: async () => {
            if (!window.confirm(t("Удалить коробку {number}? Её можно будет восстановить из корзины в настройках.", { number: card.number }))) return;
            try {
              await saver.stop();
              await api("/boxes/" + encodeURIComponent(card.number), { method: "DELETE" });
              // The API deletes the draft with the box.
              setDraft(card.number, null);
              state.editSaver = null;
              state.editing = false;
              closeDetail();
              await loadBoxes(false);
              toast(t("Коробка {number} в корзине", { number: card.number }));
            } catch (err) {
              error.textContent = err.message;
            }
          },
        }, t("Удалить")),
      ]),
      error,
    ]);
    form.prepend(draftNote(kept, card));
    node.replaceChildren(el("div", { class: "detail-top" }, [head, tools]), body([frame, photoActions, recognition], [form]), historyBlock());
    [description, contents].forEach(fitHeight);
  }

  function refreshDetailPhoto() {
    const card = state.items.find((item) => item.number === state.selected);
    const image = document.querySelector("#detail .frame img");
    if (card && image && card.photo_url) image.src = card.photo_url;
  }

  function safeUrl(url) {
    if (/^https?:\/\//i.test(url)) return url;
    if (/^mailto:/i.test(url)) return url;
    return "";
  }

  function appendBreaks(parent, text) {
    String(text).split("\n").forEach((part, index) => {
      if (index) parent.append(document.createElement("br"));
      if (part) parent.append(document.createTextNode(part));
    });
  }

  function appendInline(parent, text, compact) {
    const pattern = /(`[^`\n]+`)|(\[[^\]\n]+\]\([^)\s]+\))|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\n]+\*|_[^_\n]+_)/g;
    const source = String(text);
    let last = 0;
    let match;
    while ((match = pattern.exec(source))) {
      if (match.index > last) appendBreaks(parent, source.slice(last, match.index));
      const token = match[0];
      if (token.startsWith("`")) {
        parent.append(el("code", {}, token.slice(1, -1)));
      } else if (token.startsWith("[")) {
        const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
        const href = link && safeUrl(link[2]);
        if (href && !compact) {
          parent.append(el("a", { href: href, target: "_blank", rel: "noopener noreferrer" }, link[1]));
        } else if (link) {
          appendInline(parent, link[1], compact);
        } else {
          appendBreaks(parent, token);
        }
      } else if (token.startsWith("**") || token.startsWith("__")) {
        const strong = el("strong");
        appendInline(strong, token.slice(2, -2), compact);
        parent.append(strong);
      } else {
        const em = el("em");
        appendInline(em, token.slice(1, -1), compact);
        parent.append(em);
      }
      last = match.index + token.length;
    }
    if (last < source.length) appendBreaks(parent, source.slice(last));
  }

  function renderMarkdown(source, compact) {
    const root = document.createDocumentFragment();
    const lines = String(source || "").replace(/\r\n/g, "\n").split("\n");
    let index = 0;
    let paragraph = [];

    function flushParagraph() {
      if (!paragraph.length) return;
      const node = el("p");
      appendInline(node, paragraph.join("\n"), compact);
      root.append(node);
      paragraph = [];
    }

    while (index < lines.length) {
      const line = lines[index];
      if (/^```/.test(line)) {
        flushParagraph();
        const code = [];
        index += 1;
        while (index < lines.length && !/^```/.test(lines[index])) {
          code.push(lines[index]);
          index += 1;
        }
        root.append(el("pre", {}, [el("code", {}, code.join("\n"))]));
        index += 1;
        continue;
      }
      const heading = /^(#{1,3})\s+(.*)$/.exec(line);
      if (heading) {
        flushParagraph();
        const node = el("h" + (heading[1].length + 2));
        appendInline(node, heading[2], compact);
        root.append(node);
        index += 1;
        continue;
      }
      if (/^>\s?/.test(line)) {
        flushParagraph();
        const quote = [];
        while (index < lines.length && /^>\s?/.test(lines[index])) {
          quote.push(lines[index].replace(/^>\s?/, ""));
          index += 1;
        }
        const node = el("blockquote");
        appendInline(node, quote.join("\n"), compact);
        root.append(node);
        continue;
      }
      if (/^\s*[-*]\s+/.test(line)) {
        flushParagraph();
        const list = el("ul");
        while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
          const item = el("li");
          appendInline(item, lines[index].replace(/^\s*[-*]\s+/, ""), compact);
          list.append(item);
          index += 1;
        }
        root.append(list);
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        flushParagraph();
        const list = el("ol");
        while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
          const item = el("li");
          appendInline(item, lines[index].replace(/^\s*\d+\.\s+/, ""), compact);
          list.append(item);
          index += 1;
        }
        root.append(list);
        continue;
      }
      if (line.trim() === "") {
        flushParagraph();
        index += 1;
        continue;
      }
      paragraph.push(line);
      index += 1;
    }
    flushParagraph();
    return root;
  }

  function markdownNode(text, compact) {
    const node = el("div", { class: compact ? "md md-compact" : "md" });
    fillMarkdown(node, text, compact);
    return node;
  }

  function fillMarkdown(node, text, compact) {
    if (!String(text || "").trim()) {
      node.replaceChildren(el("p", { class: "muted" }, t("Ничего не написано")));
      return;
    }
    node.replaceChildren(renderMarkdown(text, compact));
  }

  // What follows the first written line, which plainTitle makes the name.
  function descriptionRest(text) {
    const lines = String(text || "").split("\n");
    const first = lines.findIndex((line) => line.trim());
    return first === -1 ? "" : lines.slice(first + 1).join("\n").trim();
  }

  function plainTitle(text) {
    const line = String(text || "").split("\n").map((part) => part.trim()).find(Boolean) || "";
    return line
      .replace(/^#{1,6}\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`]/g, "")
      .trim();
  }

  // A text field as tall as its text, growing while it is typed. It has to be
  // in the page to be measured; the CSS keeps a few lines at least.
  function fitHeight(field) {
    if (!field.dataset.fits) {
      field.dataset.fits = "1";
      field.addEventListener("input", () => fitHeight(field));
    }
    // Shrinking the field for a moment must not scroll the card or the page.
    const card = field.closest("#detail");
    const [cardTop, pageTop] = [card ? card.scrollTop : 0, window.scrollY];
    field.style.height = "auto";
    const border = field.offsetHeight - field.clientHeight;
    field.style.height = field.scrollHeight + border + "px";
    if (card) card.scrollTop = cardTop;
    window.scrollTo(window.scrollX, pageTop);
  }

  function markdownField(label, field, preview) {
    field.addEventListener("input", () => fillMarkdown(preview, field.value));
    fillMarkdown(preview, field.value);
    return el("div", { class: "md-field" }, [
      el("label", {}, [label, field]),
      preview,
    ]);
  }

  // The API writes this note itself when a box is created; people's own notes
  // stay as they were typed.
  function historyNote(note) {
    if (note === "Создание коробки") return t("Создание коробки");
    if (note === "Повторное распознавание") return t("Повторное распознавание");
    if (note === "Поворот") return t("Поворот");
    return note;
  }

  // Only administrators see the button; the API checks it again. The history
  // is redrawn in place, so a card being edited keeps what was typed.
  async function deleteHistoryEntry(item) {
    const number = state.selected;
    if (!number || !window.confirm(t("Удалить эту запись из истории? Вернуть её будет нельзя."))) return;
    try {
      await api("/boxes/" + encodeURIComponent(number) + "/history/" + encodeURIComponent(item.id), { method: "DELETE" });
    } catch (error) {
      toast(error.message);
      return;
    }
    if (state.selected !== number) return;
    state.history = state.history.filter((entry) => entry.id !== item.id);
    document.querySelector("#detail .history-block")?.replaceWith(historyBlock());
    toast(t("Запись удалена из истории"));
  }

  // The history is folded away until asked for; it stays open while the same
  // card is shown.
  function historyBlock() {
    const block = el("details", {
      class: "history-block",
      ontoggle: () => { state.historyOpen = block.open; },
    }, [
      el("summary", {}, [
        el("h3", {}, t("История изменений")),
        state.history.length ? el("span", { class: "muted small" }, String(state.history.length)) : null,
      ]),
      renderHistory(),
    ]);
    block.open = state.historyOpen;
    return block;
  }

  function historyPhoto(photo, thumb) {
    if (!thumb) return el("p", { class: "muted small" }, t("нет фото"));
    return el("a", { class: "history-photo", href: photo || thumb, target: "_blank", rel: "noopener" }, [
      el("img", { src: thumb, alt: t("Фотография"), loading: "lazy" }),
    ]);
  }

  function renderHistory() {
    if (!state.history.length) return el("p", { class: "muted small" }, t("Изменений ещё не было."));
    return el("div", { class: "history" }, state.history.map((item) => el("article", { class: "event" }, [
      el("div", { class: "event-head" }, [
        el("strong", {}, formatWhen(item.at)),
        state.admin && item.id
          ? el("button", { class: "ghost tiny", type: "button", onclick: () => deleteHistoryEntry(item) }, t("Удалить"))
          : null,
      ]),
      el("span", { class: "muted small" }, [
        item.field === "hidden_text" ? t("Описание фото") : item.field === "photo" ? t("Фотография") : t("Содержимое"),
        " · ",
        item.by || "—",
        item.note ? " · " + historyNote(item.note) : "",
      ]),
      item.field === "photo"
        ? el("div", { class: "diff" }, [
          el("div", {}, [el("span", { class: "muted small" }, t("Было")), historyPhoto(item.before_photo_url, item.before_thumb_url)]),
          el("div", {}, [el("span", { class: "muted small" }, t("Стало")), historyPhoto(item.after_photo_url, item.after_thumb_url)]),
        ])
        : el("div", { class: "diff" }, [
          el("div", {}, [el("span", { class: "muted small" }, t("Было")), markdownNode(item.before)]),
          el("div", {}, [el("span", { class: "muted small" }, t("Стало")), markdownNode(item.after)]),
        ]),
    ])));
  }

  function photoItems() {
    return state.items.filter((item) => item.photo_url || item.thumb_url);
  }

  function openLightbox(index) {
    const item = state.items[index];
    if (!item) return;
    const photos = photoItems();
    const photoIndex = photos.findIndex((candidate) => candidate.number === item.number);
    state.lightbox = photoIndex === -1 ? 0 : photoIndex;
    renderLightbox();
  }

  function openOriginal(card) {
    const photos = photoItems();
    let photoIndex = photos.findIndex((item) => item.number === card.number);
    if (photoIndex === -1) {
      photos.unshift(card);
      photoIndex = 0;
    }
    state.lightbox = photoIndex;
    renderLightbox();
  }

  function renderLightbox() {
    document.querySelector(".lightbox")?.remove();
    const photos = photoItems();
    const item = photos[state.lightbox];
    if (!item) return;
    const overlay = el("div", { class: "lightbox" }, [
      el("header", {}, [
        el("strong", {}, item.number + (plainTitle(item.description) ? " — " + plainTitle(item.description) : "")),
        el("button", { class: "icon-button", type: "button", onclick: closeLightbox }, t("Закрыть")),
      ]),
      el("img", { src: item.photo_url || item.thumb_url, alt: t("Коробка {number}", { number: item.number }) }),
      el("footer", {}, [
        el("button", { class: "icon-button", type: "button", onclick: () => stepLightbox(-1) }, t("Предыдущая")),
        el("button", { class: "ghost", type: "button", onclick: () => openBox(item.number).then(closeLightbox) }, t("Открыть карточку")),
        el("button", { class: "icon-button", type: "button", onclick: () => stepLightbox(1) }, t("Следующая")),
      ]),
    ]);
    document.body.append(overlay);
  }

  function stepLightbox(delta) {
    const photos = photoItems();
    if (!photos.length) return;
    state.lightbox = (state.lightbox + delta + photos.length) % photos.length;
    renderLightbox();
  }

  function closeLightbox() {
    state.lightbox = -1;
    document.querySelector(".lightbox")?.remove();
  }

  function changePassword(oldPassword, newPassword) {
    return new Promise((resolve, reject) => {
      const user = userPool().getCurrentUser();
      if (!user) return reject(sessionExpired());
      user.getSession((sessionError) => {
        if (sessionError) return reject(sessionError);
        user.changePassword(oldPassword, newPassword, (changeError) => {
          if (changeError) reject(changeError);
          else resolve();
        });
      });
    });
  }

  // Authenticator app (TOTP). Cognito keeps the secret; the page shows it
  // once as a QR code while the app is being connected.

  function signedInUser() {
    return new Promise((resolve, reject) => {
      const user = userPool().getCurrentUser();
      if (!user) return reject(sessionExpired());
      user.getSession((error) => (error ? reject(error) : resolve(user)));
    });
  }

  function totpEnabled(user) {
    return new Promise((resolve, reject) => {
      user.getUserData((error, data) => {
        if (error) reject(error);
        else resolve((data.UserMFASettingList || []).includes("SOFTWARE_TOKEN_MFA"));
      }, { bypassCache: true });
    });
  }

  function newTotpSecret(user) {
    return new Promise((resolve, reject) => {
      user.associateSoftwareToken({ associateSecretCode: resolve, onFailure: reject });
    });
  }

  function verifyTotp(user, code) {
    return new Promise((resolve, reject) => {
      user.verifySoftwareToken(code, t("Инвентарь коробок"), { onSuccess: resolve, onFailure: reject });
    });
  }

  function setTotp(user, enabled) {
    return new Promise((resolve, reject) => {
      user.setUserMfaPreference(null, { Enabled: enabled, PreferredMfa: enabled }, (error) => (error ? reject(error) : resolve()));
    });
  }

  // The QR code is drawn as SVG from the qrcode-generator matrix, dark on
  // white in both themes so that phone cameras read it.
  // quiet: the white border in modules; 4 by the standard, labels use 2 to
  // give the code more room, the cut line keeps white around it.
  function qrCode(text, label, quiet = 4) {
    if (!window.qrcode) return null;
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const size = count + 2 * quiet;
    let d = "";
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) d += "M" + (col + quiet) + " " + (row + quiet) + "h1v1h-1z";
      }
    }
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 " + size + " " + size);
    svg.setAttribute("class", "qr");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label || t("QR-код для приложения-аутентификатора"));
    const back = document.createElementNS(ns, "rect");
    back.setAttribute("width", size);
    back.setAttribute("height", size);
    back.setAttribute("fill", "#fff");
    const dots = document.createElementNS(ns, "path");
    dots.setAttribute("d", d);
    dots.setAttribute("fill", "#000");
    dots.setAttribute("shape-rendering", "crispEdges");
    svg.append(back, dots);
    return svg;
  }

  // Settings -----------------------------------------------------------
  // Everyone changes their password, two-step sign-in, photo recognition and
  // language here. Administrators also manage users.

  const USER_STATUS = {
    CONFIRMED: t("Активен"),
    FORCE_CHANGE_PASSWORD: t("Ждёт первого входа"),
    RESET_REQUIRED: t("Нужен новый пароль"),
    UNCONFIRMED: t("Не подтверждён"),
  };

  async function showSettings(section) {
    try {
      applySession(await freshSession());
    } catch (error) {
      // Offline or signed out: show what the current session allows.
    }
    // The demo shares one administrator: a password or 2FA changed in Cognito
    // would lock out the next visitor, and the reset only follows changes made
    // through the API.
    const sections = config.demo ? [] : [["password", t("Пароль")], ["totp", t("Двухфакторная аутентификация")]];
    if (config.recognition) sections.push(["recognition", t("Распознавание")]);
    sections.push(["language", t("Язык")]);
    sections.push(["labels", t("Этикетки")]);
    sections.push(["trash", t("Корзина")]);
    if (state.admin) sections.push(["users", t("Пользователи")]);
    sections.push(["version", t("Версия")]);
    let current = sections.some(([key]) => key === section) ? section : sections[0][0];
    const body = el("div", { class: "settings-body" });
    const tabs = el("div", { class: "tabs", role: "tablist" });
    const wrap = el("div", { class: "dialog-wrap", onclick: (event) => { if (event.target === wrap) wrap.remove(); } }, [
      el("section", { class: "dialog wide", role: "dialog", "aria-modal": "true", "aria-label": t("Настройки") }, [
        el("header", { class: "dialog-head" }, [
          el("h2", {}, t("Настройки")),
          el("button", { class: "icon-button", type: "button", onclick: () => wrap.remove() }, t("Закрыть")),
        ]),
        tabs,
        body,
      ]),
    ]);
    function draw() {
      tabs.replaceChildren(...sections.map(([key, label]) => el("button", {
        type: "button",
        role: "tab",
        class: key === current ? "tab active" : "tab",
        "aria-selected": String(key === current),
        onclick: () => {
          current = key;
          draw();
        },
      }, label)));
      // A pane of its own for each draw: a section still loading when the tab
      // is pressed again or changed fills its old pane, which is off the page.
      const pane = el("div", { class: "settings-pane" });
      body.replaceChildren(pane);
      if (current === "language") languageSection(pane);
      else if (current === "version") versionSection(pane);
      else if (current === "users") usersSection(pane);
      else if (current === "labels") labelsSection(pane);
      else if (current === "trash") trashSection(pane);
      else if (current === "recognition") recognitionSection(pane, wrap);
      else if (current === "totp") totpSection(pane);
      else passwordSection(pane, wrap);
    }
    document.querySelector(".dialog-wrap")?.remove();
    document.body.append(wrap);
    draw();
  }

  // Labels for the boxes, printed on A4. The size, the font and what goes
  // under the QR code are chosen in the settings and kept in this browser.
  // The text takes the largest size that fits, measured in the page.
  const LABEL_KEY = "inventory-labels";
  // qr and text are sizes in mm; 0 means automatic.
  const LABEL_DEFAULTS = { width: 30, height: 50, font: "mono", number: true, name: false, qr: 0, text: 0 };
  const LABEL_FONTS = { mono: "var(--mono)", sans: "var(--sans)", serif: "var(--serif)" };
  // A4, with 5 mm kept free at the edges, where most printers cannot print.
  const SHEET = { width: 210, height: 297, margin: 5 };
  const LABEL_PAD = 1.5;
  const LABEL_GAP = 1.5;

  function labelOptions() {
    try {
      return cleanLabelOptions(Object.assign({}, LABEL_DEFAULTS, JSON.parse(window.localStorage.getItem(LABEL_KEY) || "{}")));
    } catch (error) {
      return Object.assign({}, LABEL_DEFAULTS);
    }
  }

  function cleanLabelOptions(options) {
    const mm = (value, max, fallback) => {
      const number = Math.round(Number(value));
      return Number.isFinite(number) ? Math.min(max, Math.max(15, number)) : fallback;
    };
    // Empty, zero or nonsense is automatic.
    const optional = (value, min, max) => {
      const number = Math.round(Number(value) * 10) / 10;
      return Number.isFinite(number) && number > 0 ? Math.min(max, Math.max(min, number)) : 0;
    };
    return {
      width: mm(options.width, SHEET.width - 2 * SHEET.margin, LABEL_DEFAULTS.width),
      height: mm(options.height, SHEET.height - 2 * SHEET.margin, LABEL_DEFAULTS.height),
      font: LABEL_FONTS[options.font] ? options.font : LABEL_DEFAULTS.font,
      number: options.number !== false,
      name: Boolean(options.name),
      qr: optional(options.qr, 8, 200),
      text: optional(options.text, 2, 60),
    };
  }

  function saveLabelOptions(options) {
    try {
      window.localStorage.setItem(LABEL_KEY, JSON.stringify(options));
    } catch (error) {
      // Kept for this page only.
    }
  }

  // As many labels as fit inside the free margin, the grid centred on the sheet.
  function sheetGrid(options) {
    const columns = Math.max(1, Math.floor((SHEET.width - 2 * SHEET.margin) / options.width));
    const rows = Math.max(1, Math.floor((SHEET.height - 2 * SHEET.margin) / options.height));
    return {
      columns,
      rows,
      left: (SHEET.width - columns * options.width) / 2,
      top: (SHEET.height - rows * options.height) / 2,
    };
  }

  async function labelsSection(body) {
    body.append(el("p", { class: "muted" }, t("Загрузка…")));
    let boxes;
    try {
      boxes = await allBoxes();
    } catch (error) {
      body.replaceChildren(el("p", { class: "error" }, error.message));
      return;
    }
    if (!boxes.length) {
      body.replaceChildren(el("p", { class: "muted" }, t("Коробок пока нет.")));
      return;
    }
    let options = labelOptions();
    const width = el("input", { type: "number", min: "15", max: String(SHEET.width - 2 * SHEET.margin), step: "1", value: String(options.width) });
    const height = el("input", { type: "number", min: "15", max: String(SHEET.height - 2 * SHEET.margin), step: "1", value: String(options.height) });
    const font = el("select", {}, [
      ["mono", t("Моноширинный")],
      ["sans", t("Без засечек")],
      ["serif", t("С засечками")],
    ].map(([value, label]) => el("option", { value, selected: options.font === value ? "selected" : null }, label)));
    const showNumber = el("input", { type: "checkbox", checked: options.number });
    const showName = el("input", { type: "checkbox", checked: options.name });
    const qrSize = el("input", { type: "number", min: "8", max: "200", step: "1", placeholder: t("авто"), value: options.qr ? String(options.qr) : "" });
    const textSize = el("input", { type: "number", min: "2", max: "60", step: "0.5", placeholder: t("авто"), value: options.text ? String(options.text) : "" });
    const perSheet = el("p", { class: "hint" });
    const preview = el("div", { class: "label-preview" });
    const checks = boxes.map((box) => el("input", { type: "checkbox", checked: true, onchange: () => update() }));
    const chosen = () => boxes.filter((box, index) => checks[index].checked);
    const print = el("button", { type: "button", class: "primary", onclick: () => printLabels(chosen(), options) });
    const update = () => {
      options = cleanLabelOptions({
        width: width.value,
        height: height.value,
        font: font.value,
        number: showNumber.checked,
        name: showName.checked,
        qr: qrSize.value,
        text: textSize.value,
      });
      saveLabelOptions(options);
      const grid = sheetGrid(options);
      perSheet.textContent = t("На листе A4: {columns} × {rows} = {count}", { columns: grid.columns, rows: grid.rows, count: grid.columns * grid.rows });
      // The sample is drawn at its real size, scaled down only if it is large.
      const sample = labelNode(chosen()[0] || boxes[0], options);
      const scale = Math.min(1, 60 / options.width, 80 / options.height);
      sample.style.transform = "scale(" + scale + ")";
      preview.style.width = options.width * scale + "mm";
      preview.style.height = options.height * scale + "mm";
      preview.replaceChildren(sample);
      fitLabel(sample);
      const count = chosen().length;
      print.textContent = t("Печать: {count}", { count });
      print.disabled = !count;
    };
    [width, height, font, showNumber, showName, qrSize, textSize].forEach((input) => input.addEventListener(input.type === "number" ? "input" : "change", update));
    const setAll = (value) => {
      checks.forEach((check) => { check.checked = value; });
      update();
    };
    body.replaceChildren(
      el("p", { class: "hint" }, t("На каждой этикетке QR-код со ссылкой на карточку. В окне печати выберите масштаб 100% и без полей.")),
      el("div", { class: "label-options" }, [
        el("div", { class: "label-settings" }, [
          el("div", { class: "label-size" }, [
            el("label", {}, [t("Ширина, мм"), width]),
            el("label", {}, [t("Высота, мм"), height]),
          ]),
          perSheet,
          el("div", { class: "label-size" }, [
            el("label", {}, [t("Размер QR-кода, мм"), qrSize]),
            el("label", {}, [t("Размер шрифта, мм"), textSize]),
          ]),
          el("label", {}, [t("Шрифт"), font]),
          el("fieldset", { class: "label-show" }, [
            el("legend", {}, t("Под QR-кодом")),
            el("label", { class: "check" }, [showNumber, t("Номер")]),
            el("label", { class: "check" }, [showName, t("Название")]),
          ]),
        ]),
        el("div", { class: "label-sample" }, [el("span", { class: "muted small" }, t("Образец")), preview]),
      ]),
      el("div", { class: "dialog-actions start" }, [
        el("button", { type: "button", class: "ghost tiny", onclick: () => setAll(true) }, t("Выбрать все")),
        el("button", { type: "button", class: "ghost tiny", onclick: () => setAll(false) }, t("Снять все")),
      ]),
      el("div", { class: "label-choice" }, boxes.map((box, index) => el("label", { class: "check" }, [
        checks[index],
        el("span", { class: "plate" }, box.number),
        " ",
        plainTitle(box.description) || t("Без описания"),
      ]))),
      el("div", { class: "dialog-actions" }, [print]),
    );
    update();
  }

  // Every box, by number, in pages of a hundred.
  async function allBoxes() {
    let items = [];
    let cursor = null;
    do {
      const params = new URLSearchParams({ limit: "100" });
      if (cursor) params.set("cursor", cursor);
      const data = await api("/boxes?" + params.toString());
      items = items.concat(data.items || []);
      cursor = data.next_cursor;
    } while (cursor);
    return items;
  }

  // The QR code, unless its size is chosen, takes 80% of the width of a tall
  // label (and at most 55% of its height when there is text) or of the height
  // of a wide one (and at most 45% of its width), leaving white to cut along.
  // The text gets the rest.
  function qrSide(options, inner, text) {
    const wide = options.width > options.height;
    const fits = Math.min(inner.width, inner.height);
    if (options.qr) return Math.min(options.qr, fits);
    if (!text) return Math.min(options.width, options.height) * 0.8;
    return wide
      ? Math.min(options.height * 0.8, options.width * 0.45)
      : Math.min(options.width * 0.8, options.height * 0.55);
  }

  function labelNode(box, options) {
    const title = plainTitle(box.description);
    const lines = [];
    if (options.number) lines.push(el("div", { class: "label-number" }, box.number));
    if (options.name && title) lines.push(el("div", { class: "label-name" }, title));
    const wide = options.width > options.height;
    const inner = { width: options.width - 2 * LABEL_PAD, height: options.height - 2 * LABEL_PAD };
    const side = qrSide(options, inner, lines.length > 0);
    // As much white above the code (beside it on a wide label) as on its sides.
    const extra = Math.max(0, ((wide ? options.height : options.width) - side) / 2 - LABEL_PAD);
    const code = qrCode(location.origin + boxPath(box.number), t("QR-код карточки {number}", { number: box.number }), 2);
    code.style.cssText = "width: " + side + "mm; height: " + side + "mm; margin-" + (wide ? "left" : "top") + ": " + extra + "mm";
    const text = lines.length ? el("div", {
      class: "label-text",
      style: [
        "width: " + Math.max(0, wide ? inner.width - side - extra - LABEL_GAP : inner.width) + "mm",
        "height: " + Math.max(0, wide ? inner.height : inner.height - side - extra - LABEL_GAP) + "mm",
        "font-family: " + LABEL_FONTS[options.font],
      ].join("; "),
    }, lines) : null;
    return el("div", {
      class: "label" + (wide ? " wide" : ""),
      "data-text": options.text || null,
      style: "width: " + options.width + "mm; height: " + options.height + "mm; padding: " + LABEL_PAD + "mm; gap: " + LABEL_GAP + "mm",
    }, [code, text]);
  }

  // The largest size at which the text fits its box: the number first, the
  // name at 40% of it (or alone at full size). Words are not broken: a long
  // one makes the text smaller. Only a number that would come out under 4 mm
  // may break between any letters. A chosen size is used as it is. The label
  // must be in the page.
  function fitLabel(label) {
    const text = label.querySelector(".label-text");
    if (!text) return;
    const number = text.querySelector(".label-number");
    const name = text.querySelector(".label-name");
    const fits = (size) => {
      if (number) number.style.fontSize = size + "mm";
      if (name) name.style.fontSize = (number ? Math.max(2, size * 0.4) : size) + "mm";
      return text.scrollHeight <= text.clientHeight + 1
        && [...text.children].every((line) => line.scrollWidth <= line.clientWidth + 1);
    };
    const chosen = Number(label.dataset.text);
    if (chosen) {
      text.classList.add("loose");
      fits(chosen);
      return;
    }
    const largest = () => {
      let low = 2;
      let high = 80;
      for (let step = 0; step < 14; step += 1) {
        const middle = (low + high) / 2;
        if (fits(middle)) low = middle;
        else high = middle;
      }
      return low;
    };
    text.classList.remove("loose");
    let size = largest();
    if (number && size < 4) {
      text.classList.add("loose");
      const loose = largest();
      if (loose > size) size = loose;
      else text.classList.remove("loose");
    }
    fits(size);
  }

  // The sheets are built in the page (out of sight on screen, so that the text
  // can be measured), shown only to the printer and removed after printing.
  function printLabels(boxes, options) {
    if (!boxes.length) return;
    document.querySelector(".print-labels")?.remove();
    const grid = sheetGrid(options);
    const perPage = grid.columns * grid.rows;
    const pages = [];
    for (let start = 0; start < boxes.length; start += perPage) {
      pages.push(el("div", {
        class: "label-page",
        style: [
          "padding: " + grid.top + "mm " + grid.left + "mm",
          "grid-template-columns: repeat(" + grid.columns + ", " + options.width + "mm)",
          "grid-auto-rows: " + options.height + "mm",
        ].join("; "),
      }, boxes.slice(start, start + perPage).map((box) => labelNode(box, options))));
    }
    const sheets = el("div", { class: "print-labels" }, pages);
    document.body.append(sheets);
    sheets.querySelectorAll(".label").forEach(fitLabel);
    document.body.classList.add("printing-labels");
    const done = () => {
      window.removeEventListener("afterprint", done);
      sheets.remove();
      document.body.classList.remove("printing-labels");
    };
    window.addEventListener("afterprint", done);
    window.print();
  }

  // Deleted boxes wait in the trash with their history and photos. Everyone
  // restores them; administrators delete them for good.
  async function trashSection(body) {
    body.append(el("p", { class: "muted" }, t("Загрузка…")));
    let items;
    try {
      items = (await api("/trash")).items || [];
    } catch (error) {
      body.replaceChildren(el("p", { class: "error" }, error.message));
      return;
    }
    if (!items.length) {
      body.replaceChildren(el("p", { class: "muted" }, t("Корзина пуста.")));
      return;
    }
    const act = async (item, action) => {
      try {
        if (action === "restore") {
          await api("/trash/" + encodeURIComponent(item.number) + "/restore", { method: "POST" });
          toast(t("Коробка {number} восстановлена", { number: item.number }));
          loadBoxes(false);
        } else {
          if (!window.confirm(t("Удалить коробку {number} навсегда? С ней удалятся её история и фотографии.", { number: item.number }))) return;
          await api("/trash/" + encodeURIComponent(item.number), { method: "DELETE" });
          toast(t("Коробка {number} удалена навсегда", { number: item.number }));
        }
      } catch (error) {
        toast(error.message);
        return;
      }
      body.replaceChildren();
      trashSection(body);
    };
    body.replaceChildren(
      el("p", { class: "hint" }, t("Удалённые коробки лежат здесь вместе с историей и фотографиями, пока их не восстановят или не удалят навсегда. Номер коробки в корзине занят.")),
      el("div", { class: "trash" }, items.map((item) => el("article", { class: "trash-item" }, [
        photoSlot(item.thumb_url, item.number, "thumb", true),
        el("div", { class: "trash-copy" }, [
          el("span", { class: "box-title" }, [
            el("span", { class: "plate" }, item.number),
            el("strong", {}, plainTitle(item.description) || t("Без описания")),
          ]),
          el("span", { class: "muted small" }, t("Удалил {who} · {when}", { who: item.deleted_by || "—", when: formatWhen(item.deleted_at) })),
          el("div", { class: "trash-actions" }, [
            el("button", { type: "button", class: "primary", onclick: () => act(item, "restore") }, t("Восстановить")),
            state.admin ? el("button", { type: "button", class: "danger", onclick: () => act(item, "purge") }, t("Удалить навсегда")) : null,
          ]),
        ]),
      ]))),
    );
  }

  // The version of the site and the releases of the demo repository that came
  // after it, with their notes. The API reads them from GitHub and keeps them
  // an hour.
  async function versionSection(body) {
    body.append(el("p", { class: "muted" }, t("Проверяю…")));
    let info;
    try {
      info = await api("/version");
    } catch (error) {
      body.replaceChildren(el("p", { class: "error" }, error.message));
      return;
    }
    const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener" }, text);
    let status;
    if (info.error) status = el("p", { class: "error" }, t("GitHub не ответил, релизы не получены. Попробуйте позже."));
    else if (!info.repository) status = el("p", { class: "muted" }, t("Проверка релизов выключена."));
    else if (!info.latest) status = el("p", { class: "muted" }, t("Релизов пока нет."));
    else if (!info.newer.length) status = el("p", { class: "totp-status" }, [el("span", { class: "badge ok" }, t("актуальна")), " ", t("Это последний релиз.")]);
    else status = el("p", { class: "totp-status" }, [el("span", { class: "badge warn" }, t("есть новее")), " ", t("Вышло после этой версии: {count}", { count: info.newer.length })]);
    // replaceChildren would show a null as the text "null".
    body.replaceChildren(...[
      el("dl", { class: "version-facts" }, [
        el("dt", {}, t("Версия")),
        el("dd", {}, info.version && info.url ? link(info.url + "/tag/" + encodeURIComponent(info.version), info.version) : info.version || "—"),
        el("dt", {}, t("Репозиторий")),
        el("dd", {}, info.repository ? link(info.url, info.repository) : "—"),
      ]),
      status,
      info.newer.length ? el("ul", { class: "releases" }, info.newer.map((release) => el("li", {}, [
        el("strong", {}, link(release.url, release.title)),
        release.date ? el("span", { class: "muted" }, " · " + release.date) : null,
        release.notes ? el("p", { class: "release-notes" }, release.notes) : null,
      ]))) : null,
    ].filter(Boolean));
  }

  // The same drop-down as on the sign-in page; switching reloads the page.
  function languageSection(body) {
    body.append(languagePicker());
  }

  function passwordSection(body) {
    const error = el("p", { class: "error", role: "alert" });
    const oldPassword = el("input", { type: "password", autocomplete: "current-password", required: true });
    const newPassword = el("input", { type: "password", autocomplete: "new-password", required: true, minlength: "12" });
    const again = el("input", { type: "password", autocomplete: "new-password", required: true, minlength: "12" });
    const button = el("button", { type: "submit", class: "primary" }, t("Сменить пароль"));
    const form = el("form", {
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = "";
        if (newPassword.value !== again.value) {
          error.textContent = t("Новые пароли не совпадают");
          return;
        }
        button.disabled = true;
        try {
          await changePassword(oldPassword.value, newPassword.value);
          form.reset();
          toast(t("Пароль изменён"));
        } catch (err) {
          error.textContent = authMessage(err);
        }
        button.disabled = false;
      },
    }, [
      el("label", {}, [t("Текущий пароль"), oldPassword]),
      el("label", {}, [t("Новый пароль"), newPassword]),
      el("label", {}, [t("Новый пароль ещё раз"), again]),
      el("p", { class: "hint" }, t("Не короче 12 символов, с заглавной и строчной буквой, цифрой и знаком.")),
      el("div", { class: "dialog-actions" }, [button]),
      error,
    ]);
    body.append(form);
    oldPassword.focus();
  }

  // Photo recognition: each user keeps their own Grok key and model.
  async function recognitionSection(body, wrap) {
    let settings = { grok_key_set: false, grok_key_hint: "", grok_model: "grok-4.7" };
    try {
      settings = Object.assign(settings, await api("/settings"));
    } catch (loadError) {
      toast(loadError.message);
    }
    // The API never returns the saved key: the field stays empty, and an empty
    // field keeps the saved key.
    const apiKey = el("input", {
      type: "password",
      autocomplete: "new-password",
      placeholder: settings.grok_key_set ? t("Введите новый, чтобы заменить") : "",
    });
    const model = el("input", { type: "text", autocomplete: "off", value: settings.grok_model || "grok-4.7", placeholder: "grok-4.7" });
    // Empty is the built-in prompt, shown as the placeholder.
    const prompt = el("textarea", { maxlength: "4000", rows: "3", placeholder: settings.default_prompt || "" }, settings.grok_prompt || "");
    const error = el("p", { class: "error", role: "alert" });
    const store = (extra) => api("/settings", {
      method: "PUT",
      body: Object.assign({ grok_api_key: apiKey.value.trim(), grok_model: model.value.trim() || "grok-4.7", grok_prompt: prompt.value.trim() }, extra),
    });
    const save = async (extra) => {
      error.textContent = "";
      try {
        await store(extra);
        wrap.remove();
        toast(t("Настройки сохранены"));
      } catch (saveError) {
        error.textContent = saveError.message;
      }
    };
    const keyState = !settings.grok_key_set
      ? t("Ключ не сохранён.")
      : settings.grok_key_hint
        ? t("Ключ сохранён, заканчивается на {hint}. Посмотреть его нельзя.", { hint: settings.grok_key_hint })
        : t("Ключ сохранён. Посмотреть его нельзя.");
    body.append(el("form", {
      onsubmit: (event) => {
        event.preventDefault();
        save({});
      },
    }, [
      el("p", { class: "hint" }, t("Ключ и модель хранятся в вашей учётной записи. По снимку сервис записывает скрытый текст и ищет по нему. В карточке этот текст не показывается.")),
      el("label", {}, [t("API-ключ Grok"), apiKey]),
      el("p", { class: "hint" }, keyState),
      el("label", {}, [t("Модель"), model]),
      el("label", {}, [t("Промпт"), prompt]),
      el("p", { class: "hint" }, t("Пусто — встроенный промпт. Язык ответа добавляется к промпту сам.")),
      el("div", { class: "dialog-actions" }, [
        settings.grok_key_set
          ? el("button", {
            type: "button",
            class: "danger",
            onclick: () => {
              if (window.confirm(t("Удалить сохранённый ключ Grok?"))) save({ grok_api_key: "", remove_key: true });
            },
          }, t("Удалить ключ"))
          : null,
        el("button", { type: "submit", class: "primary" }, t("Сохранить")),
      ].filter(Boolean)),
      error,
    ]));
    fitHeight(prompt);
    body.append(rerunBlock(settings.rerun, store));
    // Administrators can switch to everyone's attempts.
    let everyone = false;
    const log = el("div", { class: "recognition-log" });
    const hint = el("p", { class: "hint" });
    const scope = el("div", { class: "log-scope" });
    const show = () => {
      hint.textContent = everyone
        ? t("Последние попытки распознавания всех пользователей за 30 дней.")
        : t("Ваши последние попытки распознавания за 30 дней: что ответил Grok и почему описание не появилось.");
      scope.replaceChildren(...[[false, t("Мои")], [true, t("Все пользователи")]].map(([value, label]) => el("button", {
        type: "button",
        class: "ghost tiny" + (everyone === value ? " active" : ""),
        "aria-pressed": String(everyone === value),
        onclick: () => {
          everyone = value;
          show();
        },
      }, label)));
      loadRecognitionLog(log, wrap, everyone);
    };
    body.append(
      el("div", { class: "log-head" }, [
        el("h3", {}, t("Журнал распознавания")),
        state.admin ? scope : null,
        el("button", { type: "button", class: "ghost tiny", onclick: () => loadRecognitionLog(log, wrap, everyone) }, t("Обновить")),
      ]),
      hint,
      log,
    );
    show();
  }

  // Every photo recognized again with the model and the prompt above (saved
  // first) and the language chosen here. The API goes through the boxes one
  // by one in the background; the log below shows each attempt.
  function rerunBlock(initial, store) {
    const lang = el("select", { "aria-label": t("Язык описания") }, I18n.languages.map(([code, name]) => el("option", { value: code, selected: code === I18n.lang ? "selected" : null }, name)));
    const status = el("p", { class: "hint" });
    const actions = el("div", { class: "dialog-actions start" });
    const show = (run) => {
      const counts = run ? { done: run.done, total: run.total } : null;
      status.textContent = !run ? ""
        : run.status === "running" ? t("Идёт: {done} из {total}", counts)
          : run.status === "stopped" ? t("Остановлено: {done} из {total}", counts)
            : t("Готово: {done} из {total}", counts);
      const running = run && run.status === "running";
      actions.replaceChildren(...[
        el("button", { type: "button", class: "primary", disabled: running, onclick: start }, t("Распознать все фотографии заново")),
        running ? el("button", { type: "button", class: "ghost", onclick: stop }, t("Остановить")) : null,
        running ? el("button", { type: "button", class: "ghost", onclick: refresh }, t("Обновить")) : null,
      ].filter(Boolean));
    };
    const run = async (work) => {
      try {
        show((await work()).rerun);
      } catch (error) {
        toast(error.message);
      }
    };
    async function start() {
      if (!window.confirm(t("Распознать заново все фотографии? Каждая уйдёт в Grok с вашим ключом, моделью и промптом, прежние описания заменятся."))) return;
      await run(async () => {
        await store({});
        return api("/recognition/rerun", { method: "POST", body: { lang: lang.value } });
      });
    }
    const stop = () => run(() => api("/recognition/rerun", { method: "DELETE" }));
    const refresh = () => run(() => api("/settings"));
    show(initial);
    return el("div", { class: "rerun" }, [
      el("h3", {}, t("Распознать заново")),
      el("p", { class: "hint" }, t("Все фотографии получат новые описания: с моделью и промптом выше и на выбранном языке. Прежние описания останутся в истории.")),
      el("label", {}, [t("Язык описания"), lang]),
      actions,
      status,
    ]);
  }

  // The language is fixed for the life of the page: switching reloads it.
  const LOG_STATUS = {
    ok: ["ok", t("Готово")],
    error: ["bad", t("Ошибка")],
    skipped: ["", t("Пропущено")],
    running: ["", t("Идёт")],
    lost: ["bad", t("Не завершилось")],
  };

  async function loadRecognitionLog(node, wrap, everyone) {
    node.dataset.scope = String(everyone);
    node.replaceChildren(el("p", { class: "muted small" }, t("Загрузка…")));
    let items;
    try {
      items = (await api(everyone ? "/admin/recognition-log" : "/settings/recognition-log")).items || [];
    } catch (error) {
      if (node.dataset.scope === String(everyone)) node.replaceChildren(el("p", { class: "error" }, error.message));
      return;
    }
    // A slow answer for the other scope must not overwrite the one shown now.
    if (node.dataset.scope !== String(everyone)) return;
    if (!items.length) {
      node.replaceChildren(el("p", { class: "muted small" }, t("Попыток распознавания пока не было.")));
      return;
    }
    node.replaceChildren(...items.map((item) => {
      const [tone, label] = LOG_STATUS[item.status] || ["", item.status];
      const facts = [
        item.model,
        item.duration_ms ? t("{seconds} с", { seconds: (item.duration_ms / 1000).toFixed(1) }) : "",
        item.chars ? t("{count} символов", { count: item.chars }) : "",
      ].filter(Boolean).join(" · ");
      return el("article", { class: "log-entry" }, [
        el("div", { class: "log-line" }, [
          el("span", { class: "log-status " + tone }, label),
          el("a", {
            class: "plate",
            href: boxPath(item.number),
            onclick: (event) => followLink(event, () => {
              wrap.remove();
              openBox(item.number);
            }),
          }, item.number),
          el("span", { class: "muted small" }, formatWhen(item.at)),
          everyone ? el("span", { class: "muted small" }, item.user) : null,
        ]),
        item.message ? el("p", { class: "small" }, item.message) : null,
        facts ? el("p", { class: "muted small" }, facts) : null,
        item.detail ? el("details", {}, [el("summary", { class: "small" }, t("Подробности")), el("pre", { class: "log-detail" }, item.detail)]) : null,
      ]);
    }));
  }

  // Two-factor authentication with an authenticator app (TOTP): Cognito gives a
  // secret, the app shows codes, one code confirms the pairing.
  async function totpSection(body) {
    body.append(el("p", { class: "muted" }, t("Проверяю…")));
    let user;
    let enabled;
    try {
      user = await signedInUser();
      enabled = await totpEnabled(user);
    } catch (error) {
      body.replaceChildren(el("p", { class: "error" }, authMessage(error)));
      return;
    }
    draw();

    function draw() {
      body.replaceChildren(
        enabled
          ? el("p", { class: "totp-status" }, [el("span", { class: "badge ok" }, t("включена")), " ", t("При входе нужен код из приложения-аутентификатора.")])
          : el("p", { class: "totp-status muted" }, t("Выключена. С ней при входе, кроме пароля, нужен код из приложения: Google Authenticator, 1Password, Яндекс Ключ и других.")),
        el("div", { class: "dialog-actions" }, enabled
          ? el("button", { type: "button", class: "danger", onclick: () => disable() }, t("Выключить"))
          : el("button", { type: "button", class: "primary", onclick: () => setup() }, t("Включить"))),
        el("p", { class: "hint" }, t("Если телефон потерян, администратор может сбросить двухфакторную аутентификацию в разделе «Пользователи».")),
      );
    }

    async function refresh() {
      try {
        enabled = await totpEnabled(user);
      } catch (error) {
        toast(authMessage(error));
      }
      draw();
    }

    async function disable() {
      if (!window.confirm(t("Отключить двухфакторную аутентификацию? Для входа снова будет достаточно пароля."))) return;
      try {
        await setTotp(user, false);
        toast(t("Двухфакторная аутентификация отключена"));
      } catch (error) {
        toast(authMessage(error));
      }
      await refresh();
    }

    async function setup() {
      let secret;
      try {
        secret = await newTotpSecret(user);
      } catch (error) {
        toast(authMessage(error));
        return;
      }
      const issuer = window.location.hostname;
      const uri = "otpauth://totp/" + encodeURIComponent(issuer + ":" + state.email)
        + "?secret=" + secret + "&issuer=" + encodeURIComponent(issuer);
      const error = el("p", { class: "error", role: "alert" });
      const code = el("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}", maxlength: "6", required: true });
      body.replaceChildren(el("form", {
        onsubmit: async (event) => {
          event.preventDefault();
          error.textContent = "";
          try {
            await verifyTotp(user, code.value.trim());
            await setTotp(user, true);
            toast(t("Двухфакторная аутентификация включена"));
            await refresh();
          } catch (err) {
            error.textContent = authMessage(err);
            code.value = "";
            code.focus();
          }
        },
      }, [
        el("p", {}, t("1. Отсканируйте код приложением-аутентификатором или введите ключ вручную.")),
        qrCode(uri),
        el("p", {}, el("code", { class: "totp-secret" }, secret.replace(/(.{4})/g, "$1 ").trim())),
        el("label", {}, [t("2. Код из приложения"), code]),
        el("div", { class: "dialog-actions" }, [el("button", { type: "submit", class: "primary" }, t("Подтвердить и включить"))]),
        error,
      ]));
      code.focus();
    }
  }

  function secretNote(email, password, kind) {
    const text = {
      emailed: t("Приглашение отправлено на {email}. Если письмо не придёт, передайте временный пароль сами:", { email }),
      created: t("Пользователь {email} создан, письмо не отправлялось. Передайте ему временный пароль:", { email }),
      reset: t("Новый временный пароль для {email}:", { email }),
    }[kind];
    return el("div", { class: "secret-note", role: "status" }, [
      el("p", {}, text),
      el("code", {}, password),
      el("p", { class: "hint" }, t("Пароль показан один раз. При первом входе его нужно сменить.")),
    ]);
  }

  async function usersSection(body) {
    const note = el("div");
    const list = el("div", { class: "table-wrap" }, el("p", { class: "muted" }, t("Загружаю пользователей…")));
    const email = el("input", { type: "email", required: true, placeholder: t("почта@example.com"), "aria-label": t("Почта нового пользователя") });
    const admin = el("input", { type: "checkbox" });
    const invite = el("form", {
      class: "invite",
      onsubmit: async (event) => {
        event.preventDefault();
        try {
          const created = await api("/admin/users", { method: "POST", body: { email: email.value, admin: admin.checked } });
          note.replaceChildren(secretNote(created.email, created.temporary_password, created.emailed === false ? "created" : "emailed"));
          email.value = "";
          admin.checked = false;
          await load();
        } catch (error) {
          toast(error.message);
        }
      },
    }, [
      email,
      el("label", { class: "check" }, [admin, t("администратор")]),
      el("button", { type: "submit", class: "primary" }, t("Пригласить")),
    ]);
    body.append(invite, note, list);

    async function change(user, changes, question) {
      if (question && !window.confirm(question)) return;
      try {
        const result = await api("/admin/users", { method: "PUT", body: Object.assign({ email: user.email }, changes) });
        if (result.temporary_password) note.replaceChildren(secretNote(user.email, result.temporary_password, "reset"));
        await load();
      } catch (error) {
        toast(error.message);
      }
    }

    async function remove(user) {
      if (!window.confirm(t("Удалить пользователя {email}? Коробки и история останутся, его настройки удалятся.", { email: user.email }))) return;
      try {
        await api("/admin/users?email=" + encodeURIComponent(user.email), { method: "DELETE" });
        toast(t("Пользователь удалён"));
        await load();
      } catch (error) {
        toast(error.message);
      }
    }

    async function load() {
      let users;
      try {
        users = (await api("/admin/users")).items;
      } catch (error) {
        list.replaceChildren(el("p", { class: "error" }, error.message));
        return;
      }
      list.replaceChildren(el("table", { class: "users" }, [
        el("thead", {}, el("tr", {}, [t("Почта"), t("Статус"), "2FA", t("Админ"), ""].map((text) => el("th", {}, text)))),
        el("tbody", {}, users.map((user) => el("tr", { class: user.enabled ? "" : "disabled" }, [
          el("td", {}, [user.email, user.self ? el("span", { class: "muted" }, " " + t("(вы)")) : null]),
          el("td", {}, user.enabled ? USER_STATUS[user.status] || user.status : t("Отключён")),
          el("td", { class: user.mfa ? "" : "muted" }, [el("span", { class: "narrow-only" }, "2FA: "), user.mfa ? t("включён") : t("нет")]),
          el("td", {}, el("label", { class: "admin-toggle" }, [
            el("input", {
              type: "checkbox",
              checked: user.admin,
              disabled: user.self,
              "aria-label": t("Администратор {email}", { email: user.email }),
              onchange: (event) => change(user, { admin: event.target.checked }),
            }),
            el("span", { class: "narrow-only" }, t("администратор")),
          ])),
          el("td", { class: "user-actions" }, user.self ? null : [
            el("button", { type: "button", onclick: () => change(user, { reset_password: true }, t("Выдать {email} новый временный пароль? Старый перестанет работать.", { email: user.email })) }, t("Новый пароль")),
            user.mfa ? el("button", { type: "button", onclick: () => change(user, { reset_mfa: true }, t("Сбросить двухфакторную аутентификацию у {email}? Входить можно будет по одному паролю, приложение подключается заново в настройках.", { email: user.email })) }, t("Сбросить 2FA")) : null,
            el("button", { type: "button", onclick: () => change(user, { enabled: !user.enabled }) }, user.enabled ? t("Отключить") : t("Включить")),
            el("button", { type: "button", class: "danger", onclick: () => remove(user) }, t("Удалить")),
          ]),
        ]))),
      ]));
    }
    await load();
    email.focus();
  }

  function formatWhen(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString(I18n.locale);
  }

  window.addEventListener("popstate", () => {
    const number = numberFromLocation();
    if (number) openBox(number, "none");
    else {
      keepEdit();
      state.editing = false;
      state.selected = null;
      state.detail = null;
      state.history = [];
      setRoute(null, "none");
      renderCatalog();
      renderDetail();
    }
  });

  document.addEventListener("paste", (event) => {
    const file = imageFromClipboard(event.clipboardData);
    if (!file) return;
    const field = event.target && event.target.closest && event.target.closest("textarea, input:not([type=file])");
    if (field && event.clipboardData.getData("text/plain")) return;
    if (state.editing && state.selected && state.detail && !(event.target && event.target.closest && event.target.closest("form.composer"))) {
      event.preventDefault();
      saveCardPhoto(file);
      return;
    }
    const input = photoInputForPaste();
    if (!input) {
      toast(t("Откройте карточку, чтобы вставить фотографию"));
      return;
    }
    event.preventDefault();
    try {
      putPhotoFile(input, file);
    } catch (error) {
      toast(error.message);
    }
  });

  // Only the card that is shown: while the next one loads, I waits.
  function startEditing() {
    if (!state.detail || state.detail.number !== state.selected || state.editing) return;
    state.editing = true;
    renderDetail();
    document.querySelector("#detail form.stack textarea")?.focus();
  }

  // The next (step 1) or the previous (-1) box of the list as it is shown,
  // loading the next page at the end of the loaded ones.
  async function stepBox(step) {
    let index = state.items.findIndex((item) => item.number === state.selected);
    if (index === -1) index = step > 0 ? -1 : state.items.length;
    if (index + step >= state.items.length && state.cursor) await loadBoxes(true);
    const item = state.items[index + step];
    if (!item) return;
    await openBox(item.number);
    document.querySelector(".box-row.selected")?.scrollIntoView({ block: "nearest" });
  }

  // Whether the card being edited has changes that Esc would throw away.
  function editChanged() {
    const form = document.querySelector("#detail form.stack");
    const card = state.detail;
    if (!form || !card) return false;
    const [description, contents] = form.querySelectorAll("textarea");
    const note = form.querySelector("input:not([type=file])");
    return description.value !== (card.description || "")
      || contents.value !== (card.contents || "")
      || Boolean(note && note.value.trim());
  }

  function formHasText(form) {
    return [...form.querySelectorAll("input, textarea")].some((field) => (field.type === "file" ? field.files.length : field.value.trim()));
  }

  // Leaving a card being edited keeps its text as a draft; Cancel (Esc)
  // throws it away, asking first if anything changed.
  function keepEdit() {
    if (state.editSaver) state.editSaver.finish();
    state.editSaver = null;
  }

  async function discardEdit() {
    if (!state.editing) return;
    if (editChanged() && !window.confirm(t("Отменить несохранённые изменения?"))) return;
    const saver = state.editSaver;
    const number = state.selected;
    state.editSaver = null;
    state.editing = false;
    renderDetail();
    await discardDraft(number, saver);
  }

  // Drafts -------------------------------------------------------------------
  // What is typed in a card or in the new box form goes to the API a moment
  // after typing stops, so that closing the card, a reload or another device
  // keeps it. number null is the new box form.
  const DRAFT_DELAY = 800;
  const savers = new Set();

  function draftPath(number) {
    return number == null ? "/drafts/new" : "/drafts/boxes/" + encodeURIComponent(number);
  }

  function getDraft(number) {
    return number == null ? state.newDraft : state.drafts.get(number);
  }

  // The list and the New box button mark the boxes that have a draft.
  function setDraft(number, draft) {
    const had = Boolean(getDraft(number));
    if (number == null) state.newDraft = draft;
    else if (draft) state.drafts.set(number, draft);
    else state.drafts.delete(number);
    if (had !== Boolean(draft)) renderCatalog();
  }

  async function loadDrafts() {
    try {
      const data = await api("/drafts");
      state.drafts = new Map();
      state.newDraft = null;
      (data.items || []).forEach((item) => {
        if (item.new) state.newDraft = item;
        else state.drafts.set(item.number, item);
      });
    } catch (error) {
      toast(error.message);
    }
  }

  // read() gives what the form holds, or null when it holds nothing to keep:
  // then the draft goes.
  function draftSaver(number, read) {
    let timer = null;
    let running = Promise.resolve();
    let sending = 0;
    let closed = false;
    const saver = {
      schedule() {
        if (closed) return;
        clearTimeout(timer);
        timer = setTimeout(send, DRAFT_DELAY);
      },
      flush() {
        if (timer) send();
        return running;
      },
      unsent() {
        return Boolean(timer) || sending > 0;
      },
      // The form goes: what is typed goes out, nothing more after it.
      finish() {
        saver.flush();
        closed = true;
        if (!saver.unsent()) savers.delete(saver);
      },
      // Before a save or a discard: nothing more goes out. A failed save
      // resumes the drafts.
      async stop() {
        closed = true;
        clearTimeout(timer);
        timer = null;
        await running;
        savers.delete(saver);
      },
      resume() {
        closed = false;
        savers.add(saver);
      },
      cancel() {
        closed = true;
        clearTimeout(timer);
        timer = null;
        savers.delete(saver);
      },
    };
    function send() {
      clearTimeout(timer);
      timer = null;
      const values = read();
      if (!values && !getDraft(number)) return running;
      setDraft(number, values ? Object.assign({ new: number == null, number: number == null ? "" : number, note: "", version: 0 }, values, { saved_at: new Date().toISOString() }) : null);
      sending += 1;
      running = running
        .then(() => api(draftPath(number), values ? { method: "PUT", body: values } : { method: "DELETE" }))
        .catch((error) => toast(error.message))
        .finally(() => {
          sending -= 1;
          if (closed && !saver.unsent()) savers.delete(saver);
        });
      return running;
    }
    savers.add(saver);
    return saver;
  }

  async function discardDraft(number, saver) {
    if (saver) await saver.stop();
    if (!getDraft(number)) return;
    setDraft(number, null);
    try {
      await api(draftPath(number), { method: "DELETE" });
    } catch (error) {
      toast(error.message);
    }
  }

  function flushDrafts() {
    return Promise.all([...savers].map((saver) => saver.flush()));
  }

  function stopSavers() {
    savers.forEach((saver) => saver.cancel());
    state.editSaver = null;
    state.composerSaver = null;
  }

  // Above a form whose text came from a draft: when it was kept, and whether
  // the card has changed since.
  function draftNote(kept, card) {
    if (!kept) return null;
    const lines = [t("Восстановлен черновик от {when}. «Отмена» удалит его.", { when: formatWhen(kept.saved_at) })];
    if (card && kept.version && card.version > kept.version) {
      lines.push(t("Карточку меняли после черновика ({who}, {when}): «Сохранить» запишет текст черновика поверх.", { who: card.updated_by || "—", when: formatWhen(card.updated_at) }));
    }
    return el("p", { class: "draft-note small" }, lines.map((line) => el("span", {}, line)));
  }

  // What is typed goes out before the page closes; the browser asks to stay
  // while it is still on its way, or while the new box form holds a photo.
  window.addEventListener("beforeunload", (event) => {
    flushDrafts();
    const photo = document.querySelector("form.composer input[type=file]");
    if ([...savers].some((saver) => saver.unsent()) || (photo && photo.files.length)) event.preventDefault();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushDrafts();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      const form = event.target.closest?.("form.stack, form.composer")
        || (state.editing ? document.querySelector("#detail form.stack") : null);
      if (form && !document.querySelector(".dialog-wrap")) {
        event.preventDefault();
        form.requestSubmit();
      }
      return;
    }
    if (event.key === "Escape") {
      if (state.lightbox >= 0) {
        closeLightbox();
        return;
      }
      const dialog = document.querySelector(".dialog-wrap");
      if (dialog) {
        dialog.remove();
        return;
      }
      // Esc works in the fields too: the new box form closes, an edit ends.
      const composer = event.target.closest?.("form.composer");
      if (composer) {
        discardComposer();
        return;
      }
      if (state.editing) {
        discardEdit();
        return;
      }
      if (state.selected && !event.target.closest?.("input, textarea, select")) closeDetail();
      return;
    }
    if (event.target.closest("input, textarea, select, [contenteditable]")) return;
    if (event.key === "ArrowRight" && state.lightbox >= 0) stepLightbox(1);
    if (event.key === "ArrowLeft" && state.lightbox >= 0) stepLightbox(-1);
    // Letters by their place on the keyboard, so that they work in any layout.
    // Not while a card is being edited: moving on would drop the text.
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (state.lightbox >= 0 || document.querySelector(".dialog-wrap") || state.editing) return;
    if (event.code === "KeyI" && state.detail) {
      event.preventDefault();
      startEditing();
    } else if (event.code === "KeyJ" || event.code === "KeyL") {
      event.preventDefault();
      stepBox(event.code === "KeyL" ? 1 : -1);
    }
  });

  async function boot() {
    document.title = t("Инвентарь коробок");
    if (!window.AmazonCognitoIdentity || !config.userPoolId || !config.clientId) {
      root.textContent = t("Не загрузилась авторизация. Обновите страницу.");
      return;
    }
    try {
      applySession(await freshSession());
      renderApp();
      await Promise.all([loadBoxes(false), loadDrafts()]);
      renderCatalog();
      const number = numberFromLocation();
      if (number) await openBox(number, "none");
    } catch (error) {
      showLogin();
    }
  }

  boot();
})();
