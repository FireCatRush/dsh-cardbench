(() => {
  // src/client/board-order.js
  var BoardOrder = class {
    #storage;
    #key;
    #orders = { active: [], archived: [] };
    #listeners = /* @__PURE__ */ new Set();
    #revision = 0;
    #events;
    constructor(storage, key, events) {
      this.#storage = storage;
      this.#key = key;
      this.#events = events;
      for (const scope of ["active", "archived"]) this.#read(scope);
    }
    #read(scope) {
      try {
        const stored = JSON.parse(this.#storage?.getItem(this.#key + "." + scope) ?? "null");
        this.#orders[scope] = Array.isArray(stored) ? [...new Set(stored.filter((id) => typeof id === "string"))] : [];
      } catch {
      }
    }
    #refresh = (event) => {
      if (event.storageArea !== this.#storage) return;
      const changed = ["active", "archived"].filter((scope) => !event.key || event.key === this.#key + "." + scope);
      if (!changed.length) return;
      for (const scope of changed) this.#read(scope);
      this.#notify();
    };
    #notify() {
      this.#revision++;
      for (const listener of this.#listeners) listener();
    }
    getSnapshot = () => this.#revision;
    subscribe = (listener) => {
      if (!this.#listeners.size) this.#events?.addEventListener("storage", this.#refresh);
      this.#listeners.add(listener);
      return () => {
        this.#listeners.delete(listener);
        if (!this.#listeners.size) this.#events?.removeEventListener("storage", this.#refresh);
      };
    };
    /** Apply manual order to known cards; new cards retain their usual leading position. */
    arrange(cards) {
      if (!cards.length) return [];
      const order = this.#orders[cards[0].status];
      if (!order?.length) return cards;
      const byId = new Map(cards.map((card) => [card.id, card]));
      const known = new Set(order);
      return [...cards.filter((card) => !known.has(card.id)), ...order.filter((id) => byId.has(id)).map((id) => byId.get(id))];
    }
    /** Move to a visible slot. Hidden search results keep their slots. */
    move(cards, visibleIds, id, targetId) {
      const from = visibleIds.indexOf(id);
      const to = visibleIds.indexOf(targetId);
      if (from < 0 || to < 0 || from === to || !cards.length) return false;
      const reordered = [...visibleIds];
      reordered.splice(from, 1);
      reordered.splice(to, 0, id);
      const visible = new Set(visibleIds);
      let next = 0;
      const scope = cards[0].status;
      this.#orders[scope] = this.arrange(cards).map((card) => visible.has(card.id) ? reordered[next++] : card.id);
      try {
        this.#storage?.setItem(this.#key + "." + scope, JSON.stringify(this.#orders[scope]));
      } catch {
      }
      this.#notify();
      return true;
    }
  };

  // src/client/card-drag.js
  function startCardDrag(event, onDrop) {
    if (!event.isPrimary || event.button !== 0) return;
    const handle = event.currentTarget;
    const source = handle.closest("[data-cb-card]");
    const surface = source?.closest("[data-cb-arrangement]");
    const panel = surface?.closest(".cb-root");
    if (!panel) return;
    const doc = handle.ownerDocument;
    const win = doc.defaultView;
    const id = event.pointerId;
    function claimTouch(e) {
      if (e.touches.length === 1 && e.cancelable) e.preventDefault();
    }
    const originX = event.clientX;
    const originY = event.clientY;
    let x = originX;
    let y = originY;
    let ghost = null;
    let target = null;
    let frame = 0;
    let closed = false;
    let scroller = surface;
    while (scroller.parentElement && !/(auto|scroll)/.test(
      win.getComputedStyle(scroller).overflowX + win.getComputedStyle(scroller).overflowY
    )) {
      scroller = scroller.parentElement;
    }
    function hit() {
      const card = doc.elementFromPoint(x, y)?.closest("[data-cb-card]");
      return card?.closest("[data-cb-arrangement]") === surface ? card : null;
    }
    function highlight(next) {
      if (target === next) return;
      target?.removeAttribute("data-cb-drop");
      target = next;
      if (target && target !== source) {
        const after = Boolean(source.compareDocumentPosition(target) & win.Node.DOCUMENT_POSITION_FOLLOWING);
        target.dataset.cbDrop = after ? "after" : "before";
      }
    }
    function edgeSpeed(pos, low, high) {
      if (pos < low || pos > high) return 0;
      const edge = Math.min(48, (high - low) / 4);
      if (pos < low + edge) return -Math.ceil((low + edge - pos) / edge * 12);
      if (pos > high - edge) return Math.ceil((pos - high + edge) / edge * 12);
      return 0;
    }
    function paint() {
      frame = 0;
      if (!source.isConnected || source.closest("[data-cb-arrangement]") !== surface) return cancel();
      if (!ghost) {
        if (Math.hypot(x - originX, y - originY) < 5) return;
        const bounds = source.getBoundingClientRect();
        const panelBounds = panel.getBoundingClientRect();
        ghost = source.cloneNode(true);
        ghost.inert = true;
        ghost.setAttribute("aria-hidden", "true");
        ghost.removeAttribute("data-cb-card");
        ghost.classList.add("cb-drag-preview");
        Object.assign(ghost.style, {
          left: bounds.left - panelBounds.left - panel.clientLeft + panel.scrollLeft + "px",
          top: bounds.top - panelBounds.top - panel.clientTop + panel.scrollTop + "px",
          width: bounds.width + "px",
          height: bounds.height + "px"
        });
        panel.appendChild(ghost);
        source.dataset.cbDragging = "";
      }
      ghost.style.transform = "translate3d(" + (x - originX) + "px," + (y - originY) + "px,0)";
      highlight(hit());
      const rect = scroller.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      const dx = edgeSpeed(x, rect.left, rect.right);
      const dy = edgeSpeed(y, rect.top, rect.bottom);
      const left = scroller.scrollLeft, top = scroller.scrollTop;
      if (dx || dy) scroller.scrollBy(dx, dy);
      if (left !== scroller.scrollLeft || top !== scroller.scrollTop) schedule();
    }
    function schedule() {
      if (!frame) frame = win.requestAnimationFrame(paint);
    }
    function move(e) {
      if (e.pointerId !== id) return;
      x = e.clientX;
      y = e.clientY;
      schedule();
    }
    function cancel() {
      if (closed) return;
      closed = true;
      win.cancelAnimationFrame(frame);
      win.removeEventListener("pointermove", move);
      win.removeEventListener("pointerup", end);
      win.removeEventListener("pointercancel", interrupt);
      win.removeEventListener("keydown", escape, true);
      win.removeEventListener("blur", cancel);
      handle.removeEventListener("lostpointercapture", interrupt);
      handle.removeEventListener("touchstart", claimTouch, true);
      if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
      highlight(null);
      ghost?.remove();
      source.removeAttribute("data-cb-dragging");
    }
    function end(e) {
      if (e.pointerId !== id) return;
      x = e.clientX;
      y = e.clientY;
      const moved = Math.hypot(x - originX, y - originY) >= 5 || ghost !== null;
      const targetId = moved && source.isConnected && hit()?.dataset.cbCard;
      cancel();
      if (targetId) onDrop(targetId);
    }
    function interrupt(e) {
      if (e.pointerId === id) cancel();
    }
    function escape(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    }
    handle.setPointerCapture(id);
    if (event.pointerType === "touch") {
      handle.addEventListener("touchstart", claimTouch, { capture: true, passive: false, once: true });
    }
    win.addEventListener("pointermove", move, { passive: true });
    win.addEventListener("pointerup", end);
    win.addEventListener("pointercancel", interrupt);
    win.addEventListener("keydown", escape, true);
    win.addEventListener("blur", cancel);
    handle.addEventListener("lostpointercapture", interrupt);
    return cancel;
  }

  // src/client/arrangement.js
  function createBoardArrangement({ React, storageKey }) {
    let storage;
    try {
      storage = window.localStorage;
    } catch {
    }
    const store = new BoardOrder(storage, storageKey, window);
    function useArrangement(listedCards, visibleCards, layout) {
      React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const orderedCards = store.arrange(visibleCards);
      const ids = orderedCards.map((card) => card.id);
      const gesture = React.useRef(null);
      React.useEffect(() => () => gesture.current?.(), [layout, ids.join("|")]);
      function handleProps(id) {
        return {
          onPointerDown(event) {
            if (!event.isPrimary || event.button !== 0) return;
            gesture.current?.();
            gesture.current = startCardDrag(event, (target) => store.move(listedCards, ids, id, target));
          },
          onKeyDown(event) {
            const at = ids.indexOf(id);
            const positions = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: ids.length - 1 };
            if (!Object.hasOwn(positions, event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            store.move(listedCards, ids, id, ids[positions[event.key]]);
          }
        };
      }
      return { orderedCards, cardProps: (id) => ({ "data-cb-card": id }), handleProps };
    }
    function DragHandle({ label, ...events }) {
      const h = React.createElement;
      return h("button", {
        type: "button",
        className: "cb-drag-handle",
        "aria-label": label,
        title: label,
        "aria-keyshortcuts": "ArrowUp ArrowDown ArrowLeft ArrowRight Home End",
        ...events
      }, h(
        "svg",
        { width: 14, height: 18, viewBox: "0 0 14 18", fill: "currentColor", "aria-hidden": "true" },
        [4, 9, 14].flatMap((y) => [4, 10].map((x) => h("circle", { key: x + "-" + y, cx: x, cy: y, r: 1.4 })))
      ));
    }
    return { useArrangement, DragHandle };
  }

  // src/client/transport.js
  function createTransport(tr) {
    async function api(path, options) {
      let response;
      try {
        response = await fetch(path, options);
      } catch (error) {
        const failure = new Error(tr("errNetwork"));
        failure.cause = error;
        throw failure;
      }
      let data = null;
      try {
        data = await response.json();
      } catch {
      }
      if (!response.ok) {
        const failure = new Error(response.status === 401 ? tr("errAuth") : data?.message || data?.error || `HTTP ${response.status}`);
        failure.status = response.status;
        failure.code = data?.error;
        failure.data = data;
        throw failure;
      }
      return data;
    }
    function messageOf(error) {
      if (error?.status === 401) return tr("errAuth");
      if (error?.code === "storage_unavailable") {
        return error?.data?.detail ? `${tr("errStorage")}：${error.data.detail}` : tr("errStorage");
      }
      if (error?.code === "stale_revision") return tr("errStale");
      return error?.message || tr("errGeneric");
    }
    return { api, messageOf };
  }

  // src/shared/protocol.js
  var KINDS = ["idea", "reminder", "reference"];
  var ROUTES = {
    cards: "/api/cardbench/cards",
    dispatch: "/api/cardbench/dispatch",
    discuss: "/api/cardbench/discuss"
  };

  // src/client/controller.js
  function createBoardController(React, tr, clientServices) {
    const { api, messageOf } = createTransport(tr);
    const viewKey = "dsh-cardbench.view.v1";
    function readView() {
      try {
        return window.localStorage.getItem(viewKey) === "split" ? "split" : "grid";
      } catch {
        return "grid";
      }
    }
    function changeView(view) {
      if (view === state.view) return;
      if (view === "grid") closeDrawer();
      set({ view });
      try {
        window.localStorage.setItem(viewKey, view);
      } catch {
      }
    }
    const listeners = /* @__PURE__ */ new Set();
    let state = {
      phase: "idle",
      cards: [],
      threads: [],
      kinds: KINDS.slice(),
      boardStatus: "active",
      view: readView(),
      noteErrors: {},
      query: "",
      composer: "",
      composerKind: "idea",
      openCardId: null,
      drawerEditing: false,
      drawerDraft: "",
      drawerKind: "idea",
      discussDraft: "",
      discussBusy: false,
      discussMode: "new",
      forkThreadId: null,
      renamingThreadId: null,
      renameDraft: "",
      drawerError: null,
      showArchivedThreads: false,
      error: null,
      toast: null,
      busy: false
    };
    function getSnapshot() {
      return state;
    }
    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
    function set(patch) {
      state = { ...state, ...patch };
      for (const listener of [...listeners]) listener();
    }
    function useStore() {
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    }
    let toastTimer = null;
    function showToast(message, actionLabel, action) {
      if (toastTimer !== null) clearTimeout(toastTimer);
      set({ toast: { message, actionLabel, action } });
      toastTimer = setTimeout(() => {
        toastTimer = null;
        set({ toast: null });
      }, 5e3);
    }
    function sortCards(cards) {
      return cards.slice().sort((a, b) => {
        if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : -1;
        return a.updatedAt < b.updatedAt ? 1 : -1;
      });
    }
    function upsert(card) {
      set({ cards: sortCards([card, ...state.cards.filter((item) => item.id !== card.id)]) });
    }
    async function load() {
      set({ phase: "loading", error: null });
      try {
        const data = await api(ROUTES.cards, { cache: "no-store" });
        set({
          phase: "ready",
          cards: sortCards(Array.isArray(data?.cards) ? data.cards : []),
          threads: Array.isArray(data?.threads) ? data.threads : [],
          kinds: Array.isArray(data?.kinds) && data.kinds.length > 0 ? data.kinds : KINDS.slice(),
          error: null
        });
      } catch (error) {
        set({ phase: "error", error: messageOf(error) });
      }
    }
    async function send(verb, payload, ifRev) {
      set({ busy: true });
      try {
        const body = { verb, payload };
        if (ifRev !== void 0) body.ifRev = ifRev;
        return await api(ROUTES.dispatch, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        });
      } finally {
        set({ busy: false });
      }
    }
    function splitNote(text) {
      const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
      const title = (lines.shift() ?? "").trim().slice(0, 200);
      const body = lines.join("\n").replace(/^\n+/, "").slice(0, 4e3);
      return { title, body };
    }
    const elements = { composer: null, board: null };
    function focusComposer() {
      try {
        elements.composer?.focus();
      } catch {
      }
    }
    async function createNote() {
      const { title, body } = splitNote(state.composer);
      if (title.length === 0) return;
      try {
        const data = await send("create", { title, body, kind: state.composerKind });
        upsert(data.card);
        set({ composer: "", error: null });
        try {
          if (elements.board) elements.board.scrollTop = 0;
        } catch {
        }
        focusComposer();
      } catch (error) {
        set({ error: messageOf(error) });
      }
    }
    function findCard(cardId) {
      return state.cards.find((card) => card.id === cardId) ?? null;
    }
    let indexedThreads;
    let threadsByCard;
    function getThreadsFor(cardId) {
      if (indexedThreads !== state.threads) {
        threadsByCard = /* @__PURE__ */ new Map();
        for (const thread of state.threads) {
          if (!threadsByCard.has(thread.cardId)) threadsByCard.set(thread.cardId, []);
          threadsByCard.get(thread.cardId).push(thread);
        }
        indexedThreads = state.threads;
      }
      return threadsByCard.get(cardId) ?? [];
    }
    function openCard(cardId) {
      set({
        openCardId: cardId,
        drawerEditing: false,
        drawerDraft: "",
        drawerError: null,
        discussDraft: "",
        discussMode: "new",
        forkThreadId: null,
        renamingThreadId: null,
        renameDraft: "",
        showArchivedThreads: false
      });
    }
    function closeDrawer() {
      set({ openCardId: null, drawerEditing: false, drawerDraft: "", drawerError: null });
    }
    function beginDrawerEdit(card) {
      set({
        drawerEditing: true,
        drawerDraft: card.body ? `${card.title}
${card.body}` : card.title,
        drawerKind: card.kind,
        drawerError: null
      });
    }
    function cancelDrawerEdit() {
      set({ drawerEditing: false, drawerDraft: "", drawerError: null });
    }
    async function saveDrawerEdit(card) {
      const { title, body } = splitNote(state.drawerDraft);
      if (title.length === 0) return;
      try {
        const data = await send("update", { id: card.id, title, body, kind: state.drawerKind }, card.rev);
        upsert(data.card);
        if (state.openCardId === card.id) set({ drawerEditing: false, drawerDraft: "", drawerError: null });
      } catch (error) {
        if (error?.code === "stale_revision" && error.data?.card) upsert(error.data.card);
        if (state.openCardId === card.id) set({ drawerError: messageOf(error) });
      }
    }
    function setThread(thread) {
      set({ threads: [thread, ...state.threads.filter((item) => item.id !== thread.id)] });
    }
    async function archiveThread(thread) {
      try {
        const data = await send("archiveThread", { id: thread.id }, thread.rev);
        setThread(data.thread);
        showToast(tr("toastThreadArchived"), tr("undo"), () => restoreThread(data.thread));
      } catch (error) {
        if (error?.code === "stale_revision" && error.data?.thread) setThread(error.data.thread);
        set({ drawerError: messageOf(error) });
      }
    }
    async function restoreThread(thread) {
      try {
        const data = await send("restoreThread", { id: thread.id }, thread.rev);
        setThread(data.thread);
      } catch (error) {
        if (error?.code === "stale_revision" && error.data?.thread) setThread(error.data.thread);
        set({ drawerError: messageOf(error) });
      }
    }
    function startFork(thread) {
      set({ discussMode: "fork", forkThreadId: thread.id, drawerError: null });
    }
    function cancelFork() {
      set({ discussMode: "new", forkThreadId: null });
    }
    function startRename(thread) {
      set({ renamingThreadId: thread.id, renameDraft: thread.title, drawerError: null });
    }
    function cancelRename() {
      set({ renamingThreadId: null, renameDraft: "" });
    }
    async function saveRename(thread) {
      const title = state.renameDraft.trim();
      if (title.length === 0) return;
      try {
        const data = await send("renameThread", { id: thread.id, title }, thread.rev);
        setThread(data.thread);
        set({ renamingThreadId: null, renameDraft: "" });
      } catch (error) {
        if (error?.code === "stale_revision" && error.data?.thread) setThread(error.data.thread);
        set({ drawerError: messageOf(error) });
      }
    }
    function openSession(sessionId) {
      const ui = clientServices.uiWorkspace;
      if (!ui) {
        set({ drawerError: tr("errNoSessionService") });
        return false;
      }
      try {
        ui.openSession(sessionId);
        return true;
      } catch (error) {
        set({ drawerError: String(error?.message ?? error) });
        return false;
      }
    }
    async function openProject(card) {
      const workspaces = clientServices.workspaces;
      const ui = clientServices.uiWorkspace;
      if (!workspaces || !ui) {
        set({ drawerError: tr("errNoSessionService") });
        return;
      }
      if (!card.projectPath) return;
      try {
        const view = await workspaces.create({ path: card.projectPath });
        ui.openWorkspace(view.workspaceId);
      } catch (error) {
        set({ drawerError: String(error?.message ?? error) });
      }
    }
    async function submitDiscussion() {
      const card = findCard(state.openCardId);
      const message = state.discussDraft.trim();
      if (!card || card.status !== "active" || card.pendingAction || message.length === 0 || state.discussBusy) return;
      const forking = state.discussMode === "fork" && state.forkThreadId !== null;
      set({ discussBusy: true, drawerError: null });
      try {
        const payload = { cardId: card.id, message };
        if (forking) payload.sourceThreadId = state.forkThreadId;
        const data = await api(ROUTES.discuss, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (data?.card) upsert(data.card);
        if (data?.thread) setThread(data.thread);
        if (state.openCardId === card.id) {
          set({ discussDraft: "", discussMode: "new", forkThreadId: null });
          openSession(data.sessionId);
        } else {
          showToast(tr("discussionStarted"), tr("openDiscussion"), () => openSession(data.sessionId));
        }
      } catch (error) {
        if (error?.data?.thread) setThread(error.data.thread);
        if (error?.data?.card) upsert(error.data.card);
        if (state.openCardId === card.id) set({ drawerError: messageOf(error) });
        else showToast(messageOf(error), null, null);
        if (error?.data?.sessionId) {
          const sessionId = error.data.sessionId;
          showToast(tr("discussionStarted"), tr("openDiscussion"), () => {
            openSession(sessionId);
          });
        }
      } finally {
        set({ discussBusy: false });
      }
    }
    async function changeNoteStatus(card, action) {
      if (state.busy || state.discussBusy) return;
      const noteErrors = { ...state.noteErrors };
      delete noteErrors[card.id];
      set({ noteErrors });
      try {
        const data = await send(action, { id: card.id }, card.rev);
        upsert(data.card);
        if (state.openCardId === card.id) closeDrawer();
        if (action === "archive") {
          showToast(tr("toastArchived"), tr("undo"), () => changeNoteStatus(data.card, "restore"));
        } else {
          showToast(tr("toastRestored"), null, null);
        }
      } catch (error) {
        const current = error?.data?.card || card;
        if (error?.data?.card) upsert(current);
        const failures = error?.data?.failedThreads || [];
        const detail = failures.map((thread) => {
          const reason = thread.code === "workspace/session-active" ? tr("sessionRunning") : thread.message || thread.code || tr("errGeneric");
          return `${thread.title || thread.sessionId} — ${reason}`;
        }).join("\n");
        const message = error?.code === "session_sync_failed" ? [tr("syncFailed"), detail || messageOf(error)].join("\n") : messageOf(error);
        if (state.boardStatus !== current.status) {
          closeDrawer();
          set({ boardStatus: current.status, query: "" });
        }
        set({ noteErrors: { ...state.noteErrors, [card.id]: message } });
      }
    }
    return {
      changeView,
      getSnapshot,
      set,
      useStore,
      load,
      splitNote,
      focusComposer,
      createNote,
      findCard,
      openCard,
      closeDrawer,
      beginDrawerEdit,
      cancelDrawerEdit,
      saveDrawerEdit,
      archiveThread,
      restoreThread,
      startFork,
      cancelFork,
      startRename,
      cancelRename,
      saveRename,
      openSession,
      openProject,
      submitDiscussion,
      changeNoteStatus,
      elements,
      KIND_ORDER: KINDS,
      getThreadsFor
    };
  }

  // src/client/content.js
  var BlockRenderers = class {
    #components = /* @__PURE__ */ new Map();
    register(type, component) {
      if (typeof type !== "string" || !type || typeof component !== "function") throw new TypeError("Expected a block type and component");
      if (this.#components.has(type)) throw new Error("Block renderer already registered: " + type);
      this.#components.set(type, component);
      return () => {
        if (this.#components.get(type) === component) this.#components.delete(type);
      };
    }
    get(type) {
      return this.#components.get(type);
    }
  };
  function readNoteBlocks(body) {
    const blocks = [];
    const fences = /^```([\w.+#-]*)[^\S\r\n]*\r?\n([\s\S]*?)^```[^\S\r\n]*(?=\r?$)/gm;
    let start = 0;
    for (const match of body.matchAll(fences)) {
      if (match.index > start) blocks.push({ type: "text", text: body.slice(start, match.index) });
      blocks.push({ type: "code", language: match[1], text: match[2].replace(/\r?\n$/, "") });
      start = match.index + match[0].length;
      if (body.slice(start, start + 2) === "\r\n") start += 2;
      else if (body[start] === "\n") start++;
    }
    if (start < body.length) blocks.push({ type: "text", text: body.slice(start) });
    return blocks;
  }
  function createContentView(React, { read = readNoteBlocks, registry = new BlockRenderers() } = {}) {
    const h = React.createElement;
    if (!registry.get("text")) {
      registry.register("text", ({ block, preview }) => h("p", { className: preview ? "cb-note-body" : "cb-drawer-text" }, block.text));
    }
    if (!registry.get("code")) {
      registry.register("code", ({ block, preview }) => h(
        "pre",
        { className: preview ? "cb-code cb-code-preview" : "cb-code" },
        h("code", { "data-language": block.language || void 0 }, block.text)
      ));
    }
    return function CardBody({ body, preview = false }) {
      const blocks = read(body);
      const visible = preview ? blocks.slice(0, 1) : blocks;
      return h(React.Fragment, null, visible.map((block, i) => h(registry.get(block.type) ?? registry.get("text"), { key: i, block, preview })));
    };
  }

  // src/client/format.js
  function createFormatters(tr) {
    const KIND_COLORS = {
      idea: "var(--dsw-alias-brand-primary)",
      reminder: "var(--dsw-alias-state-warn-primary)",
      reference: "var(--dsw-alias-state-idle-primary)"
    };
    function kindColor(kind) {
      return KIND_COLORS[kind] ?? "var(--dsw-alias-border-l2)";
    }
    function kindLabel(kind) {
      const key = `kind.${kind}`;
      const label = tr(key);
      return label === key ? kind : label;
    }
    function relTime(iso) {
      const at = Date.parse(iso);
      if (!Number.isFinite(at)) return "";
      const delta = Date.now() - at;
      if (delta < 60 * 1e3) return tr("justNow");
      if (delta < 60 * 60 * 1e3) return tr("minutesAgo").replace("{n}", String(Math.floor(delta / 6e4)));
      if (delta < 24 * 60 * 60 * 1e3) return tr("hoursAgo").replace("{n}", String(Math.floor(delta / 36e5)));
      if (delta < 7 * 24 * 60 * 60 * 1e3) return tr("daysAgo").replace("{n}", String(Math.floor(delta / 864e5)));
      try {
        return new Date(at).toLocaleDateString();
      } catch {
        return "";
      }
    }
    return { kindColor, kindLabel, relTime };
  }

  // src/client/views/notes.js
  function createNoteViews({ React, controller, tr, format, CardBody, DragHandle }) {
    const h = React.createElement;
    const {
      set,
      useStore,
      splitNote,
      createNote,
      openCard,
      changeNoteStatus,
      elements,
      KIND_ORDER,
      getThreadsFor
    } = controller;
    const { kindLabel, kindColor, relTime } = format;
    function Composer() {
      const s = useStore();
      const ready = splitNote(s.composer).title.length > 0;
      function submit() {
        if (s.busy || !ready) return;
        void createNote();
      }
      return h(
        "div",
        { className: "cb-composer" },
        h("textarea", {
          ref: (element) => {
            elements.composer = element;
          },
          className: "cb-textarea",
          rows: 2,
          value: s.composer,
          placeholder: tr("placeholder"),
          "aria-label": tr("placeholder"),
          "aria-keyshortcuts": "N",
          onChange: (event) => set({ composer: event.target.value }),
          onKeyDown: (event) => {
            if (event.nativeEvent?.isComposing) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }
        }),
        h(
          "div",
          { className: "cb-chips" },
          h("span", { className: "cb-hint" }, tr("kindHint")),
          (s.kinds.length > 0 ? s.kinds : KIND_ORDER).map((kind) => h("button", {
            key: kind,
            type: "button",
            className: "cb-chip",
            "aria-pressed": s.composerKind === kind,
            onClick: () => set({ composerKind: kind })
          }, kindLabel(kind))),
          h("button", {
            type: "button",
            className: "cb-btn cb-btn-primary",
            disabled: s.busy || !ready,
            title: tr("stick"),
            onClick: submit
          }, tr("stick"))
        )
      );
    }
    function NoteStatusButton({ card, className }) {
      const s = useStore();
      const action = card.pendingAction || (card.status === "active" ? "archive" : "restore");
      const hasThreads = getThreadsFor(card.id).length > 0;
      const label = card.pendingAction ? tr(action === "archive" ? "retryArchive" : "retryRestore") : tr(action === "restore" ? "restore" : hasThreads ? "tearWithSessions" : "tear");
      return h("button", {
        type: "button",
        className,
        disabled: s.busy || s.discussBusy,
        onClick: () => void changeNoteStatus(card, action)
      }, label);
    }
    function NoteStatusError({ card }) {
      const s = useStore();
      const message = s.noteErrors[card.id] || (card.pendingAction ? tr("syncPending") : "");
      return message ? h("p", { className: "cb-note-error", role: "alert" }, message) : null;
    }
    function NoteCard({ card, arrangement, compact = false, current = false }) {
      const activeThreads = getThreadsFor(card.id).filter((thread) => !thread.archivedAt).length;
      return h(
        "article",
        {
          ...arrangement.cardProps(card.id),
          className: compact ? "cb-note cb-note-compact" : "cb-note",
          "data-current": current || void 0,
          style: { "--cb-kind": kindColor(card.kind) },
          "aria-label": card.title,
          onClick: (event) => {
            if (event.target && typeof event.target.closest === "function" && event.target.closest("button")) return;
            if (!current) openCard(card.id);
          }
        },
        h(
          "div",
          { className: "cb-note-head" },
          h("span", { className: "cb-kind" }, kindLabel(card.kind)),
          h(DragHandle, { ...arrangement.handleProps(card.id), label: tr("moveCard").replace("{title}", card.title) })
        ),
        h(
          "h2",
          { className: "cb-note-title" },
          h("button", {
            type: "button",
            className: "cb-note-open",
            "aria-current": current ? "true" : void 0,
            onClick: () => {
              if (!current) openCard(card.id);
            }
          }, card.title)
        ),
        card.body ? h(CardBody, { body: card.body, preview: true }) : null,
        !compact && h(NoteStatusError, { card }),
        h(
          "div",
          { className: "cb-note-foot" },
          h("time", { dateTime: card.updatedAt }, relTime(card.updatedAt)),
          activeThreads > 0 ? h("span", { className: "cb-thread-count" }, tr("threadCount").replace("{n}", String(activeThreads))) : null,
          !compact && h(
            "div",
            { className: card.pendingAction || card.status === "archived" ? "cb-actions cb-actions-visible" : "cb-actions" },
            h(NoteStatusButton, { card, className: "cb-icon-btn" })
          ),
          compact && card.pendingAction ? h("span", { className: "cb-note-error" }, tr("syncPending")) : null
        )
      );
    }
    return { Composer, NoteCard, NoteStatusButton, NoteStatusError };
  }

  // src/client/views/detail.js
  function createDetailView({ React, controller, tr, format, CardBody, notes }) {
    const h = React.createElement;
    const {
      getSnapshot,
      set,
      useStore,
      closeDrawer,
      beginDrawerEdit,
      cancelDrawerEdit,
      saveDrawerEdit,
      archiveThread,
      restoreThread,
      startFork,
      cancelFork,
      startRename,
      cancelRename,
      saveRename,
      openSession,
      openProject,
      submitDiscussion,
      KIND_ORDER,
      getThreadsFor
    } = controller;
    const { kindLabel, kindColor, relTime } = format;
    const { NoteStatusButton, NoteStatusError } = notes;
    function DrawerEditor({ card }) {
      const s = useStore();
      const ref = React.useRef(null);
      React.useEffect(() => {
        const element = ref.current;
        if (element) {
          element.focus();
          try {
            element.setSelectionRange(element.value.length, element.value.length);
          } catch {
          }
        }
      }, []);
      return h(
        "div",
        null,
        h("textarea", {
          ref,
          className: "cb-edit-textarea",
          rows: 8,
          value: s.drawerDraft,
          "aria-label": tr("edit"),
          onChange: (event) => set({ drawerDraft: event.target.value }),
          onKeyDown: (event) => {
            if (event.nativeEvent?.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              cancelDrawerEdit();
            } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void saveDrawerEdit(card);
            }
          }
        }),
        h(
          "div",
          { className: "cb-chips" },
          (s.kinds.length > 0 ? s.kinds : KIND_ORDER).map((kind) => h("button", {
            key: kind,
            type: "button",
            className: "cb-chip",
            "aria-pressed": s.drawerKind === kind,
            onClick: () => set({ drawerKind: kind })
          }, kindLabel(kind))),
          h(
            "div",
            { className: "cb-actions-edit" },
            h("button", { type: "button", className: "cb-btn", onClick: cancelDrawerEdit }, tr("cancel")),
            h("button", {
              type: "button",
              className: "cb-btn cb-btn-primary",
              disabled: s.busy,
              onClick: () => void saveDrawerEdit(card)
            }, tr("save"))
          )
        )
      );
    }
    function ThreadRow({ thread, archived, readOnly }) {
      const s = useStore();
      if (readOnly) {
        return h(
          "div",
          { className: "cb-thread" },
          h("span", { className: "cb-thread-title" }, thread.title),
          h("span", { className: "cb-thread-time" }, relTime(thread.createdAt))
        );
      }
      if (s.renamingThreadId === thread.id) {
        return h(
          "div",
          { className: "cb-thread cb-thread-renaming" },
          h("input", {
            className: "cb-rename-input",
            value: s.renameDraft,
            autoFocus: true,
            "aria-label": tr("renameThread"),
            onChange: (event) => set({ renameDraft: event.target.value }),
            onKeyDown: (event) => {
              if (event.nativeEvent?.isComposing) return;
              if (event.key === "Escape") {
                event.preventDefault();
                cancelRename();
              } else if (event.key === "Enter") {
                event.preventDefault();
                void saveRename(thread);
              }
            }
          }),
          h("button", { type: "button", className: "cb-icon-btn", onClick: () => void saveRename(thread) }, tr("save")),
          h("button", { type: "button", className: "cb-icon-btn", onClick: cancelRename }, tr("cancel"))
        );
      }
      return h(
        "div",
        { className: archived ? "cb-thread cb-thread-archived" : "cb-thread" },
        h(
          "button",
          {
            type: "button",
            className: "cb-thread-open",
            title: tr("openDiscussion"),
            onClick: () => openSession(thread.sessionId)
          },
          h("span", { className: "cb-thread-dot", "aria-hidden": "true" }),
          h("span", { className: "cb-thread-title" }, thread.title),
          h("span", { className: "cb-thread-time" }, relTime(thread.createdAt))
        ),
        archived ? h("button", { type: "button", className: "cb-icon-btn", onClick: () => void restoreThread(thread) }, tr("restore")) : h(
          React.Fragment,
          null,
          h("button", {
            type: "button",
            className: "cb-icon-btn",
            title: tr("forkThread"),
            "aria-label": tr("forkThread"),
            onClick: () => startFork(thread)
          }, tr("forkThread")),
          h("button", {
            type: "button",
            className: "cb-icon-btn",
            title: tr("renameThread"),
            "aria-label": tr("renameThread"),
            onClick: () => startRename(thread)
          }, tr("renameThread")),
          h("button", {
            type: "button",
            className: "cb-icon-btn",
            title: tr("archiveThread"),
            "aria-label": tr("archiveThread"),
            onClick: () => void archiveThread(thread)
          }, tr("archive"))
        )
      );
    }
    function Drawer({ card, inline = false }) {
      const s = useStore();
      if (!card) return null;
      const readOnly = card.status !== "active" || Boolean(card.pendingAction);
      const threads = getThreadsFor(card.id);
      const activeThreads = threads.filter((thread) => !thread.archivedAt);
      const archivedThreads = threads.filter((thread) => thread.archivedAt);
      return h(
        React.Fragment,
        null,
        !inline && h("div", { className: "cb-drawer-backdrop", onClick: closeDrawer }),
        h(
          inline ? "section" : "aside",
          {
            className: inline ? "cb-detail" : "cb-drawer",
            id: inline ? "cb-main-detail" : void 0,
            role: inline ? "region" : "dialog",
            "aria-label": card.title,
            style: { "--cb-kind": kindColor(card.kind) }
          },
          h(
            "header",
            { className: "cb-drawer-head" },
            h(
              "div",
              { className: "cb-drawer-titles" },
              h(
                "div",
                { className: "cb-drawer-meta" },
                h("span", { className: "cb-kind" }, kindLabel(card.kind)),
                h("time", { dateTime: card.updatedAt }, relTime(card.updatedAt))
              ),
              h("h2", { className: "cb-drawer-title" }, card.title)
            ),
            !inline && h("button", {
              type: "button",
              className: "cb-icon-btn",
              title: tr("close"),
              "aria-label": tr("close"),
              onClick: closeDrawer
            }, "✕")
          ),
          h(
            "div",
            { className: "cb-drawer-body" },
            s.drawerEditing && !readOnly ? h(DrawerEditor, { card }) : h(
              React.Fragment,
              null,
              card.body ? h(CardBody, { body: card.body }) : h("p", { className: "cb-drawer-text cb-muted" }, tr("noBody")),
              h(
                "div",
                { className: "cb-drawer-actions" },
                !readOnly && h("button", { type: "button", className: "cb-btn", onClick: () => beginDrawerEdit(card) }, tr("edit")),
                h(NoteStatusButton, { card, className: "cb-btn" })
              )
            ),
            h(NoteStatusError, { card }),
            h(
              "section",
              null,
              h("h3", { className: "cb-section-title" }, tr("project")),
              card.projectPath ? h(
                React.Fragment,
                null,
                h("div", { className: "cb-project-path", title: card.projectPath }, card.projectPath),
                !readOnly && h(
                  "div",
                  { className: "cb-project-actions" },
                  h("button", { type: "button", className: "cb-btn", onClick: () => void openProject(card) }, tr("openProject")),
                  h("span", { className: "cb-muted cb-small" }, tr("projectHint"))
                )
              ) : h("p", { className: "cb-muted cb-small" }, tr("projectNotYet"))
            ),
            h(
              "section",
              null,
              h("h3", { className: "cb-section-title" }, tr("discussions")),
              threads.length === 0 ? h("p", { className: "cb-muted cb-small" }, tr(readOnly ? "noStoredThreads" : "noThreads")) : null,
              activeThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, readOnly })),
              archivedThreads.length > 0 ? h("button", {
                type: "button",
                className: "cb-link",
                onClick: () => set({ showArchivedThreads: !getSnapshot().showArchivedThreads })
              }, s.showArchivedThreads ? tr("hideArchived") : tr("showArchived").replace("{n}", String(archivedThreads.length))) : null,
              s.showArchivedThreads ? archivedThreads.map((thread) => h(ThreadRow, { key: thread.id, thread, archived: true, readOnly })) : null
            ),
            s.drawerError ? h("div", { className: "cb-drawer-error", role: "alert" }, s.drawerError) : null
          ),
          !readOnly && h(
            "footer",
            { className: "cb-drawer-foot" },
            s.discussMode === "fork" && s.forkThreadId !== null ? h(
              "div",
              { className: "cb-fork-chip" },
              h("span", { className: "cb-fork-chip-text" }, tr("forkFrom").replace("{title}", (s.threads.find((thread) => thread.id === s.forkThreadId) ?? {}).title ?? "")),
              h("button", {
                type: "button",
                className: "cb-icon-btn",
                title: tr("cancel"),
                "aria-label": tr("cancel"),
                onClick: cancelFork
              }, "✕")
            ) : null,
            h("textarea", {
              className: "cb-textarea cb-drawer-input",
              rows: 2,
              value: s.discussDraft,
              placeholder: tr("discussPlaceholder"),
              "aria-label": tr("discussPlaceholder"),
              onChange: (event) => set({ discussDraft: event.target.value }),
              onKeyDown: (event) => {
                if (event.nativeEvent?.isComposing) return;
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void submitDiscussion();
                }
              }
            }),
            h(
              "div",
              { className: "cb-drawer-foot-row" },
              h("span", { className: "cb-muted cb-small" }, s.discussMode === "fork" ? tr("forkHint") : card.projectPath ? tr("discussHintExisting") : tr("discussHintUpgrade")),
              h("button", {
                type: "button",
                className: "cb-btn cb-btn-primary",
                disabled: s.discussBusy || s.discussDraft.trim().length === 0,
                onClick: () => void submitDiscussion()
              }, s.discussBusy ? tr("starting") : s.discussMode === "fork" ? tr("startFork") : tr("startDiscussion"))
            )
          )
        )
      );
    }
    return Drawer;
  }

  // src/client/views/page.js
  function createBoardViews({ React, controller, tr, format, notes, Drawer, useArrangement, stylesheet, SplitResizer }) {
    const h = React.createElement;
    const {
      changeView,
      getSnapshot,
      set,
      useStore,
      load,
      focusComposer,
      findCard,
      openCard,
      closeDrawer,
      elements
    } = controller;
    const { kindLabel } = format;
    const { NoteCard, Composer } = notes;
    function Toast() {
      const s = useStore();
      const toast = s.toast;
      if (!toast) return null;
      return h(
        "div",
        { className: "cb-toast", role: "status" },
        h("span", null, toast.message),
        toast.actionLabel ? h("button", {
          type: "button",
          className: "cb-toast-action",
          disabled: s.busy || s.discussBusy,
          onClick: () => {
            const action = toast.action;
            set({ toast: null });
            void action?.();
          }
        }, toast.actionLabel) : null
      );
    }
    function WhiteboardPage() {
      const s = useStore();
      const searchRef = React.useRef(null);
      React.useEffect(() => {
        if (getSnapshot().phase === "idle") void load();
      }, []);
      React.useEffect(() => {
        function onKeyDown(event) {
          if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
          const target = event.target;
          const typing = target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable);
          const dialogOpen = getSnapshot().view === "grid" && getSnapshot().openCardId !== null;
          if (event.key === "Escape") {
            if (dialogOpen) {
              event.preventDefault();
              closeDrawer();
            } else if (typing && typeof target.blur === "function") {
              target.blur();
            }
            return;
          }
          if (typing || dialogOpen) return;
          if ((event.key === "n" || event.key === "N") && getSnapshot().boardStatus === "active") {
            event.preventDefault();
            focusComposer();
          } else if (event.key === "/") {
            event.preventDefault();
            try {
              searchRef.current?.focus();
            } catch {
            }
          }
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, []);
      const inArchive = s.boardStatus === "archived";
      const split = s.view === "split";
      const listed = s.cards.filter((card) => card.status === s.boardStatus);
      const query = s.query.trim().toLowerCase();
      const matches = query.length === 0 ? listed : listed.filter((card) => `${card.title}
${card.body}
${card.kind}
${kindLabel(card.kind)}`.toLowerCase().includes(query));
      const arrangement = useArrangement(listed, matches, s.view);
      const visible = arrangement.orderedCards;
      const selected = visible.find((card) => card.id === s.openCardId) || visible[0];
      const selectedId = selected?.id ?? null;
      React.useEffect(() => {
        if (!split || selectedId === getSnapshot().openCardId) return;
        if (selectedId === null) closeDrawer();
        else openCard(selectedId);
      }, [split, selectedId, s.openCardId]);
      let body;
      if (s.phase === "error" && s.cards.length === 0) {
        body = h("div", { className: "cb-empty" }, tr("loadFailed"));
      } else if (s.phase === "loading" && s.cards.length === 0) {
        body = h("div", { className: "cb-empty" }, tr("loading"));
      } else if (visible.length === 0) {
        body = h("div", { className: "cb-empty" }, query.length > 0 ? tr("noMatch") : tr(inArchive ? "archiveEmpty" : "empty"));
      } else if (split) {
        body = h(
          "div",
          { className: "cb-split" },
          h(Drawer, { key: selected.id, card: selected, inline: true }),
          h(SplitResizer, { label: tr("resizePanes"), controls: "cb-main-detail" }),
          h(
            "nav",
            { className: "cb-rail", "aria-label": tr("cards"), "data-cb-arrangement": "" },
            visible.map((card) => h(NoteCard, {
              key: card.id,
              card,
              arrangement,
              compact: true,
              current: card.id === selected.id
            }))
          )
        );
      } else {
        body = h(
          "div",
          { className: "cb-grid", "data-cb-arrangement": "" },
          visible.map((card) => h(NoteCard, { key: card.id, card, arrangement }))
        );
      }
      return h(
        "div",
        { className: "cb-root" },
        h("style", null, stylesheet),
        h(
          "header",
          { className: "cb-head" },
          h(
            "div",
            { className: "cb-heading" },
            h("h1", { className: "cb-title" }, tr(inArchive ? "archiveBox" : "title")),
            h("span", { className: "cb-count" }, listed.length === 0 ? tr("countZero") : tr("count").replace("{n}", String(listed.length)))
          ),
          h("button", {
            type: "button",
            className: "cb-link cb-archive-link",
            onClick: () => {
              closeDrawer();
              set({ boardStatus: inArchive ? "active" : "archived", query: "" });
              if (elements.board) elements.board.scrollTop = 0;
            }
          }, tr(inArchive ? "backToBoard" : "archiveBox")),
          h("label", { className: "cb-search-box" }, h("input", {
            ref: searchRef,
            className: "cb-search",
            type: "search",
            value: s.query,
            placeholder: tr("search"),
            "aria-label": tr("search"),
            "aria-keyshortcuts": "/",
            onChange: (event) => set({ query: event.target.value })
          })),
          h(
            "div",
            { className: "cb-views", role: "group", "aria-label": tr("layout") },
            ["grid", "split"].map((view) => h(
              "button",
              {
                key: view,
                type: "button",
                className: "cb-view-btn",
                "aria-pressed": s.view === view,
                onClick: () => changeView(view)
              },
              h("span", { className: `cb-layout-icon cb-layout-${view}`, "aria-hidden": "true" }),
              tr(view === "grid" ? "gridView" : "splitView")
            ))
          )
        ),
        h(
          "div",
          {
            className: split ? "cb-scroll cb-scroll-split" : "cb-scroll",
            ref: (element) => {
              elements.board = element;
            }
          },
          s.error ? h(
            "div",
            { className: "cb-error", role: "alert" },
            h("span", null, s.error),
            h("button", {
              type: "button",
              className: "cb-btn",
              onClick: () => {
                set({ error: null });
                void load();
              }
            }, tr("retry"))
          ) : null,
          body
        ),
        h(
          "div",
          { className: inArchive ? "cb-toast-host" : "cb-dock" },
          h(Toast),
          !inArchive && h(Composer)
        ),
        !split && s.openCardId !== null ? h(Drawer, { card: findCard(s.openCardId) }) : null
      );
    }
    function SidebarIcon({ size = 16, active }) {
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 16 16",
          fill: "none",
          "aria-hidden": "true"
        },
        h("rect", { x: 1.6, y: 1.6, width: 12.8, height: 12.8, rx: 2, stroke: "currentColor", strokeWidth: active ? 1.8 : 1.2 }),
        h("rect", { x: 3.6, y: 3.6, width: 4.4, height: 4.2, rx: 0.8, fill: "currentColor", opacity: 0.85 }),
        h("rect", { x: 8.4, y: 3.6, width: 3.6, height: 3.2, rx: 0.8, fill: "currentColor", opacity: 0.55 }),
        h("rect", { x: 4.4, y: 8.9, width: 4.2, height: 2.8, rx: 0.8, fill: "currentColor", opacity: 0.4 })
      );
    }
    return { WhiteboardPage, SidebarIcon };
  }

  // src/client/split-resizer.js
  var widthKey = "dsh-cardbench.primary-width.v1";
  var initialWidth = 65;
  var minWidth = 40;
  var maxWidth = 80;
  function boundedWidth(value) {
    return Math.min(maxWidth, Math.max(minWidth, Math.round(value)));
  }
  function readWidth() {
    try {
      const saved = window.localStorage.getItem(widthKey);
      if (saved && /^\d+$/.test(saved)) return boundedWidth(Number(saved));
    } catch {
    }
    return initialWidth;
  }
  function saveWidth(width) {
    try {
      window.localStorage.setItem(widthKey, String(width));
    } catch {
    }
  }
  function createSplitResizer(React) {
    return function SplitResizer({ label, controls }) {
      const [width, setWidth] = React.useState(readWidth);
      const handle = React.useRef(null);
      const endDrag = React.useRef(null);
      React.useLayoutEffect(() => {
        handle.current.parentElement.style.setProperty("--cb-primary-width", width + "%");
      }, [width]);
      React.useEffect(() => () => endDrag.current?.(), []);
      function beginDrag(event) {
        if (!event.isPrimary || event.button !== 0 || endDrag.current) return;
        const bar = event.currentTarget;
        const parent = bar.parentElement;
        const win = bar.ownerDocument.defaultView;
        const span = parent.getBoundingClientRect().width;
        if (!span) return;
        const direction = win.getComputedStyle(parent).direction === "rtl" ? -1 : 1;
        const startX = event.clientX;
        const pointerId = event.pointerId;
        let next = width;
        let frame = null;
        const percentageAt = (x) => boundedWidth(width + direction * (x - startX) * 100 / span);
        function move(e) {
          if (e.pointerId !== pointerId) return;
          next = percentageAt(e.clientX);
          if (frame !== null) return;
          frame = win.requestAnimationFrame(() => {
            frame = null;
            setWidth(next);
          });
        }
        function cleanup() {
          endDrag.current = null;
          if (frame !== null) win.cancelAnimationFrame(frame);
          win.removeEventListener("pointermove", move);
          win.removeEventListener("pointerup", finish);
          win.removeEventListener("pointercancel", interrupted);
          win.removeEventListener("blur", cancel);
          win.removeEventListener("keydown", escape, true);
          bar.removeEventListener("lostpointercapture", interrupted);
          if (bar.hasPointerCapture(pointerId)) bar.releasePointerCapture(pointerId);
          bar.removeAttribute("data-dragging");
        }
        function cancel() {
          cleanup();
          setWidth(width);
        }
        function interrupted(e) {
          if (e.pointerId === pointerId) cancel();
        }
        function escape(e) {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
        function finish(e) {
          if (e.pointerId !== pointerId) return;
          if (!bar.getClientRects().length) return cancel();
          const final = percentageAt(e.clientX);
          cleanup();
          setWidth(final);
          saveWidth(final);
        }
        event.preventDefault();
        bar.focus({ preventScroll: true });
        bar.setPointerCapture(pointerId);
        bar.setAttribute("data-dragging", "");
        endDrag.current = cleanup;
        win.addEventListener("pointermove", move);
        win.addEventListener("pointerup", finish);
        win.addEventListener("pointercancel", interrupted);
        win.addEventListener("blur", cancel);
        win.addEventListener("keydown", escape, true);
        bar.addEventListener("lostpointercapture", interrupted);
      }
      function keyDown(event) {
        if (endDrag.current) return;
        const direction = window.getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
        const step = direction * 5;
        const sizes = { Home: minWidth, End: maxWidth, ArrowLeft: width - step, ArrowRight: width + step };
        if (!Object.hasOwn(sizes, event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const next = boundedWidth(sizes[event.key]);
        setWidth(next);
        saveWidth(next);
      }
      return React.createElement("div", {
        ref: handle,
        className: "cb-split-resizer",
        role: "separator",
        tabIndex: 0,
        title: label,
        "aria-label": label,
        "aria-controls": controls,
        "aria-orientation": "vertical",
        "aria-valuemin": minWidth,
        "aria-valuemax": maxWidth,
        "aria-valuenow": width,
        "aria-valuetext": width + "%",
        onPointerDown: beginDrag,
        onKeyDown: keyDown,
        onDoubleClick() {
          setWidth(initialWidth);
          saveWidth(initialWidth);
        }
      });
    };
  }

  // src/client/labels.js
  var labels = {
    zh: {
      panel: "白板",
      title: "想法白板",
      layout: "白板布局",
      resizePanes: "调整主窗宽度",
      gridView: "网格",
      splitView: "并排",
      cards: "便签列表",
      moveCard: "移动「{title}」：拖动或按方向键调整顺序，Home / End 移至首尾",
      archiveBox: "归档箱",
      archiveEmpty: "归档箱里还没有便签。",
      backToBoard: "返回白板",
      tearWithSessions: "归档便签和会话",
      retryArchive: "重试归档",
      retryRestore: "重试恢复",
      syncPending: "会话同步尚未完成。",
      syncFailed: "部分会话未能同步，可重试。",
      sessionRunning: "会话还有工作在运行。等工作结束后重试。",
      noStoredThreads: "暂无讨论。",
      placeholder: "想到什么？贴一张…（Enter 贴上，Shift+Enter 换行）",
      search: "搜索便签",
      kindHint: "类型",
      "kind.idea": "想法",
      "kind.reminder": "提醒",
      "kind.reference": "参考",
      stick: "贴上",
      empty: "白板还空着。按 N，或者直接在下面的框里写一句。",
      noMatch: "没有匹配的便签",
      loading: "正在读取白板…",
      loadFailed: "白板数据没能加载。检查下面的错误，然后重试。",
      retry: "重试",
      edit: "编辑",
      tear: "撕掉",
      save: "保存",
      cancel: "取消",
      undo: "撤销",
      count: "{n} 张便签",
      countZero: "还没有便签",
      toastArchived: "便签已移入归档箱",
      toastRestored: "便签已贴回",
      errNetwork: "连不上宿主，请确认 DSH 还在运行",
      errAuth: "登录态已失效：请用启动时打印的新 URL 重新打开",
      errStorage: "白板存储不可用：数据文件可能损坏，已停止写入",
      errStale: "这张便签刚被别处改过，已换成最新版本，请再操作一次",
      errGeneric: "操作失败",
      justNow: "刚刚",
      minutesAgo: "{n} 分钟前",
      hoursAgo: "{n} 小时前",
      daysAgo: "{n} 天前",
      close: "关闭",
      noBody: "暂无正文",
      project: "项目",
      openProject: "打开项目",
      projectHint: "会话在 DSH 工作区里管理",
      projectNotYet: "还不是项目。第一次讨论会把这张便签升级成一个独立项目（建文件夹 + 工作区），会话由 DSH 管理。",
      discussions: "讨论",
      noThreads: "还没有讨论。说说你想围绕这张便签聊什么。",
      showArchived: "显示已归档（{n}）",
      hideArchived: "收起已归档",
      archiveThread: "归档",
      archive: "归档",
      restore: "恢复",
      openDiscussion: "打开讨论",
      discussPlaceholder: "新讨论：先说一句…（Enter 开始，Shift+Enter 换行）",
      discussHintUpgrade: "第一次讨论会创建项目文件夹与工作区",
      discussHintExisting: "会在 DSH 里打开新会话",
      startDiscussion: "开始讨论",
      starting: "正在打开…",
      toastThreadArchived: "已归档一条讨论",
      threadCount: "讨论 {n}",
      errNoSessionService: "打不开会话：客户端服务不可用",
      discussionStarted: "讨论已创建",
      open: "打开",
      renameThread: "重命名",
      forkThread: "分叉",
      forkFrom: "从「{title}」分叉",
      startFork: "分叉并开始",
      forkHint: "继承这条讨论到当前为止的上下文"
    },
    en: {
      panel: "Whiteboard",
      title: "Idea whiteboard",
      layout: "Board layout",
      resizePanes: "Resize main pane",
      gridView: "Grid",
      splitView: "Split",
      cards: "Note list",
      moveCard: "Move “{title}” with drag or arrow keys. Home and End move to the first and last position.",
      archiveBox: "Archive",
      archiveEmpty: "No archived notes yet.",
      backToBoard: "Back to board",
      tearWithSessions: "Archive note and sessions",
      retryArchive: "Retry archive",
      retryRestore: "Retry restore",
      syncPending: "Session sync is incomplete.",
      syncFailed: "Some sessions could not be synced. You can retry.",
      sessionRunning: "This session still has work running. Retry when it finishes.",
      noStoredThreads: "No discussions yet.",
      placeholder: "Stick a note… (Enter to stick, Shift+Enter for a new line)",
      search: "Search notes",
      kindHint: "Kind",
      "kind.idea": "Idea",
      "kind.reminder": "Reminder",
      "kind.reference": "Reference",
      stick: "Stick",
      empty: "The board is empty. Press N, or write in the box below.",
      noMatch: "No notes match",
      loading: "Loading the board…",
      loadFailed: "The board could not be loaded. Check the error below, then retry.",
      retry: "Retry",
      edit: "Edit",
      tear: "Tear off",
      save: "Save",
      cancel: "Cancel",
      undo: "Undo",
      count: "{n} notes",
      countZero: "No notes yet",
      toastArchived: "Note moved to the archive",
      toastRestored: "Note stuck back",
      errNetwork: "Cannot reach the host; is DSH still running?",
      errAuth: "Session expired: reopen the URL printed by the launcher",
      errStorage: "Board storage is unavailable; writes are stopped until the data file is repaired",
      errStale: "This note changed elsewhere; the latest version is shown, try again",
      errGeneric: "Action failed",
      justNow: "just now",
      minutesAgo: "{n} min ago",
      hoursAgo: "{n} h ago",
      daysAgo: "{n} d ago",
      close: "Close",
      noBody: "No body",
      project: "Project",
      openProject: "Open project",
      projectHint: "Sessions are managed in the DSH workspace",
      projectNotYet: "Not a project yet. The first discussion turns this note into its own project (folder + workspace); DSH manages the sessions.",
      discussions: "Discussions",
      noThreads: "No discussions yet. Say what you want to explore around this note.",
      showArchived: "Show archived ({n})",
      hideArchived: "Hide archived",
      archiveThread: "Archive",
      archive: "Archive",
      restore: "Restore",
      openDiscussion: "Open discussion",
      discussPlaceholder: "New discussion: say something… (Enter to start, Shift+Enter for a new line)",
      discussHintUpgrade: "The first discussion creates the project folder and workspace",
      discussHintExisting: "Opens a new session in DSH",
      startDiscussion: "Start discussion",
      starting: "Opening…",
      toastThreadArchived: "Discussion archived",
      threadCount: "{n} discussions",
      errNoSessionService: "Cannot open the session: client service unavailable",
      discussionStarted: "Discussion created",
      open: "Open",
      renameThread: "Rename",
      forkThread: "Fork",
      forkFrom: 'Fork of "{title}"',
      startFork: "Fork and start",
      forkHint: "Inherits this discussion up to now"
    }
  };

  // src/client/board.css
  var board_default = `.cb-root {
  container: cardbench / inline-size;
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font: 13px/1.55 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.cb-head {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 14px 20px;
  padding-top: calc(14px + var(--dsh-frame-top-clearance, 0px));
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.cb-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px;
}
.cb-heading { display: flex; align-items: baseline; gap: 8px; }
.cb-title { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.025em; }
.cb-count { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.cb-search-box { margin-left: auto; }
.cb-search {
  width: clamp(110px, 16vw, 220px);
  box-sizing: border-box;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
}
.cb-views {
  display: inline-flex;
  align-items: stretch;
  gap: 2px;
  padding: 2px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
}
.cb-view-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  font: inherit;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  background: transparent;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.cb-view-btn[aria-pressed="true"] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2); }
.cb-layout-icon { display: grid; width: 12px; height: 12px; box-sizing: border-box; border: 1px solid currentColor; border-radius: 2px; }
.cb-layout-icon::before, .cb-layout-icon::after { content: ''; grid-area: 1 / 1; }
.cb-layout-icon::before { justify-self: center; border-left: 1px solid currentColor; }
.cb-layout-grid::after { align-self: center; border-top: 1px solid currentColor; }
.cb-layout-split::before { justify-self: end; width: 3px; }
.cb-search:focus-visible, .cb-btn:focus-visible, .cb-chip:focus-visible,
.cb-icon-btn:focus-visible, .cb-toast-action:focus-visible, .cb-view-btn:focus-visible, .cb-link:focus-visible {
  outline: 2px solid var(--dsw-alias-border-selected);
  outline-offset: 1px;
}
/* Text surfaces show focus through the composer border; a ring on the
   textarea itself reads as a stray white line over a dark board. */
.cb-textarea:focus-visible, .cb-edit-textarea:focus-visible { outline: none; }
.cb-dock {
  position: relative;
  flex: none;
  padding: 8px 20px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
}
.cb-toast-host { position: relative; flex: none; }
.cb-composer {
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  border-radius: var(--dsw-radius-panel, 12px);
  padding: 8px 12px;
  margin-bottom: 0;
}
.cb-composer:focus-within { border-color: var(--dsw-alias-border-selected); }
.cb-textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 36px;
  max-height: 140px;
  overflow-y: auto;
  resize: none;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
}
.cb-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.cb-hint { color: var(--dsw-alias-label-secondary); font-size: 11px; margin-right: 2px; }
.cb-chip {
  font: inherit;
  font-size: 12px;
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l1);
}
.cb-chip[aria-pressed="true"] {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-selected);
  background: var(--dsw-alias-bg-layer-2);
}
.cb-btn {
  font: inherit;
  font-size: 12px;
  padding: 4px 12px;
  border-radius: 8px;
  cursor: pointer;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
}
.cb-btn-primary {
  color: var(--dsw-alias-bg-base);
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.cb-btn:disabled { cursor: not-allowed; opacity: 0.5; }
.cb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr)); gap: 10px; align-items: stretch; }
.cb-note {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 126px;
  box-sizing: border-box;
  padding: 9px 12px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-panel, 12px);
  background: var(--dsw-alias-bg-layer-1);
  cursor: pointer;
}
.cb-note:hover { border-color: var(--dsw-alias-border-l2); }
.cb-note-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 22px; margin-bottom: 5px; }
.cb-note-title { margin: 0 0 4px; font-size: 14px; font-weight: 600; line-height: 1.4; word-break: break-word; }
.cb-note-open { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.cb-note-open:focus-visible { outline: 2px solid var(--dsw-alias-border-selected); }
.cb-drag-handle {
  display: inline-grid;
  flex: none;
  width: 28px;
  height: 28px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.cb-drag-handle:hover, .cb-drag-handle:focus-visible { background: var(--dsw-alias-bg-layer-2); }
.cb-drag-handle:active { cursor: grabbing; }
.cb-note[data-cb-dragging] { opacity: .4; }
.cb-note[data-cb-drop] { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.cb-note[data-cb-drop="before"] { box-shadow: inset 0 3px var(--dsw-alias-brand-primary); }
.cb-note[data-cb-drop="after"] { box-shadow: inset 0 -3px var(--dsw-alias-brand-primary); }
.cb-root .cb-drag-preview {
  position: absolute;
  z-index: 80;
  margin: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  will-change: transform;
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-shadow-panel, 0 5px 16px var(--dsw-alias-border-l2));
}
.cb-code {
  box-sizing: border-box;
  margin: 0;
  max-width: 100%;
  overflow: auto;
  white-space: pre;
  tab-size: 4;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 6px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2);
  font: 12px/1.55 ui-monospace, Consolas, monospace;
}
.cb-code-preview { max-height: 5.5em; overflow: hidden; }
.cb-note-error { white-space: pre-line; overflow-wrap: anywhere; margin: 5px 0; color: var(--dsw-alias-state-error-primary); }
.cb-note-body {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.cb-note-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: auto;
  padding-top: 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.cb-kind { display: inline-flex; gap: 5px; align-items: center; font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.cb-kind::before { content: ''; width: 7px; height: 7px; flex: none; border-radius: 2px; background: var(--cb-kind, var(--dsw-alias-brand-primary)); }
.cb-actions { display: flex; gap: 2px; margin-left: auto; opacity: 0; transition: opacity 0.12s ease; }
.cb-note:hover .cb-actions, .cb-note:focus-within .cb-actions, .cb-note:focus .cb-actions { opacity: 1; }
.cb-actions-visible { opacity: 1; }
@media (hover: none) { .cb-actions { opacity: 1; } }
.cb-icon-btn {
  font: inherit;
  font-size: 11px;
  padding: 2px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.cb-icon-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.cb-edit-textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 96px;
  resize: vertical;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
}
.cb-actions-edit { display: flex; gap: 6px; margin-left: auto; }
.cb-empty {
  margin-top: 8px;
  padding: 28px 16px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  border: 1px dashed var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-panel, 12px);
}
.cb-error {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
  padding: 8px 12px;
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary);
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-1);
}
.cb-error .cb-btn { margin-left: auto; }
.cb-toast {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 10px);
  transform: translateX(-50%);
  z-index: 50;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: calc(100% - 32px);
  box-sizing: border-box;
  padding: 8px 14px;
  border-radius: 10px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.18);
}
.cb-toast-action {
  font: inherit;
  font-size: 12px;
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-brand-primary);
  cursor: pointer;
}
.cb-drawer-backdrop {
  position: absolute;
  inset: 0;
  z-index: 30;
  background: rgba(0, 0, 0, 0.18);
}
.cb-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 31;
  width: 420px;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  border-left: 1px solid var(--dsw-alias-border-l1);
  box-shadow: -10px 0 28px rgba(0, 0, 0, 0.18);
}
.cb-drawer-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.cb-drawer-titles { flex: 1; min-width: 0; }
.cb-drawer-title { margin: 4px 0 0; font-size: 17px; font-weight: 600; line-height: 1.35; word-break: break-word; }
.cb-drawer-meta { display: flex; align-items: center; gap: 10px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.cb-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 14px 16px 18px;
}
.cb-drawer-text { margin: 0; white-space: pre-wrap; word-break: break-word; }
.cb-drawer-actions { display: flex; gap: 8px; margin-top: 10px; }
.cb-section-title {
  margin: 0 0 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--dsw-alias-label-secondary);
}
.cb-project-path {
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cb-project-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.cb-thread { display: flex; align-items: center; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.cb-thread-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.cb-thread-open:hover .cb-thread-title { color: var(--dsw-alias-label-primary); }
.cb-thread-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-border-selected);
}
.cb-thread-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.cb-thread-time { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.cb-thread-archived { opacity: 0.6; }
.cb-link {
  align-self: flex-start;
  padding: 4px 0;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}
.cb-drawer-foot {
  flex: none;
  padding: 10px 16px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.cb-drawer-foot-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.cb-drawer-foot-row .cb-muted { flex: 1; min-width: 0; }
.cb-drawer-error {
  margin-top: auto;
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
}
.cb-muted { color: var(--dsw-alias-label-secondary); }
.cb-small { font-size: 11px; }
.cb-thread-count { margin-left: 2px; color: var(--dsw-alias-label-secondary); }
.cb-fork-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  padding: 4px 8px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.cb-fork-chip-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cb-thread-renaming { padding: 4px 0; }
.cb-rename-input {
  flex: 1;
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid var(--dsw-alias-border-selected);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  font-size: 12px;
}

.cb-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 26%);
  grid-template-areas: "detail rail";
  gap: 12px;
  flex: 1;
  min-height: 0;
}
.cb-scroll-split { display: flex; flex-direction: column; }
.cb-detail {
  grid-area: detail;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-panel, 12px);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}
.cb-detail .cb-drawer-head { padding: 14px 16px 12px; }
.cb-detail .cb-drawer-title { font-size: 19px; }
.cb-detail .cb-drawer-body { gap: 16px; }
.cb-detail .cb-drawer-foot { background: var(--dsw-alias-bg-base); }
.cb-rail { grid-area: rail; min-height: 0; display: flex; flex-direction: column; gap: 7px; overflow-y: auto; }
.cb-note-compact { flex: none; min-height: 0; padding: 7px 10px; }
.cb-note-compact .cb-note-head { margin-bottom: 2px; }
.cb-note-compact .cb-note-title { font-size: 13px; }
.cb-note-compact .cb-note-body { -webkit-line-clamp: 1; font-size: 12px; }
.cb-note-compact .cb-note-foot { padding-top: 4px; }
.cb-note[data-current="true"] { border-color: var(--dsw-alias-border-selected); box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary); }
.cb-archive-link { margin: 0; }
@container cardbench (max-width: 660px) {
  .cb-head { gap: 8px; padding: 10px 12px; padding-top: calc(10px + var(--dsh-frame-top-clearance, 0px)); }
  .cb-scroll { padding: 10px 12px; }
  .cb-dock { padding: 6px 12px 8px; }
  .cb-split { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(195px, 1fr); grid-template-areas: "rail" "detail"; gap: 8px; }
  .cb-rail { flex-direction: row; overflow-x: auto; overflow-y: hidden; }
  .cb-note-compact { width: clamp(128px, 38cqw, 180px); }
  .cb-note-compact .cb-note-body, .cb-note-compact .cb-note-foot { display: none; }
  .cb-note-compact .cb-note-open { overflow: hidden; max-width: 100%; text-overflow: ellipsis; white-space: nowrap; }
  .cb-detail .cb-drawer-head { padding: 8px 12px; }
  .cb-detail .cb-drawer-title { font-size: 16px; }
  .cb-detail .cb-drawer-body { gap: 12px; padding: 10px 12px; }
  .cb-detail .cb-drawer-foot { padding: 8px 12px; }
  .cb-scroll-split { overflow-y: auto; }
}
@container cardbench (max-width: 520px) {
  .cb-heading { flex: 1; }
  .cb-archive-link { margin-left: auto; }
  .cb-search-box { flex: 1; min-width: 45%; margin-left: 0; }
  .cb-search { width: 100%; }
  .cb-heading { min-width: 55%; }
  .cb-grid { grid-template-columns: 1fr; }
  .cb-drawer { width: 100%; border-left: 0; }
  .cb-drawer-backdrop { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .cb-actions { transition: none; }
}
`;

  // src/client/split-resizer.css
  var split_resizer_default = '.cb-split-resizer { display: none; }\n@container cardbench (width > 660px) {\n  .cb-split {\n    grid-template-columns: minmax(0, var(--cb-primary-width, 65%)) 12px minmax(0, 1fr);\n    grid-template-areas: "detail resizer rail";\n    column-gap: 0;\n  }\n  .cb-split-resizer {\n    grid-area: resizer;\n    display: grid;\n    place-items: center;\n    cursor: col-resize;\n    touch-action: none;\n    user-select: none;\n    outline-offset: -2px;\n  }\n  .cb-split-resizer::after {\n    content: "";\n    width: 3px;\n    height: 32px;\n    border-radius: 3px;\n    background: var(--dsw-alias-border-l1);\n  }\n  .cb-split-resizer:is(:hover, :focus-visible, [data-dragging])::after {\n    background: var(--dsw-alias-brand-primary);\n  }\n  .cb-split-resizer:focus-visible { outline: 2px solid var(--dsw-alias-border-selected); }\n}\n';

  // src/client/entry.js
  window.__ModuleLoader__.load({
    id: "dsh-cardbench",
    factory(require2) {
      const React = require2("react");
      const NS = "cardbench";
      const PANEL_ID = "cardbench";
      const clientServices = { uiWorkspace: null, workspaces: null };
      let translate = (key) => key;
      function tr(key) {
        try {
          const value = translate(key);
          return typeof value === "string" ? value : key;
        } catch {
          return key;
        }
      }
      const controller = createBoardController(React, tr, clientServices);
      const format = createFormatters(tr);
      const { DragHandle, useArrangement } = createBoardArrangement({ React, storageKey: "dsh-cardbench.order.v1" });
      const CardBody = createContentView(React);
      const notes = createNoteViews({
        React,
        controller,
        tr,
        format,
        CardBody,
        DragHandle
      });
      const Drawer = createDetailView({
        React,
        controller,
        tr,
        format,
        CardBody,
        notes
      });
      const SplitResizer = createSplitResizer(React);
      const stylesheet = board_default + "\n" + split_resizer_default;
      const { WhiteboardPage, SidebarIcon } = createBoardViews({
        React,
        controller,
        tr,
        format,
        notes,
        Drawer,
        useArrangement,
        stylesheet,
        SplitResizer
      });
      return {
        inject: ["slots", "locale"],
        apply(ctx) {
          globalThis.__CARD_BENCH__ = { phase: "apply", at: (/* @__PURE__ */ new Date()).toISOString(), seats: {} };
          function noteSeat(seat, ok, detail) {
            globalThis.__CARD_BENCH__.seats[seat] = ok ? "ok" : String(detail ?? "failed");
            if (!ok) console.error(`[cardbench] seat failed: ${seat}`, detail);
          }
          try {
            ctx.effect(() => ctx.locale.register(NS, labels), "cardbench: dictionaries");
            noteSeat("locale", true);
          } catch (error) {
            noteSeat("locale", false, error);
          }
          try {
            translate = ctx.locale.bind(NS);
          } catch (error) {
            noteSeat("locale.bind", false, error);
          }
          try {
            ctx.inject(["uiWorkspace", "workspaces"], (scope) => {
              scope.effect(() => {
                clientServices.uiWorkspace = scope.uiWorkspace;
                clientServices.workspaces = scope.workspaces;
                noteSeat("clientServices", true);
                return () => {
                  clientServices.uiWorkspace = null;
                  clientServices.workspaces = null;
                };
              }, "cardbench: client services");
            });
          } catch (error) {
            noteSeat("clientServices", false, `inject: ${String(error?.message ?? error)}`);
          }
          try {
            ctx.slots.inject("main", () => {
              try {
                const dispose = ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS }, WhiteboardPage);
                noteSeat("main", true);
                return dispose;
              } catch (error) {
                noteSeat("main", false, error);
              }
            });
          } catch (error) {
            noteSeat("main", false, `inject: ${String(error?.message ?? error)}`);
          }
          try {
            ctx.slots.inject("sidebar.panellist", () => {
              try {
                const dispose = ctx.slots.register({
                  name: "sidebar.panellist",
                  id: PANEL_ID,
                  order: 30,
                  label: () => tr("panel"),
                  locale: NS
                }, SidebarIcon);
                noteSeat("sidebar.panellist", true);
                return dispose;
              } catch (error) {
                noteSeat("sidebar.panellist", false, error);
              }
            });
          } catch (error) {
            noteSeat("sidebar.panellist", false, `inject: ${String(error?.message ?? error)}`);
          }
        }
      };
    }
  });
})();
